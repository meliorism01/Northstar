-- ============================================================================
-- Migration: V7__unified_order_intake_foundation.sql
-- Purpose:   Phase 2 — Unified Order Intake Foundation:
--            1. Connected storefront & marketplace channels (store_connections).
--            2. Reusable CSV mapping profiles & observable import jobs.
--            3. Idempotent external webhook event ledger (Shopify / WooCommerce).
--            4. WhatsApp screenshot conversation grouping, private storage refs,
--               and AI-ready extraction structures (no binary blobs in DB).
--            5. Merchant-reviewed OrderDraft staging system.
--            6. Additive canonical extensions to orders, order_items, customers,
--               and normalized order_addresses.
-- ============================================================================

-- 1. STORE CONNECTIONS (Encrypted credentials; never exposed to clients)
CREATE TABLE store_connections (
    id                       UUID                     PRIMARY KEY,
    merchant_id              UUID                     NOT NULL,
    platform                 VARCHAR(32)              NOT NULL,
    store_name               VARCHAR(160)             NOT NULL,
    store_domain             VARCHAR(255)             NOT NULL,
    connection_status        VARCHAR(32)              NOT NULL DEFAULT 'DISCONNECTED',
    encrypted_access_token   VARCHAR(1024),
    encrypted_api_key        VARCHAR(1024),
    encrypted_api_secret     VARCHAR(1024),
    encrypted_webhook_secret VARCHAR(1024),
    granted_scopes           VARCHAR(512),
    api_version              VARCHAR(32),
    oauth_state_nonce        VARCHAR(128),
    oauth_state_expires_at   TIMESTAMP WITH TIME ZONE,
    webhook_health_status    VARCHAR(32)              NOT NULL DEFAULT 'UNVERIFIED',
    orders_synced_count      BIGINT                   NOT NULL DEFAULT 0,
    last_sync_at             TIMESTAMP WITH TIME ZONE,
    last_webhook_at          TIMESTAMP WITH TIME ZONE,
    last_error_message       VARCHAR(512),
    version                  BIGINT                   NOT NULL DEFAULT 0,
    created_at               TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at               TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_store_conn_merchant_platform_domain UNIQUE (merchant_id, platform, store_domain),
    CONSTRAINT fk_store_conn_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT chk_store_conn_platform CHECK (platform IN (
        'SHOPIFY',
        'WOOCOMMERCE',
        'WHATSAPP_BUSINESS',
        'INSTAGRAM',
        'AMAZON',
        'FLIPKART',
        'MARKETPLACE_OTHER'
    )),
    CONSTRAINT chk_store_conn_status CHECK (connection_status IN (
        'OAUTH_PENDING',
        'CONNECTED',
        'DISCONNECTED',
        'ERROR',
        'TOKEN_EXPIRED'
    )),
    CONSTRAINT chk_store_conn_wh_health CHECK (webhook_health_status IN (
        'HEALTHY',
        'DEGRADED',
        'UNVERIFIED',
        'INACTIVE'
    ))
);

CREATE INDEX idx_store_conn_merchant_platform
    ON store_connections (merchant_id, platform, connection_status);

CREATE INDEX idx_store_conn_domain_platform
    ON store_connections (platform, store_domain);

-- 2. REUSABLE CSV IMPORT MAPPING PROFILES
CREATE TABLE intake_import_mapping_profiles (
    id              UUID                     PRIMARY KEY,
    merchant_id     UUID                     NOT NULL,
    profile_name    VARCHAR(120)             NOT NULL,
    source_type     VARCHAR(32)              NOT NULL DEFAULT 'CSV',
    column_mappings JSONB                    NOT NULL,
    is_default      BOOLEAN                  NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_intake_mapping_profile_name UNIQUE (merchant_id, profile_name),
    CONSTRAINT fk_intake_mapping_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE
);

CREATE INDEX idx_intake_mapping_merchant
    ON intake_import_mapping_profiles (merchant_id, source_type);

