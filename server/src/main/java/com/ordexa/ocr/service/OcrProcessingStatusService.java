package com.ordexa.ocr.service;

import com.ordexa.ocr.dto.OcrDtos.OcrResultDto;
import com.ordexa.ocr.entity.OcrDocument;
import com.ordexa.ocr.entity.OcrProcessingStatus;
import com.ordexa.ocr.mapper.OcrResultMapper;
import com.ordexa.ocr.repository.OcrDocumentRepository;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Isolated transactional state-transition manager for {@link OcrDocument}.
 * Uses REQUIRES_NEW boundaries where needed so OCR failures commit cleanly to
 * {@code ocr_documents} without rolling back caller transactions or corrupting orders.
 */
@Service
public class OcrProcessingStatusService {

    private final OcrDocumentRepository repository;
    private final OcrResultMapper mapper;
    private final Clock clock;

    public OcrProcessingStatusService(
            OcrDocumentRepository repository,
            OcrResultMapper mapper,
            Clock clock) {
        this.repository = repository;
        this.mapper = mapper;
        this.clock = clock;
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public OcrDocument saveNewDocument(OcrDocument doc) {
        return repository.saveAndFlush(doc);
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public OcrDocument linkScreenshot(UUID documentId, UUID merchantId, UUID screenshotId, UUID conversationId) {
        OcrDocument doc = repository.findByIdAndMerchantId(documentId, merchantId).orElseThrow();
        doc.setScreenshotId(screenshotId);
        doc.setConversationId(conversationId);
        return repository.saveAndFlush(doc);
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void markProcessing(UUID documentId, UUID merchantId) {
        repository.findByIdAndMerchantId(documentId, merchantId).ifPresent(doc -> {
            doc.setProcessingStatus(OcrProcessingStatus.PROCESSING);
            doc.setAttemptCount(doc.getAttemptCount() + 1);
            doc.setErrorCode(null);
            doc.setErrorMessage(null);
            repository.save(doc);
        });
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public OcrDocument markCompleted(UUID documentId, UUID merchantId, OcrResultDto result) {
        OcrDocument doc = repository.findByIdAndMerchantId(documentId, merchantId)
                .orElseThrow();
        populateCompleted(doc, result);
        return repository.save(doc);
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public OcrDocument markFailed(UUID documentId, UUID merchantId, String errorCode, String errorMessage) {
        OcrDocument doc = repository.findByIdAndMerchantId(documentId, merchantId)
                .orElseThrow();
        populateFailed(doc, errorCode, errorMessage);
        return repository.save(doc);
    }

    public void populateCompleted(OcrDocument doc, OcrResultDto result) {
        doc.setProcessingStatus(OcrProcessingStatus.COMPLETED);
        doc.setModelVersion(result.modelVersion());
        doc.setDetectedLanguage(result.language());
        doc.setImageWidth(result.imageWidth());
        doc.setImageHeight(result.imageHeight());
        doc.setOverallConfidence(BigDecimal.valueOf(result.overallConfidence()).setScale(4, RoundingMode.HALF_UP));
        doc.setRequiresReview(result.requiresReview());
        doc.setBlockCount(result.extractedText() != null ? result.extractedText().size() : 0);
        doc.setErrorCode(null);
        doc.setErrorMessage(null);
        doc.setOcrResult(mapper.toJsonMap(result));

        Map<String, Object> meta = new LinkedHashMap<>(doc.getExtractionMetadata());
        meta.put("deviceUsed", result.deviceUsed());
        meta.put("processingTimeMs", result.processingTimeMs());
        meta.put("preprocessingApplied", result.preprocessingApplied());
        if (result.qualityReport() != null) {
            meta.put("qualityReport", result.qualityReport());
        }
        doc.setExtractionMetadata(meta);
        doc.setCompletedAt(OffsetDateTime.now(clock));
    }

    public void populateFailed(OcrDocument doc, String errorCode, String errorMessage) {
        doc.setProcessingStatus(OcrProcessingStatus.FAILED);
        doc.setRequiresReview(true);
        doc.setErrorCode(truncate(errorCode, 64));
        doc.setErrorMessage(truncate(errorMessage, 512));
        doc.setCompletedAt(OffsetDateTime.now(clock));
    }

    private String truncate(String s, int maxLen) {
        if (s == null) return null;
        return s.length() <= maxLen ? s : s.substring(0, maxLen);
    }
}
