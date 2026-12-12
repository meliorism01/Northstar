package com.ordexa.ocr.service;

import com.ordexa.intake.ai.OcrProvider;
import com.ordexa.intake.ai.OrderExtractionProvider;
import com.ordexa.intake.storage.IntakeObjectStorageService;
import com.ordexa.ocr.config.OcrProperties;
import com.ordexa.ocr.dto.OcrDtos.OcrResultDto;
import com.ordexa.ocr.entity.OcrDocument;
import com.ordexa.ocr.entity.OcrProcessingStatus;
import com.ordexa.ocr.mapper.OcrResultMapper;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Primary;
import org.springframework.stereotype.Service;

/**
 * Primary {@link OcrProvider} connecting ORDEXA's WhatsApp screenshot intake pipeline
 * to the independent Python OCR microservice via {@link OcrProcessingService}.
 */
@Service
@Primary
public class OrdexaOcrProviderImpl implements OcrProvider {

    private static final Logger log = LoggerFactory.getLogger(OrdexaOcrProviderImpl.class);

    private final OcrProperties ocrProperties;
    private final OcrProcessingService ocrProcessingService;
    private final OcrResultMapper mapper;
    private final IntakeObjectStorageService storageService;

    public OrdexaOcrProviderImpl(
            OcrProperties ocrProperties,
            OcrProcessingService ocrProcessingService,
            OcrResultMapper mapper,
            IntakeObjectStorageService storageService) {
        this.ocrProperties = ocrProperties;
        this.ocrProcessingService = ocrProcessingService;
        this.mapper = mapper;
        this.storageService = storageService;
    }

    @Override
    public String providerId() {
        return OcrResultMapper.ENGINE_PROVIDER_ID;
    }

    @Override
    public boolean isDevelopmentStub() {
        return false;
    }

    @Override
    public OcrExtractionResult extractText(OcrScreenshotInput input) {
        if (!ocrProperties.isEnabled()) {
            return fallbackUnavailable(input, "OCR integration disabled by configuration");
        }

        byte[] bytes = storageService.readMerchantObjectBytes(input.merchantId(), input.storageObjectKey());
        OcrDocument doc = ocrProcessingService.extractForExistingScreenshot(
                input.merchantId(),
                input.conversationId(),
                input.screenshotId(),
                input.storageBucket(),
                input.storageObjectKey(),
                input.originalFilename(),
                input.mimeType(),
                input.fileSizeBytes(),
                bytes);

        if (doc.getProcessingStatus() == OcrProcessingStatus.COMPLETED && doc.getOcrResult() != null) {
            OcrResultDto resultDto = mapper.fromJsonMap(doc.getOcrResult());
            return mapper.toIntakeOcrResult(input.screenshotId(), resultDto);
        }

        if (ocrProperties.isFallbackToStubOnUnavailable()) {
            log.warn("[ordexa-ocr] OCR service unavailable for screenshot {}; returning explicit non-AI fallback marker",
                    input.screenshotId());
            return fallbackUnavailable(input, doc.getErrorMessage());
        }

        return new OcrExtractionResult(
                OrderExtractionProvider.SCHEMA_VERSION,
                OcrResultMapper.ENGINE_PROVIDER_ID + ":FAILED",
                false,
                input.screenshotId(),
                "",
                List.of(),
                0.0);
    }

    private OcrExtractionResult fallbackUnavailable(OcrScreenshotInput input, String reason) {
        String note = "[OCR_UNAVAILABLE] Screenshot #" + input.sequenceIndex()
                + " stored securely; OCR extraction unavailable (" + (reason != null ? reason : "service offline")
                + "). Retry OCR or enter fields manually.";
        return new OcrExtractionResult(
                OrderExtractionProvider.SCHEMA_VERSION,
                "ORDEXA_OCR_UNAVAILABLE_FALLBACK",
                true,
                input.screenshotId(),
                note,
                List.of(new OcrTextBlock(0, note, new BoundingBox(0, 0, 0, 0), 0.0)),
                0.0);
    }
}
