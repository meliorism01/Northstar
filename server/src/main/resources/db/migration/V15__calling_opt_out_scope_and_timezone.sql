-- ============================================================================
-- Migration: V15__calling_opt_out_scope_and_timezone.sql
-- Purpose:   Phase 4A — Immediate Provisional Voice Opt-Out Suppression,
--            Channel-Scoped Communication Preferences (VOICE_ONLY vs ALL_CHANNELS),
--            Authorized Contact Restoration Provenance, and Merchant Timezone Config.
-- ============================================================================

ALTER TABLE calling_configurations
    ADD COLUMN merchant_timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata';

ALTER TABLE customer_calling_preferences
    ADD COLUMN opt_out_scope VARCHAR(24) NOT NULL DEFAULT 'ALL_CHANNELS';

ALTER TABLE customer_calling_preferences
    ADD COLUMN restored_by_user_id UUID;

ALTER TABLE customer_calling_preferences
    ADD COLUMN restored_reason VARCHAR(512);

ALTER TABLE customer_calling_preferences
    ADD COLUMN restored_at TIMESTAMP WITH TIME ZONE;

ALTER TABLE customer_calling_preferences
    ADD CONSTRAINT fk_ccp_restored_user FOREIGN KEY (restored_by_user_id) REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE customer_calling_preferences
    ADD CONSTRAINT chk_ccp_opt_out_scope CHECK (opt_out_scope IN ('VOICE_ONLY', 'ALL_CHANNELS'));

ALTER TABLE call_business_actions
    ADD COLUMN provisional_opt_out_active BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE call_business_actions
    ADD COLUMN opt_out_scope VARCHAR(24);

ALTER TABLE call_business_actions
    ADD CONSTRAINT chk_cba_opt_out_scope CHECK (opt_out_scope IS NULL OR opt_out_scope IN ('VOICE_ONLY', 'ALL_CHANNELS'));

CREATE INDEX idx_cba_merchant_customer_prov_opt_out
    ON call_business_actions (merchant_id, customer_id, provisional_opt_out_active);
