-- ============================================================================
-- Migration: V16__calling_review_only_default.sql
-- Purpose:   Phase 4E — Disable unattended automatic order confirmation by
--            default for newly created merchant calling configurations until
--            independent conversational accuracy & safety gates are met.
--            Existing merchant rows are preserved intact; production profile
--            additionally enforces `ordexa.calling.review-only-mode=true`.
-- ============================================================================

ALTER TABLE calling_configurations
    ALTER COLUMN auto_confirm_order_on_yes SET DEFAULT FALSE;
