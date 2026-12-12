package com.ordexa.ocr.client;

import com.ordexa.ocr.dto.OcrDtos.OcrHealthDto;
import com.ordexa.ocr.dto.OcrDtos.OcrResultDto;

/**
 * Transport boundary between Spring Boot and the independent Python OCR Microservice.
 */
public interface OcrClient {

    OcrResultDto extract(OcrClientRequest request);

    OcrHealthDto checkHealth();

    record OcrClientRequest(
            String documentId,
            String sourceType,
            String language,
            boolean preprocessingEnabled,
            String filename,
            String mimeType,
            byte[] imageBytes
    ) {
    }
}
