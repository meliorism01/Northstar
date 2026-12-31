# NORTHSTAR — Database & Flyway Audit

**Database Engine:** Supabase Cloud PostgreSQL `17.12` (Session Pooler, SSL required)  
**JPA / Hibernate Mode:** `spring.jpa.hibernate.ddl-auto: validate`  
**Total JPA Entities:** `52` · **Repositories:** `46`

---

## 1. Flyway Migrations Inventory (`V1`–`V11`)

| Version | Migration File | Purpose & Key Tables | Status |
|---|---|---|---|
| `V1` | `V1__init_foundation_metadata.sql` | Foundation metadata & extensions | Validated & Applied |
| `V2` | `V2__init_merchants_users_and_memberships.sql` | `merchants`, `users`, `merchant_memberships`, `authentication_sessions`, `audit_logs` | Validated & Applied |
| `V3` | `V3__init_customers_orders_and_history.sql` | `customers`, `orders`, `order_items`, `order_status_history` | Validated & Applied |
| `V4` | `V4__customer_intelligence.sql` | `customer_behavioural_events` & intelligence indexes | Validated & Applied |
| `V5` | `V5__ai_calling_agent.sql` | `calling_configurations`, `customer_calling_preferences`, `call_sessions`, `call_attempts`, `call_transcripts`, `call_events` | Validated & Applied |
| `V6` | `V6__next_best_intervention_engine.sql` | `intervention_policies`, `intervention_customer_consents`, `intervention_recommendations`, `intervention_recommendation_items`, `intervention_approvals`, `intervention_execution_logs`, `intervention_outcomes`, `intervention_audit_events`, `whatsapp_rescue_messages`, `rescue_effectiveness_records` | Validated & Applied |
| `V7` | `V7__unified_order_intake_foundation.sql` | `store_connections`, `intake_import_jobs`, `intake_csv_mapping_profiles`, `whatsapp_conversations`, `whatsapp_conversation_screenshots`, `whatsapp_conversation_messages`, `intake_order_drafts`, `order_addresses` | Validated & Applied |
| `V8` | `V8__ocr_text_extraction_layer.sql` | `ocr_documents` (`uq_ocr_docs_merchant_sha` on `(merchant_id, sha256_checksum)`) | Validated & Applied |
| `V9` | `V9__ai_intelligence_layer.sql` | `ai_conversation_analyses` (`device_used VARCHAR(32)`), `ai_detected_intents` | Validated & Applied |
| `V10` | `V10__canonical_data_validation.sql` | `canonical_validation_records`, `draft_field_correction_history` | Validated & Applied |
| `V11` | `V11__phase4_rto_and_phase5_nbie_rescue.sql` | `rto_risk_assessments`, `merchant_risk_configurations`, `courier_events`, `pin_code_performances` | Validated & Applied |

---

## 2. Integrity, Isolation & Gaps

- **Schema Parity:** All 11 Flyway migrations validate cleanly under both H2 PostgreSQL compatibility mode (`mvn test`) and live Supabase PostgreSQL `17.12` (`ddl-auto: validate`).
- **Idempotency & Concurrency:** Strong unique constraints on `uq_call_sessions_merchant_order`, `uq_call_events_webhook_id`, `uq_ocr_docs_merchant_sha`, `orders.deduplication_key`, `courier_events` idempotency, and `@Version` optimistic locking on `call_sessions`.
- **Tenant Isolation Gap (DB Level):** Every table carries `merchant_id` FK and composite merchant indexes, and all Spring Data queries filter by `merchantId` from `TenantContextHolder`. However, **PostgreSQL Row-Level Security (`RLS`) is not enabled** in `V1`–`V11`.
- **Testcontainers Gap:** `PostgresTestcontainersIntegrationTest` is skipped locally because Docker is unavailable on this host.
