package com.ordexa.ocr.dto;

import com.ordexa.ocr.entity.OcrProcessingStatus;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

public final class OcrDtos {

    private OcrDtos() {
    }

    public record OcrBoundingBoxDto(
            int x,
            int y,
            int width,
            int height
    ) {
    }

    public record OcrExtractedTextRegionDto(
            String text,
            double confidence,
            Double detectionConfidence,
            double recognitionConfidence,
            OcrBoundingBoxDto boundingBox,
            int sequence,
            String regionType,
            String probableRole,
            String timestampHint,
            boolean uncertain
    ) {
    }

    public record OcrImageQualityDto(
            int width,
            int height,
            double blurScore,
            double contrastScore,
            double meanBrightness,
            boolean isBlank,
            boolean isBlurry,
            boolean isLowResolution,
            List<String> warnings
    ) {
    }

    public record OcrResultDto(
            String documentId,
            String sourceType,
            String processingStatus,
            String language,
            String modelVersion,
            String deviceUsed,
            int imageWidth,
            int imageHeight,
            List<OcrExtractedTextRegionDto> extractedText,
            String fullText,
            double overallConfidence,
            boolean requiresReview,
            long processingTimeMs,
            boolean preprocessingApplied,
            OcrImageQualityDto qualityReport,
            String errorCode,
            String errorMessage,
            String extractedAt
    ) {
    }

    public record OcrDocumentSummaryDto(
            UUID id,
            String sourceType,
            UUID screenshotId,
            UUID conversationId,
            String originalFilename,
            String mimeType,
            long fileSizeBytes,
            OcrProcessingStatus processingStatus,
            String modelVersion,
            String detectedLanguage,
            Integer imageWidth,
            Integer imageHeight,
            BigDecimal overallConfidence,
            boolean requiresReview,
            int blockCount,
            int attemptCount,
            String errorCode,
            String errorMessage,
            OffsetDateTime createdAt,
            OffsetDateTime completedAt
    ) {
    }

    public record OcrDocumentDetailDto(
            OcrDocumentSummaryDto document,
            boolean duplicateReused,
            String signedImageUrl,
            OcrResultDto result,
            Map<String, Object> extractionMetadata
    ) {
    }

    public record OcrHealthDto(
            String status,
            String service,
            String version,
            boolean modelReady,
            String modelVersion,
            String deviceUsed,
            boolean preprocessingEnabled,
            int activeConcurrencyLimit,
            long startupDurationMs,
            String message
    ) {
    }
}
