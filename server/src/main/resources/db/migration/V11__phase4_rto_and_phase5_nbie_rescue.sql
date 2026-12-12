-- ============================================================================
-- Migration: V11__phase4_rto_and_phase5_nbie_rescue.sql
-- Purpose:   Phase 4 (Advanced RTO Risk Intelligence Engine) &
--            Phase 5 (NBIE Intelligent RTO Rescue Engine):
--            1. Normalized courier outcome events (idempotent webhook ingestion).
--            2. Merchant-scoped PIN-code performance intelligence with sample counts.
--            3. Merchant risk configuration (thresholds, sample minimums, versioned).
--            4. Persistent RTO risk assessment history & reason codes.
--            5. WhatsApp rescue workflow messages (EN/HI/HINGLISH, sandbox-safe).
--            6. Closed-loop rescue effectiveness & attribution records.
-- ============================================================================

CREATE TABLE courier_events (
    id                  UUID                     PRIMARY KEY,
    merchant_id         UUID                     NOT NULL,
    order_id            UUID                     NOT NULL,
    courier_provider    VARCHAR(48)              NOT NULL,
    tracking_id         VARCHAR(128),
    external_event_id   VARCHAR(160)             NOT NULL,
    raw_status          VARCHAR(128)             NOT NULL,
    normalized_event    VARCHAR(48)              NOT NULL,
    pin_code            VARCHAR(16),
    simulated           BOOLEAN                  NOT NULL DEFAULT FALSE,
    payload_ref         VARCHAR(256),
    event_timestamp     TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_courier_events_idemp UNIQUE (merchant_id, courier_provider, external_event_id),
    CONSTRAINT fk_courier_events_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_courier_events_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
    CONSTRAINT chk_courier_norm_event CHECK (normalized_event IN (
        'ORDER_CREATED', 'ORDER_CONFIRMED', 'READY_TO_SHIP', 'SHIPMENT_CREATED',
        'PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED',
        'NDR_RAISED', 'DELIVERY_ATTEMPT_FAILED', 'CUSTOMER_REFUSED',
        'ADDRESS_ISSUE', 'CUSTOMER_UNAVAILABLE', 'RTO_INITIATED',
        'RTO_IN_TRANSIT', 'RTO_DELIVERED', 'SHIPMENT_CANCELLED'
    ))
);

CREATE INDEX idx_courier_events_merchant_order
    ON courier_events (merchant_id, order_id, event_timestamp DESC);

CREATE TABLE pin_code_performance (
    id                   UUID                     PRIMARY KEY,
    merchant_id          UUID                     NOT NULL,
    pin_code             VARCHAR(16)              NOT NULL,
    total_orders         INTEGER                  NOT NULL DEFAULT 0,
    delivered_count      INTEGER                  NOT NULL DEFAULT 0,
    rto_count            INTEGER                  NOT NULL DEFAULT 0,
    ndr_count            INTEGER                  NOT NULL DEFAULT 0,
    delivery_success_rate NUMERIC(6, 4),
    rto_rate             NUMERIC(6, 4),
    ndr_frequency        NUMERIC(6, 4),
    data_coverage        VARCHAR(32)              NOT NULL DEFAULT 'INSUFFICIENT_DATA',
    updated_at           TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_pin_perf_merchant_pin UNIQUE (merchant_id, pin_code),
    CONSTRAINT fk_pin_perf_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE
);

CREATE TABLE merchant_risk_configurations (
    id                           UUID                     PRIMARY KEY,
    merchant_id                  UUID                     NOT NULL,
    high_ticket_cod_threshold    NUMERIC(14, 2)           NOT NULL DEFAULT 2500.00,
    cod_confirm_threshold        NUMERIC(14, 2)           NOT NULL DEFAULT 1000.00,
    low_band_max_score           INTEGER                  NOT NULL DEFAULT 24,
    medium_band_max_score        INTEGER                  NOT NULL DEFAULT 54,
    min_historical_sample_size   INTEGER                  NOT NULL DEFAULT 5,
    require_landmark_for_cod     BOOLEAN                  NOT NULL DEFAULT TRUE,
    require_cod_confirmation     BOOLEAN                  NOT NULL DEFAULT TRUE,
    config_version               INTEGER                  NOT NULL DEFAULT 1,
    updated_by_user_id           UUID,
    created_at                   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_merch_risk_cfg UNIQUE (merchant_id),
    CONSTRAINT fk_merch_risk_cfg_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE
);

