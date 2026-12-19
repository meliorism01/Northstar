-- ============================================================================
-- Migration: V14__calling_business_actions.sql
-- Purpose:   Phase 3D — Durable Business Action Persistence, Callback Scheduling,
--            Cancellation & Address Approval Workflows, Opt-Out Enforcement,
--            Human Escalation Ownership, and Post-Call RTO V2 / NBIE Provenance.
-- ============================================================================

CREATE TABLE call_business_actions (
    id                        UUID                     PRIMARY KEY,
    merchant_id               UUID                     NOT NULL,
    order_id                  UUID                     NOT NULL,
    customer_id               UUID                     NOT NULL,
    call_session_id           UUID                     NOT NULL,
    call_attempt_id           UUID,
    idempotency_key           VARCHAR(160)             NOT NULL,
    webhook_event_id          VARCHAR(128),
    action_type               VARCHAR(40)              NOT NULL,
    status                    VARCHAR(32)              NOT NULL,
    decision_category         VARCHAR(32)              NOT NULL,
    decision_reason           VARCHAR(48)              NOT NULL,
    recognition_source        VARCHAR(24)              NOT NULL,
    source_state              VARCHAR(48),
    callback_preference       VARCHAR(24),
    scheduled_callback_at     TIMESTAMP WITH TIME ZONE,
    opt_out_requested         BOOLEAN                  NOT NULL DEFAULT FALSE,
    captured_order_version    BIGINT                   NOT NULL,
    verified_shipping_address VARCHAR(1024),
    assigned_to_user_id       UUID,
    assigned_to_name          VARCHAR(160),
    sla_due_at                TIMESTAMP WITH TIME ZONE,
    resolved_by_user_id       UUID,
    resolved_by_name          VARCHAR(160),
    resolution_code           VARCHAR(48),
    resolution_note           VARCHAR(512),
    rto_assessment_id         UUID,
    nbie_recommendation_id    UUID,
    sanitized_metadata        JSONB                    NOT NULL,
    resolved_at               TIMESTAMP WITH TIME ZONE,
    created_at                TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    version                   BIGINT                   NOT NULL DEFAULT 0,
    CONSTRAINT uq_cba_idempotency UNIQUE (idempotency_key),
    CONSTRAINT fk_cba_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_cba_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
    CONSTRAINT fk_cba_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE,
    CONSTRAINT fk_cba_session FOREIGN KEY (call_session_id) REFERENCES call_sessions (id) ON DELETE CASCADE,
    CONSTRAINT fk_cba_attempt FOREIGN KEY (call_attempt_id) REFERENCES call_attempts (id) ON DELETE SET NULL,
    CONSTRAINT fk_cba_assigned_user FOREIGN KEY (assigned_to_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT fk_cba_resolved_user FOREIGN KEY (resolved_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT fk_cba_rto_assessment FOREIGN KEY (rto_assessment_id) REFERENCES rto_risk_assessments (id) ON DELETE SET NULL,
    CONSTRAINT fk_cba_nbie_rec FOREIGN KEY (nbie_recommendation_id) REFERENCES intervention_recommendations (id) ON DELETE SET NULL,
    CONSTRAINT chk_cba_order_version CHECK (captured_order_version >= 0),
    CONSTRAINT chk_cba_action_type CHECK (action_type IN (
        'COD_CONFIRMATION',
        'CALLBACK_REQUEST',
        'CANCELLATION_REQUEST',
        'DELIVERY_DISPUTE',
        'ADDRESS_CHANGE_REQUEST',
        'OPT_OUT',
        'WRONG_RECIPIENT',
        'HUMAN_ESCALATION',
        'CLARIFICATION_REQUIRED'
    )),
    CONSTRAINT chk_cba_status CHECK (status IN (
        'APPLIED_AUTOMATICALLY',
        'PENDING_REVIEW',
        'SCHEDULED',
        'APPROVED',
        'REJECTED',
        'RESOLVED',
        'SUPERSEDED',
        'CANCELLED'
    )),
    CONSTRAINT chk_cba_rec_source CHECK (recognition_source IN (
        'FAST_PATH',
        'LLM_TOOL',
        'WATCHDOG',
        'SYSTEM',
        'OPERATOR'
    )),
    CONSTRAINT chk_cba_cb_pref CHECK (callback_preference IS NULL OR callback_preference IN (
        'LATER',
        'MORNING',
        'AFTERNOON',
        'EVENING'
    ))
);

CREATE INDEX idx_cba_merchant_status_created
    ON call_business_actions (merchant_id, status, created_at DESC);

CREATE INDEX idx_cba_merchant_type_status
    ON call_business_actions (merchant_id, action_type, status);

CREATE INDEX idx_cba_session_created
    ON call_business_actions (call_session_id, created_at DESC);

CREATE INDEX idx_cba_order_created
    ON call_business_actions (merchant_id, order_id, created_at DESC);
