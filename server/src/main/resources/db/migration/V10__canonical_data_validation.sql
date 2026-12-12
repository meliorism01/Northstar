-- ============================================================================
-- Migration: V10__canonical_data_validation.sql
-- Purpose:   Phase 2 Canonical Data Validation Engine:
--            1. Persisted canonical validation records with completeness scores,
--               errors, warnings, duplicate candidates, and field-level provenance.
--            2. Merchant field correction, clarification, and approval history.
--            3. Strict merchant-scoped isolation and ddl-auto=validate safety.
-- ============================================================================

CREATE TABLE canonical_validation_records (
    id                       UUID                     PRIMARY KEY,
    merchant_id              UUID                     NOT NULL,
    entity_type              VARCHAR(32)              NOT NULL,
    entity_id                UUID                     NOT NULL,
    source_type              VARCHAR(32)              NOT NULL,
    overall_status           VARCHAR(32)              NOT NULL,
    completeness_score       INTEGER                  NOT NULL,
    requires_merchant_review BOOLEAN                  NOT NULL DEFAULT TRUE,
    errors_json              JSONB                    NOT NULL,
    warnings_json            JSONB                    NOT NULL,
    field_results_json       JSONB                    NOT NULL,
    duplicate_warnings_json  JSONB                    NOT NULL,
    validated_at             TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at               TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_canon_val_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT chk_canon_val_status CHECK (overall_status IN (
        'VALID',
        'INVALID',
        'NEEDS_REVIEW',
        'INCOMPLETE'
    ))
);

CREATE INDEX idx_canon_val_merchant_entity
    ON canonical_validation_records (merchant_id, entity_type, entity_id, validated_at DESC);

CREATE TABLE draft_field_correction_history (
    id            UUID                     PRIMARY KEY,
    merchant_id   UUID                     NOT NULL,
    draft_id      UUID                     NOT NULL,
    field_path    VARCHAR(128)             NOT NULL,
    previous_value TEXT,
    new_value      TEXT,
    action_type   VARCHAR(32)              NOT NULL,
    actor_user_id UUID,
    reason        VARCHAR(512),
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_draft_hist_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_draft_hist_draft FOREIGN KEY (draft_id) REFERENCES intake_order_drafts (id) ON DELETE CASCADE,
    CONSTRAINT fk_draft_hist_actor FOREIGN KEY (actor_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT chk_draft_hist_action CHECK (action_type IN (
        'CORRECTION',
        'APPROVAL',
        'REJECTION',
        'CLARIFICATION_REQUEST',
        'VALIDATION'
    ))
);

CREATE INDEX idx_draft_hist_merchant_draft_created
    ON draft_field_correction_history (merchant_id, draft_id, created_at DESC);
