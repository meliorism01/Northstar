package com.ordexa.ocr.mapper;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.intake.ai.OcrProvider.BoundingBox;
import com.ordexa.intake.ai.OcrProvider.OcrExtractionResult;
import com.ordexa.intake.ai.OcrProvider.OcrTextBlock;
import com.ordexa.intake.ai.OrderExtractionProvider;
import com.ordexa.ocr.dto.OcrDtos.OcrDocumentDetailDto;
import com.ordexa.ocr.dto.OcrDtos.OcrDocumentSummaryDto;
import com.ordexa.ocr.dto.OcrDtos.OcrExtractedTextRegionDto;
import com.ordexa.ocr.dto.OcrDtos.OcrResultDto;
import com.ordexa.ocr.entity.OcrDocument;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;

@Component
public class OcrResultMapper {

    public static final String ENGINE_PROVIDER_ID = "ORDEXA_VISION_OCR";

    private final ObjectMapper objectMapper;

    public OcrResultMapper(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    public Map<String, Object> toJsonMap(OcrResultDto result) {
        return objectMapper.convertValue(result, new TypeReference<>() {
        });
    }

    public OcrResultDto fromJsonMap(Map<String, Object> map) {
        if (map == null || map.isEmpty()) {
            return null;
        }
        return objectMapper.convertValue(map, OcrResultDto.class);
    }

    public OcrDocumentSummaryDto toSummaryDto(OcrDocument doc) {
        return new OcrDocumentSummaryDto(
                doc.getId(),
                doc.getSourceType(),
                doc.getScreenshotId(),
                doc.getConversationId(),
                doc.getOriginalFilename(),
                doc.getMimeType(),
                doc.getFileSizeBytes(),
                doc.getProcessingStatus(),
                doc.getModelVersion(),
                doc.getDetectedLanguage(),
                doc.getImageWidth(),
                doc.getImageHeight(),
                doc.getOverallConfidence(),
                doc.isRequiresReview(),
                doc.getBlockCount(),
                doc.getAttemptCount(),
                doc.getErrorCode(),
                doc.getErrorMessage(),
                doc.getCreatedAt(),
                doc.getCompletedAt());
    }

    public OcrDocumentDetailDto toDetailDto(
            OcrDocument doc,
            boolean duplicateReused,
            String signedImageUrl) {
        return new OcrDocumentDetailDto(
                toSummaryDto(doc),
                duplicateReused,
                signedImageUrl,
                fromJsonMap(doc.getOcrResult()),
                doc.getExtractionMetadata());
    }

    public OcrExtractionResult toIntakeOcrResult(UUID screenshotId, OcrResultDto dto) {
        List<OcrTextBlock> blocks = new ArrayList<>();
        if (dto != null && dto.extractedText() != null) {
            for (OcrExtractedTextRegionDto region : dto.extractedText()) {
                BoundingBox box = region.boundingBox() != null
                        ? new BoundingBox(
                                region.boundingBox().x(),
                                region.boundingBox().y(),
                                region.boundingBox().width(),
                                region.boundingBox().height())
                        : new BoundingBox(0, 0, 0, 0);
                blocks.add(new OcrTextBlock(
                        region.sequence(),
                        region.text(),
                        box,
                        region.confidence()));
            }
        }
        String fullText = dto != null && dto.fullText() != null ? dto.fullText() : "";
        double conf = dto != null ? dto.overallConfidence() : 0.0;
        String providerLabel = dto != null && dto.modelVersion() != null
                ? ENGINE_PROVIDER_ID + ":" + dto.modelVersion()
                : ENGINE_PROVIDER_ID;

        return new OcrExtractionResult(
                OrderExtractionProvider.SCHEMA_VERSION,
                providerLabel,
                false,
                screenshotId,
                fullText,
                blocks,
                conf);
    }
}
