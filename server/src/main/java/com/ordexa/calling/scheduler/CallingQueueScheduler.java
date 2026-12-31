package com.ordexa.calling.scheduler;

import com.ordexa.calling.service.DispatchWorker;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.service.CallingWorkflowService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Periodic DB-backed calling queue dispatcher and timeout sweeper.
 * Automatically recovers queued and retry-scheduled COD calls after restarts.
 */
@Component
public class CallingQueueScheduler {

    private static final Logger log = LoggerFactory.getLogger(CallingQueueScheduler.class);

    private final DispatchWorker worker;
    private final CallingProperties properties;
    private final CallingWorkflowService workflowService;

    public CallingQueueScheduler(
            CallingProperties properties,
            CallingWorkflowService workflowService, DispatchWorker worker) {
        this.worker = worker;
        this.properties = properties;
        this.workflowService = workflowService;
    }

    @Scheduled(fixedDelayString = "${ordexa.calling.scheduler-interval-ms:15000}")
    public void processQueueAndTimeouts() {
        if (!Boolean.TRUE.equals(properties.enabled())
                || !Boolean.TRUE.equals(properties.schedulerEnabled())) {
            return;
        }
        int batch = Math.min(50, properties.batchSize());
        runStage("ADMISSION", () -> workflowService.dispatchDueQueuedSessions(batch));
        runStage("DISPATCH", () -> {
            for (int i = 0; i < batch; i++) {
                if (!worker.runOne(null)) break;
            }
        });
        runStage("SWEEP", () -> workflowService.sweepTimedOutActiveSessions(batch));
    }

    private void runStage(String stage, Runnable action) {
        try {
            action.run();
        } catch (RuntimeException failure) {
            log.error("calling stage={} error={}", stage, failure.getClass().getSimpleName());
        }
    }
}
