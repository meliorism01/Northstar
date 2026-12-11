package com.ordexa.intake.ai;

import java.util.List;
import java.util.UUID;

/**
 * Provider-independent OCR contract (ready for PaddleOCR, Google Cloud Vision, or multimodal OCR).
 */
public interface OcrProvider {

    String providerId();

    boolean isDevelopmentStub();

    OcrExtractionResult extractText(OcrScreenshotInput input);

    record OcrScreenshotInput(
            UUID merchantId,
            UUID conversationId,
            UUID screenshotId,
            int sequenceIndex,
            String storageBucket,
            String storageObjectKey,
            String originalFilename,
            String mimeType,
            long fileSizeBytes
    ) {
    }

    record BoundingBox(
            int x,
            int y,
            int width,
            int height
    ) {
    }

    record OcrTextBlock(
            int blockIndex,
            String text,
            BoundingBox boundingBox,
            double confidence
    ) {
    }

    record OcrExtractionResult(
            String schemaVersion,
            String providerId,
            boolean stubImplementation,
            UUID screenshotId,
            String extractedText,
            List<OcrTextBlock> textBlocks,
            double overallConfidence
    ) {
    }
}
