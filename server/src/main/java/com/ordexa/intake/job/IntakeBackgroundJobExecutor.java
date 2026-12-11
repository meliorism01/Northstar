package com.ordexa.intake.job;

import com.ordexa.intake.entity.ImportJob;
import com.ordexa.intake.model.IntakeEnums.ImportJobStatus;
import com.ordexa.intake.repository.ImportJobRepository;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Database-backed, merchant-scoped, retry-safe background job execution abstraction.
 *
 * Operates reliably against PostgreSQL {@code intake_import_jobs} without requiring
 * RabbitMQ or Kafka, while isolating job execution semantics behind a clean contract
 * that can later delegate to an external worker pool if volume demands.
 */
@Component
public class IntakeBackgroundJobExecutor {

    private static final Logger log = LoggerFactory.getLogger(IntakeBackgroundJobExecutor.class);

    private final ImportJobRepository importJobRepository;
    private final Clock clock;

    public IntakeBackgroundJobExecutor(ImportJobRepository importJobRepository, Clock clock) {
        this.importJobRepository = importJobRepository;
        this.clock = clock;
    }

    public ImportJob executeTrackedJob(
            UUID merchantId,
            UUID jobId,
            Consumer<ImportJob> processor) {

        ImportJob job = importJobRepository.findByIdAndMerchantId(jobId, merchantId)
                .orElseThrow(() -> new IllegalArgumentException("Import job not found for merchant"));

        if (job.getStatus() == ImportJobStatus.COMPLETED) {
            log.info("[intake-job] Job {} already COMPLETED; returning idempotently", jobId);
            return job;
        }

        OffsetDateTime started = OffsetDateTime.now(clock);
        job.setStatus(ImportJobStatus.PROCESSING);
        job.setStartedAt(started);
        job.setAttemptCount(job.getAttemptCount() + 1);
        importJobRepository.save(job);

        try {
            processor.accept(job);
            if (job.getStatus() == ImportJobStatus.PROCESSING) {
                job.setStatus(job.getFailedRecords() > 0
                        ? ImportJobStatus.COMPLETED_WITH_ERRORS
                        : ImportJobStatus.COMPLETED);
            }
            job.setCompletedAt(OffsetDateTime.now(clock));
            return importJobRepository.save(job);
        } catch (Exception ex) {
            log.error("[intake-job] Job {} failed on attempt {}: {}", jobId, job.getAttemptCount(), ex.getMessage());
            job.setStatus(ImportJobStatus.FAILED);
            job.setCompletedAt(OffsetDateTime.now(clock));
            List<Map<String, Object>> errors = new ArrayList<>(job.getErrorReport());
            Map<String, Object> fatal = new LinkedHashMap<>();
            fatal.put("row", 0);
            fatal.put("code", "JOB_EXECUTION_FAILURE");
            fatal.put("message", ex.getMessage() != null ? ex.getMessage() : "Job execution failed");
            errors.add(fatal);
            job.setErrorReport(errors);
            return importJobRepository.save(job);
        }
    }
}
