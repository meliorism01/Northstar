-- ============================================================================
-- Migration: V9__ai_intelligence_layer.sql
-- Purpose:   ORDEXA AI Intelligence Layer (Qwen3-VL-2B-Instruct integration):
--            1. Conversation reconstruction, multi-intent classification,
--               contextual order extraction, and deterministic validation records.
--            2. Per-intent lifecycle tracking (DETECTED -> CUSTOMER_CONFIRMED ->
--               MERCHANT_REVIEW_REQUIRED -> VERIFIED | REJECTED | SUPERSEDED).
--            3. Strict tenant isolation and non-authoritative AI boundaries.
-- ============================================================================

CREATE TABLE ai_conversation_analyses (
    id                       UUID                     PRIMARY KEY,
    merchant_id              UUID                     NOT NULL,
    conversation_id          UUID,
    source_type              VARCHAR(32)              NOT NULL DEFAULT 'WHATSAPP_SCREENSHOT',
    idempotency_key          VARCHAR(160)             NOT NULL,
    processing_status        VARCHAR(32)              NOT NULL,
    model_id                 VARCHAR(128),
    quantization_mode        VARCHAR(32),
    device_used              VARCHAR(32),
    schema_version           VARCHAR(32)              NOT NULL DEFAULT 'AI_ANALYSIS_V1',
    reconstructed_messages   JSONB                    NOT NULL,
    context_summary          JSONB,
    structured_extraction    JSONB,
    validation_result        JSONB,
    overall_confidence       NUMERIC(5, 4),
    requires_merchant_review BOOLEAN                  NOT NULL DEFAULT TRUE,
    review_status            VARCHAR(32)              NOT NULL DEFAULT 'PENDING_REVIEW',
    reviewed_by_user_id      UUID,
    review_note              VARCHAR(512),
    attempt_count            INTEGER                  NOT NULL DEFAULT 0,
    latency_ms               BIGINT,
    error_code               VARCHAR(64),
    error_message            VARCHAR(512),
    created_at               TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at             TIMESTAMP WITH TIME ZONE,
    reviewed_at              TIMESTAMP WITH TIME ZONE,
    updated_at               TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_ai_analyses_idempotency UNIQUE (idempotency_key),
    CONSTRAINT fk_ai_analyses_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_ai_analyses_conv FOREIGN KEY (conversation_id) REFERENCES whatsapp_conversations (id) ON DELETE CASCADE,
    CONSTRAINT fk_ai_analyses_reviewer FOREIGN KEY (reviewed_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT chk_ai_analyses_status CHECK (processing_status IN (
        'QUEUED',
        'PROCESSING',
        'COMPLETED',
        'FAILED'
    )),
    CONSTRAINT chk_ai_analyses_review_status CHECK (review_status IN (
        'PENDING_REVIEW',
        'APPROVED',
        'PARTIALLY_CORRECTED',
        'REJECTED',
        'FOLLOW_UP_MARKED'
    ))
);

CREATE INDEX idx_ai_analyses_merchant_conv_created
    ON ai_conversation_analyses (merchant_id, conversation_id, created_at DESC);

CREATE INDEX idx_ai_analyses_merchant_status
    ON ai_conversation_analyses (merchant_id, processing_status, review_status);

CREATE TABLE ai_detected_intents (
    id                      UUID                     PRIMARY KEY,
    merchant_id             UUID                     NOT NULL,
    analysis_id             UUID                     NOT NULL,
    conversation_id         UUID,
    intent_type             VARCHAR(48)              NOT NULL,
    lifecycle_status        VARCHAR(32)              NOT NULL,
    confidence              NUMERIC(5, 4)            NOT NULL,
    requires_verification   BOOLEAN                  NOT NULL DEFAULT TRUE,
    evidence                JSONB                    NOT NULL,
    message_references      JSONB                    NOT NULL,
    supersedes_intent_id    UUID,
    resolution_note         VARCHAR(512),
    created_at              TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at              TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_ai_intents_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_ai_intents_analysis FOREIGN KEY (analysis_id) REFERENCES ai_conversation_analyses (id) ON DELETE CASCADE,
    CONSTRAINT fk_ai_intents_conv FOREIGN KEY (conversation_id) REFERENCES whatsapp_conversations (id) ON DELETE CASCADE,
    CONSTRAINT chk_ai_intents_lifecycle CHECK (lifecycle_status IN (
        'DETECTED',
        'IN_PROGRESS',
        'AWAITING_INFORMATION',
        'CUSTOMER_CONFIRMED',
        'MERCHANT_REVIEW_REQUIRED',
        'VERIFIED',
        'REJECTED',
        'SUPERSEDED'
    ))
);

CREATE INDEX idx_ai_intents_analysis
    ON ai_detected_intents (analysis_id);

CREATE INDEX idx_ai_intents_merchant_conv_status
    ON ai_detected_intents (merchant_id, conversation_id, lifecycle_status);