-- 3. OBSERVABLE IMPORT & SYNC JOBS
CREATE TABLE intake_import_jobs (
    id                  UUID                     PRIMARY KEY,
    merchant_id         UUID                     NOT NULL,
    source_type         VARCHAR(32)              NOT NULL,
    store_connection_id UUID,
    idempotency_key     VARCHAR(160)             NOT NULL,
    file_name           VARCHAR(255),
    storage_object_key  VARCHAR(512),
    content_sha256      VARCHAR(64),
    detected_headers    JSONB,
    mapping_config      JSONB,
    status              VARCHAR(32)              NOT NULL,
    total_records       INTEGER                  NOT NULL DEFAULT 0,
    successful_records  INTEGER                  NOT NULL DEFAULT 0,
    failed_records      INTEGER                  NOT NULL DEFAULT 0,
    duplicate_records   INTEGER                  NOT NULL DEFAULT 0,
    draft_records       INTEGER                  NOT NULL DEFAULT 0,
    attempt_count       INTEGER                  NOT NULL DEFAULT 0,
    error_report        JSONB,
    created_by_user_id  UUID,
    started_at          TIMESTAMP WITH TIME ZONE,
    completed_at        TIMESTAMP WITH TIME ZONE,
    created_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_intake_jobs_idempotency UNIQUE (idempotency_key),
    CONSTRAINT fk_intake_jobs_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_intake_jobs_store FOREIGN KEY (store_connection_id) REFERENCES store_connections (id) ON DELETE SET NULL,
    CONSTRAINT fk_intake_jobs_actor FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT chk_intake_jobs_status CHECK (status IN (
        'UPLOADED',
        'MAPPING_REQUIRED',
        'READY_TO_PROCESS',
        'QUEUED',
        'PROCESSING',
        'COMPLETED',
        'COMPLETED_WITH_ERRORS',
        'FAILED'
    ))
);

CREATE INDEX idx_intake_jobs_merchant_created
    ON intake_import_jobs (merchant_id, created_at DESC);

CREATE INDEX idx_intake_jobs_merchant_source_status
    ON intake_import_jobs (merchant_id, source_type, status);

-- 4. EXTERNAL WEBHOOK EVENT LEDGER (Deduplication & Out-of-Order Guard)
CREATE TABLE intake_webhook_events (
    id                   UUID                     PRIMARY KEY,
    merchant_id          UUID                     NOT NULL,
    store_connection_id  UUID                     NOT NULL,
    platform             VARCHAR(32)              NOT NULL,
    webhook_event_id     VARCHAR(160)             NOT NULL,
    topic                VARCHAR(96)              NOT NULL,
    external_resource_id VARCHAR(128),
    external_updated_at  TIMESTAMP WITH TIME ZONE,
    signature_verified   BOOLEAN                  NOT NULL DEFAULT FALSE,
    payload_sha256       VARCHAR(64)              NOT NULL,
    payload_storage_key  VARCHAR(512),
    processing_status    VARCHAR(32)              NOT NULL,
    attempt_count        INTEGER                  NOT NULL DEFAULT 1,
    error_message        VARCHAR(512),
    received_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    processed_at         TIMESTAMP WITH TIME ZONE,
    CONSTRAINT uq_intake_wh_platform_store_event UNIQUE (platform, store_connection_id, webhook_event_id),
    CONSTRAINT fk_intake_wh_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_intake_wh_store FOREIGN KEY (store_connection_id) REFERENCES store_connections (id) ON DELETE CASCADE,
    CONSTRAINT chk_intake_wh_status CHECK (processing_status IN (
        'RECEIVED',
        'PROCESSED',
        'DUPLICATE_IGNORED',
        'OUT_OF_ORDER_IGNORED',
        'RETRY_PENDING',
        'FAILED'
    ))
);

CREATE INDEX idx_intake_wh_merchant_received
    ON intake_webhook_events (merchant_id, received_at DESC);