CREATE TABLE rto_risk_assessments (
    id                     UUID                     PRIMARY KEY,
    merchant_id            UUID                     NOT NULL,
    order_id               UUID                     NOT NULL,
    customer_id            UUID                     NOT NULL,
    risk_score             INTEGER                  NOT NULL,
    risk_band              VARCHAR(24)              NOT NULL,
    behavioural_score      INTEGER                  NOT NULL,
    order_score            INTEGER                  NOT NULL,
    calling_score          INTEGER                  NOT NULL,
    historical_score       INTEGER                  NOT NULL,
    data_coverage          VARCHAR(32)              NOT NULL DEFAULT 'SUFFICIENT',
    engine_version         VARCHAR(32)              NOT NULL DEFAULT 'RTO_ENGINE_V2',
    reason_codes_json      JSONB                    NOT NULL,
    input_snapshot_json    JSONB                    NOT NULL,
    assessed_at            TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_rto_assess_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_rto_assess_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
    CONSTRAINT fk_rto_assess_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE
);

CREATE INDEX idx_rto_assess_merchant_order
    ON rto_risk_assessments (merchant_id, order_id, assessed_at DESC);

CREATE INDEX idx_rto_assess_merchant_assessed
    ON rto_risk_assessments (merchant_id, assessed_at DESC);

CREATE TABLE whatsapp_rescue_messages (
    id                   UUID                     PRIMARY KEY,
    merchant_id          UUID                     NOT NULL,
    order_id             UUID                     NOT NULL,
    customer_id          UUID                     NOT NULL,
    recommendation_id    UUID,
    workflow_type        VARCHAR(48)              NOT NULL,
    language_code        VARCHAR(16)              NOT NULL DEFAULT 'en',
    template_name        VARCHAR(64)              NOT NULL,
    message_body         VARCHAR(1024)            NOT NULL,
    delivery_status      VARCHAR(32)              NOT NULL DEFAULT 'SENT',
    customer_response    VARCHAR(512),
    sandbox_mode         BOOLEAN                  NOT NULL DEFAULT TRUE,
    idempotency_key      VARCHAR(160)             NOT NULL,
    sent_at              TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    responded_at         TIMESTAMP WITH TIME ZONE,
    CONSTRAINT uq_wa_rescue_idemp UNIQUE (idempotency_key),
    CONSTRAINT fk_wa_rescue_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_wa_rescue_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
    CONSTRAINT fk_wa_rescue_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE
);

CREATE INDEX idx_wa_rescue_merchant_order
    ON whatsapp_rescue_messages (merchant_id, order_id, sent_at DESC);

CREATE TABLE rescue_effectiveness_records (
    id                      UUID                     PRIMARY KEY,
    merchant_id             UUID                     NOT NULL,
    order_id                UUID                     NOT NULL,
    recommendation_id       UUID,
    initial_risk_score      INTEGER,
    initial_risk_band       VARCHAR(24),
    recommended_action      VARCHAR(48)              NOT NULL,
    channel_used            VARCHAR(32),
    customer_responded      BOOLEAN                  NOT NULL DEFAULT FALSE,
    customer_confirmed      BOOLEAN                  NOT NULL DEFAULT FALSE,
    final_delivery_outcome  VARCHAR(48)              NOT NULL DEFAULT 'PENDING',
    attribution_status      VARCHAR(48)              NOT NULL DEFAULT 'OUTCOME_PENDING',
    estimated_cost_inr      NUMERIC(10, 2)           NOT NULL DEFAULT 0.00,
    estimated_order_val_inr NUMERIC(14, 2)           NOT NULL DEFAULT 0.00,
    created_at              TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at              TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_rescue_eff_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_rescue_eff_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE
);

CREATE INDEX idx_rescue_eff_merchant_order
    ON rescue_effectiveness_records (merchant_id, order_id, created_at DESC);

CREATE INDEX idx_rescue_eff_merchant_created
    ON rescue_effectiveness_records (merchant_id, created_at DESC);
