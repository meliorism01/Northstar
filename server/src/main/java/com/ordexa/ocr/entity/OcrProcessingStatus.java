package com.ordexa.ocr.entity;

public enum OcrProcessingStatus {
    UPLOADED,
    QUEUED,
    PROCESSING,
    COMPLETED,
    FAILED;

    public boolean canRetry() {
        return this == FAILED || this == UPLOADED || this == QUEUED;
    }
}