CREATE INDEX idx_intake_wh_resource_time
    ON intake_webhook_events (store_connection_id, external_resource_id, external_updated_at DESC);

-- 5. WHATSAPP CONVERSATIONS & PRIVATE SCREENSHOT METADATA
CREATE TABLE whatsapp_conversations (
    id                        UUID                     PRIMARY KEY,
    merchant_id               UUID                     NOT NULL,
    import_job_id             UUID,
    conversation_label        VARCHAR(160)             NOT NULL,
    customer_hint_name        VARCHAR(160),
    customer_hint_phone       VARCHAR(32),
    detected_intent           VARCHAR(48),
    intent_confidence         NUMERIC(5, 4),
    processing_status         VARCHAR(32)              NOT NULL,
    screenshot_count          INTEGER                  NOT NULL DEFAULT 0,
    extraction_schema_version VARCHAR(32)              NOT NULL DEFAULT 'EXTRACTION_SCHEMA_V1',
    extraction_provider_id    VARCHAR(64),
    is_stub_extraction        BOOLEAN                  NOT NULL DEFAULT TRUE,
    created_by_user_id        UUID,
    created_at                TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_wa_conv_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_wa_conv_job FOREIGN KEY (import_job_id) REFERENCES intake_import_jobs (id) ON DELETE SET NULL,
    CONSTRAINT fk_wa_conv_actor FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT chk_wa_conv_status CHECK (processing_status IN (
        'UPLOADED',
        'QUEUED',
        'PROCESSING',
        'EXTRACTION_PENDING',
        'REVIEW_REQUIRED',
        'APPROVED',
        'REJECTED',
        'FAILED'
    ))
);

CREATE INDEX idx_wa_conv_merchant_created
    ON whatsapp_conversations (merchant_id, created_at DESC);

CREATE TABLE whatsapp_conversation_screenshots (
    id                 UUID                     PRIMARY KEY,
    merchant_id        UUID                     NOT NULL,
    conversation_id    UUID                     NOT NULL,
    sequence_index     INTEGER                  NOT NULL,
    original_filename  VARCHAR(255)             NOT NULL,
    mime_type          VARCHAR(32)              NOT NULL,
    file_size_bytes    BIGINT                   NOT NULL,
    sha256_checksum    VARCHAR(64)              NOT NULL,
    storage_bucket     VARCHAR(64)              NOT NULL,
    storage_object_key VARCHAR(512)             NOT NULL,
    ocr_result         JSONB,
    processing_status  VARCHAR(32)              NOT NULL,
    uploaded_at        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_wa_shot_conv_seq UNIQUE (conversation_id, sequence_index),
    CONSTRAINT uq_wa_shot_conv_checksum UNIQUE (merchant_id, conversation_id, sha256_checksum),
    CONSTRAINT fk_wa_shot_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_wa_shot_conv FOREIGN KEY (conversation_id) REFERENCES whatsapp_conversations (id) ON DELETE CASCADE,
    CONSTRAINT chk_wa_shot_mime CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp'))
);

CREATE INDEX idx_wa_shot_merchant_conv
    ON whatsapp_conversation_screenshots (merchant_id, conversation_id, sequence_index ASC);

CREATE TABLE whatsapp_conversation_messages (
    id              UUID                     PRIMARY KEY,
    merchant_id     UUID                     NOT NULL,
    conversation_id UUID                     NOT NULL,
    screenshot_id   UUID,
    sequence_index  INTEGER                  NOT NULL,
    sender_role     VARCHAR(24)              NOT NULL,
    message_text    VARCHAR(2048)            NOT NULL,
    detected_intent VARCHAR(48),
    confidence      NUMERIC(5, 4),
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_wa_msg_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_wa_msg_conv FOREIGN KEY (conversation_id) REFERENCES whatsapp_conversations (id) ON DELETE CASCADE,
    CONSTRAINT fk_wa_msg_shot FOREIGN KEY (screenshot_id) REFERENCES whatsapp_conversation_screenshots (id) ON DELETE SET NULL,
    CONSTRAINT chk_wa_msg_role CHECK (sender_role IN ('BUYER', 'SELLER', 'UNKNOWN'))
);

