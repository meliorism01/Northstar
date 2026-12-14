package com.ordexa.ai.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.ai.client.QwenAiClient;
import com.ordexa.ai.config.AiProperties;
import com.ordexa.ai.dto.AiDtos.AiAnalyzeRequestDto;
import com.ordexa.ai.dto.AiDtos.AiInferencePayloadDto;
import com.ordexa.ai.dto.AiDtos.AiValidationReportDto;
import com.ordexa.ai.entity.AiAnalysisStatus;
import com.ordexa.ai.entity.AiConversationAnalysis;
import com.ordexa.ai.repository.AiConversationAnalysisRepository;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AiInferenceService {

    private static final Logger log = LoggerFactory.getLogger(AiInferenceService.class);

    private final AiProperties aiProperties;
    private final QwenAiClient qwenAiClient;
    private final AiConversationAnalysisRepository analysisRepository;
    private final AiOutputValidationService validationService;
    private final IntentLifecycleService intentLifecycleService;
    private final ObjectMapper objectMapper;
    private final Clock clock;

    public AiInferenceService(
            AiProperties aiProperties,
            QwenAiClient qwenAiClient,
            AiConversationAnalysisRepository analysisRepository,
            AiOutputValidationService validationService,
            IntentLifecycleService intentLifecycleService,
            ObjectMapper objectMapper,
            Clock clock) {
        this.aiProperties = aiProperties;
        this.qwenAiClient = qwenAiClient;
        this.analysisRepository = analysisRepository;
        this.validationService = validationService;
        this.intentLifecycleService = intentLifecycleService;
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public AiConversationAnalysis saveInitial(AiConversationAnalysis entity) {
        return analysisRepository.saveAndFlush(entity);
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void markProcessing(UUID analysisId, UUID merchantId) {
        analysisRepository.findByIdAndMerchantId(analysisId, merchantId).ifPresent(a -> {
            a.setProcessingStatus(AiAnalysisStatus.PROCESSING);
            a.setAttemptCount(a.getAttemptCount() + 1);
            a.setErrorCode(null);
            a.setErrorMessage(null);
            analysisRepository.save(a);
        });
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public AiConversationAnalysis markCompleted(
            UUID analysisId,
            UUID merchantId,
            AiInferencePayloadDto payload,
            AiValidationReportDto validationReport) {

        AiConversationAnalysis entity = analysisRepository.findByIdAndMerchantId(analysisId, merchantId)
                .orElseThrow();

        entity.setProcessingStatus(AiAnalysisStatus.COMPLETED);
        entity.setModelId(truncate(payload.modelId(), 128));
        entity.setQuantizationMode(truncate(payload.quantizationMode(), 32));
        entity.setDeviceUsed(truncate(payload.deviceUsed(), 32));
        entity.setLatencyMs(payload.latencyMs());
        entity.setOverallConfidence(BigDecimal.valueOf(Math.max(0.0, Math.min(1.0, payload.overallConfidence())))
                .setScale(4, RoundingMode.HALF_UP));

        boolean needsReview = payload.requiresMerchantReview()
                || !validationReport.valid()
                || !validationReport.warnings().isEmpty()
                || !validationReport.sanitizedMissingFields().isEmpty()
                || (payload.ambiguities() != null && !payload.ambiguities().isEmpty())
                || (payload.contradictions() != null && !payload.contradictions().isEmpty());
        entity.setRequiresMerchantReview(needsReview);

        entity.setStructuredExtraction(objectMapper.convertValue(payload, new TypeReference<>() {
        }));
        entity.setValidationResult(objectMapper.convertValue(validationReport, new TypeReference<>() {
        }));
        entity.setCompletedAt(OffsetDateTime.now(clock));
        AiConversationAnalysis saved = analysisRepository.save(entity);

        intentLifecycleService.persistDetectedIntents(
                merchantId,
                saved.getId(),
                saved.getConversationId(),
                payload.detectedIntents());

        return saved;
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public AiConversationAnalysis markFailed(UUID analysisId, UUID merchantId, String errorCode, String errorMessage) {
        AiConversationAnalysis entity = analysisRepository.findByIdAndMerchantId(analysisId, merchantId)
                .orElseThrow();
        entity.setProcessingStatus(AiAnalysisStatus.FAILED);
        entity.setRequiresMerchantReview(true);
        entity.setErrorCode(truncate(errorCode, 64));
        entity.setErrorMessage(truncate(errorMessage, 512));
        entity.setCompletedAt(OffsetDateTime.now(clock));
        return analysisRepository.save(entity);
    }

    public AiConversationAnalysis executeInferenceWithRetries(
            UUID analysisId,
            UUID merchantId,
            AiAnalyzeRequestDto reqDto) {

        int maxAttempts = 1 + Math.max(0, aiProperties.getMaxRetries());
        OrdexaException lastTransient = null;

        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            markProcessing(analysisId, merchantId);
            try {
                AiInferencePayloadDto payload = qwenAiClient.analyze(reqDto);
                AiValidationReportDto validationReport = validationService.validate(
                        payload, reqDto.context(), reqDto.messages());
                return markCompleted(analysisId, merchantId, payload, validationReport);
            } catch (OrdexaException ex) {
                boolean retryable = ex.getErrorCode() == ErrorCode.OCR_SERVICE_UNAVAILABLE
                        || ex.getErrorCode() == ErrorCode.OCR_TIMEOUT;
                if (retryable && attempt < maxAttempts) {
                    lastTransient = ex;
                    log.warn("[ordexa-ai] Transient inference failure attempt {}/{} for analysis {}",
                            attempt, maxAttempts, analysisId);
                    sleepBackoff(attempt);
                    continue;
                }
                return markFailed(analysisId, merchantId, ex.getErrorCode().name(), ex.getMessage());
            } catch (Exception ex) {
                return markFailed(analysisId, merchantId, "AI_INFERENCE_FAILED", ex.getMessage());
            }
        }

        String code = lastTransient != null ? lastTransient.getErrorCode().name() : "AI_SERVICE_UNAVAILABLE";
        String msg = lastTransient != null ? lastTransient.getMessage() : "Qwen AI service unreachable after retries";
        return markFailed(analysisId, merchantId, code, msg);
    }

    private void sleepBackoff(int attempt) {
        try {
            Thread.sleep(Math.max(100L, aiProperties.getRetryBackoffMs() * attempt));
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
        }
    }

    private String truncate(String s, int max) {
        if (s == null) return null;
        return s.length() <= max ? s : s.substring(0, max);
    }
}
