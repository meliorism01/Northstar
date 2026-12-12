-- ============================================================================
-- Migration: V8__ocr_text_extraction_layer.sql
-- Purpose:   ORDEXA OCR Text Extraction Layer:
--            1. Stores OCR document lifecycle, private object storage reference,
--               SHA-256 deduplication checksum, preprocessing & model metadata,
--               structured OCR JSONB results, and retry/error tracking.
--            2. Preserves strict merchant-level isolation and never stores raw
--               image binaries inside PostgreSQL.
-- ============================================================================

CREATE TABLE ocr_documents (
    id                  UUID                     PRIMARY KEY,
    merchant_id         UUID                     NOT NULL,
    source_type         VARCHAR(32)              NOT NULL DEFAULT 'WHATSAPP_SCREENSHOT',
    screenshot_id       UUID,
    conversation_id     UUID,
    original_filename   VARCHAR(255)             NOT NULL,
    mime_type           VARCHAR(32)              NOT NULL,
    file_size_bytes     BIGINT                   NOT NULL,
    sha256_checksum     VARCHAR(64)              NOT NULL,
    storage_bucket      VARCHAR(64)              NOT NULL,
    storage_object_key  VARCHAR(512)             NOT NULL,
    processing_status   VARCHAR(32)              NOT NULL,
    model_version       VARCHAR(64),
    detected_language   VARCHAR(32),
    image_width         INTEGER,
    image_height        INTEGER,
    overall_confidence  NUMERIC(5, 4),
    requires_review     BOOLEAN                  NOT NULL DEFAULT TRUE,
    block_count         INTEGER                  NOT NULL DEFAULT 0,
    attempt_count       INTEGER                  NOT NULL DEFAULT 0,
    error_code          VARCHAR(64),
    error_message       VARCHAR(512),
    ocr_result          JSONB,
    extraction_metadata JSONB,
    created_by_user_id  UUID,
    created_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at        TIMESTAMP WITH TIME ZONE,
    updated_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_ocr_docs_merchant_sha UNIQUE (merchant_id, sha256_checksum),
    CONSTRAINT fk_ocr_docs_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_ocr_docs_screenshot FOREIGN KEY (screenshot_id) REFERENCES whatsapp_conversation_screenshots (id) ON DELETE SET NULL,
    CONSTRAINT fk_ocr_docs_conversation FOREIGN KEY (conversation_id) REFERENCES whatsapp_conversations (id) ON DELETE SET NULL,
    CONSTRAINT fk_ocr_docs_actor FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT chk_ocr_docs_mime CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
    CONSTRAINT chk_ocr_docs_status CHECK (processing_status IN (
        'UPLOADED',
        'QUEUED',
        'PROCESSING',
        'COMPLETED',
        'FAILED'
    ))
);

CREATE INDEX idx_ocr_docs_merchant_created
    ON ocr_documents (merchant_id, created_at DESC);

CREATE INDEX idx_ocr_docs_merchant_status
    ON ocr_documents (merchant_id, processing_status);

CREATE INDEX idx_ocr_docs_screenshot
    ON ocr_documents (screenshot_id);