CREATE INDEX idx_wa_msg_conv_seq
    ON whatsapp_conversation_messages (conversation_id, sequence_index ASC);

-- 6. EXTEND CANONICAL CUSTOMERS, ORDERS, AND ORDER_ITEMS ADDITIVELY
ALTER TABLE customers ADD COLUMN external_customer_id VARCHAR(128);
ALTER TABLE customers ADD COLUMN acquisition_source VARCHAR(32);

ALTER TABLE orders DROP CONSTRAINT chk_orders_source;
ALTER TABLE orders ADD CONSTRAINT chk_orders_source CHECK (source IN (
    'MANUAL',
    'SHOPIFY',
    'WOOCOMMERCE',
    'CSV',
    'WHATSAPP_SCREENSHOT',
    'WHATSAPP_BUSINESS',
    'INSTAGRAM',
    'AMAZON',
    'FLIPKART',
    'MARKETPLACE_OTHER'
));

ALTER TABLE orders ADD COLUMN external_order_id VARCHAR(128);
ALTER TABLE orders ADD COLUMN external_order_number VARCHAR(128);
ALTER TABLE orders ADD COLUMN store_connection_id UUID;
ALTER TABLE orders ADD COLUMN import_job_id UUID;
ALTER TABLE orders ADD COLUMN source_event_id VARCHAR(160);
ALTER TABLE orders ADD COLUMN source_payload_ref VARCHAR(512);
ALTER TABLE orders ADD COLUMN source_created_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE orders ADD COLUMN received_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE orders ADD COLUMN tax_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE orders ADD COLUMN fulfillment_status VARCHAR(32) NOT NULL DEFAULT 'UNFULFILLED';
ALTER TABLE orders ADD COLUMN customer_instructions VARCHAR(1024);
ALTER TABLE orders ADD COLUMN deduplication_key VARCHAR(255);

ALTER TABLE orders ADD CONSTRAINT fk_orders_store_connection
    FOREIGN KEY (store_connection_id) REFERENCES store_connections (id) ON DELETE SET NULL;

ALTER TABLE orders ADD CONSTRAINT fk_orders_import_job
    FOREIGN KEY (import_job_id) REFERENCES intake_import_jobs (id) ON DELETE SET NULL;

ALTER TABLE orders ADD CONSTRAINT chk_orders_fulfillment_status
    CHECK (fulfillment_status IN ('UNFULFILLED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'RESTOCKED', 'UNKNOWN'));

ALTER TABLE orders ADD CONSTRAINT uq_orders_merchant_dedup_key
    UNIQUE (merchant_id, deduplication_key);

ALTER TABLE orders ADD CONSTRAINT uq_orders_merchant_source_store_ext
    UNIQUE (merchant_id, source, store_connection_id, external_order_id);

CREATE INDEX idx_orders_merchant_source_created
    ON orders (merchant_id, source, created_at DESC);

CREATE INDEX idx_orders_merchant_store_ext
    ON orders (merchant_id, store_connection_id, external_order_id);

ALTER TABLE order_items ADD COLUMN external_product_id VARCHAR(128);
ALTER TABLE order_items ADD COLUMN discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE order_items ADD COLUMN variant_title VARCHAR(160);
ALTER TABLE order_items ADD COLUMN size VARCHAR(64);
ALTER TABLE order_items ADD COLUMN color VARCHAR(64);

-- 7. NORMALIZED CANONICAL ORDER ADDRESSES
CREATE TABLE order_addresses (
    id                  UUID                     PRIMARY KEY,
    merchant_id         UUID                     NOT NULL,
    order_id            UUID                     NOT NULL,
    address_type        VARCHAR(16)              NOT NULL,
    house_flat_number   VARCHAR(120),
    address_line1       VARCHAR(255),
    address_line2       VARCHAR(255),
    locality            VARCHAR(160),
    landmark            VARCHAR(255),
    city                VARCHAR(120),
    state_region        VARCHAR(120),
    pincode             VARCHAR(16),
    country             VARCHAR(64)              NOT NULL DEFAULT 'IN',
    completeness_status VARCHAR(24)              NOT NULL,
    created_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_order_addresses_order_type UNIQUE (order_id, address_type),
    CONSTRAINT fk_order_addresses_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_order_addresses_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
    CONSTRAINT chk_order_addresses_type CHECK (address_type IN ('SHIPPING', 'BILLING')),
    CONSTRAINT chk_order_addresses_comp CHECK (completeness_status IN ('COMPLETE', 'PARTIAL', 'INCOMPLETE', 'UNKNOWN'))
);

CREATE INDEX idx_order_addresses_merchant_pincode
    ON order_addresses (merchant_id, pincode);

-- 8. ORDER DRAFT STAGING SYSTEM (Merchant Approval Required Before Canonical Order Creation)
CREATE TABLE intake_order_drafts (
    id                       UUID                     PRIMARY KEY,
    merchant_id              UUID                     NOT NULL,
    source_type              VARCHAR(32)              NOT NULL,
    conversation_id          UUID,
    import_job_id            UUID,
    store_connection_id      UUID,
    external_order_id        VARCHAR(128),
    status                   VARCHAR(32)              NOT NULL,
    is_ai_extracted          BOOLEAN                  NOT NULL DEFAULT FALSE,
    is_stub_provider         BOOLEAN                  NOT NULL DEFAULT FALSE,
    extraction_provider_info VARCHAR(128),
    customer_data            JSONB                    NOT NULL,
    shipping_address_data    JSONB                    NOT NULL,
    billing_address_data     JSONB,
    items_data               JSONB                    NOT NULL,
    financial_data           JSONB                    NOT NULL,
    field_provenance         JSONB                    NOT NULL,
    missing_fields           JSONB                    NOT NULL,
    validation_issues        JSONB                    NOT NULL,
    merchant_notes           VARCHAR(1024),
    customer_instructions    VARCHAR(1024),
    approved_order_id        UUID,
    reviewed_by_user_id      UUID,
    review_note              VARCHAR(512),
    reviewed_at              TIMESTAMP WITH TIME ZONE,
    version                  BIGINT                   NOT NULL DEFAULT 0,
    created_at               TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at               TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_intake_drafts_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id) ON DELETE CASCADE,
    CONSTRAINT fk_intake_drafts_conv FOREIGN KEY (conversation_id) REFERENCES whatsapp_conversations (id) ON DELETE SET NULL,
    CONSTRAINT fk_intake_drafts_job FOREIGN KEY (import_job_id) REFERENCES intake_import_jobs (id) ON DELETE SET NULL,
    CONSTRAINT fk_intake_drafts_store FOREIGN KEY (store_connection_id) REFERENCES store_connections (id) ON DELETE SET NULL,
    CONSTRAINT fk_intake_drafts_approved_order FOREIGN KEY (approved_order_id) REFERENCES orders (id) ON DELETE SET NULL,
    CONSTRAINT fk_intake_drafts_reviewer FOREIGN KEY (reviewed_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT chk_intake_drafts_status CHECK (status IN (
        'UPLOADED',
        'QUEUED',
        'PROCESSING',
        'EXTRACTION_PENDING',
        'REVIEW_REQUIRED',
        'APPROVED',
        'REJECTED',
        'FAILED'
    ))
);

CREATE INDEX idx_intake_drafts_merchant_status_created
    ON intake_order_drafts (merchant_id, status, created_at DESC);

CREATE INDEX idx_intake_drafts_conv
    ON intake_order_drafts (conversation_id);
