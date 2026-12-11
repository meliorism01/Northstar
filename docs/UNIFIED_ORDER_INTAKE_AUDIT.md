# ORDEXA — Unified Order Intake Foundation (Phase 2) Pre-Implementation Audit

**Audit Date:** `2026-12-11`  
**Branch:** `main` (`HEAD` at `c17708a`)  
**Objective:** Audit the complete existing ORDEXA / NORTHSTAR repository before implementing the channel-independent Unified Order Intake Foundation across Shopify, WooCommerce, CSV Uploads, Manual Entry, WhatsApp Chat Screenshots, and future Marketplace connectors.

---

## 1. Existing Architecture Overview

The repository is a modular monolith comprising:
- **Backend (`server/`):** Spring Boot `3.4.3` (Hibernate `6.6.8.Final` with `spring.jpa.hibernate.ddl-auto=validate`, Flyway `V1`–`V6`, JJWT `0.12.6`, Spring Security stateless JWT + workspace RBAC). Note: `pom.xml` targets Java 17 by default with an automatic `java21` Maven profile on JDK 21+; the active host compiler is OpenJDK Temurin `17.0.20.1`, so all code must remain Java 17/21 bytecode-compatible.
- **Database:** Hosted **Supabase PostgreSQL `17.12`** (`supabase` profile) and H2 (`MODE=PostgreSQL`) for automated MockMvc/SpringBootTest suites (`test` profile). All Flyway migrations must validate cleanly against **both** PostgreSQL 17 and H2 `MODE=PostgreSQL`.
- **Frontend (`src/`):** React `18.3.1`, Vite `6.4.6`, Tailwind CSS `3.4.17`, Zustand `5.0.2`, React Router `6.28.0`, Lucide icons, and custom design primitives in `src/components/ui/Primitives.jsx`.
- **Voice Service (`voice-service/`):** Stateless Node.js service running in `DRY_RUN` mode (`liveCallsEnabled=false`).

---

## 2. Existing Reusable Components (Must Extend, Not Duplicate)

| Domain | Existing Classes / Files | Reusability Assessment |
| :--- | :--- | :--- |
| **Order Domain** | `Order.java`, `OrderItem.java`, `OrderStatus.java`, `OrderSource.java`, `PaymentMethod.java`, `PaymentStatus.java`, `OrderStatusHistory.java`, `OrderRepository.java`, `OrderService.java` | **Extend directly.** `orders` and `order_items` already drive Customer Intelligence, Calling Agent, Four-Pillar RTO, and NBIE. Adding nullable/defaulted canonical columns (`external_order_id`, `store_connection_id`, `import_job_id`, `tax_amount`, `fulfillment_status`, `deduplication_key`, etc.) and a normalized `order_addresses` table preserves 100% compatibility while enabling full multi-channel intake. |
| **Customer Matching** | `Customer.java`, `CustomerRepository.java`, `CustomerService.java` | **Reuse & extend.** `Customer` is already merchant-scoped (`UNIQUE (merchant_id, phone_number)`), supporting cross-store customer identity within the same merchant while preventing cross-merchant leakage. We will add non-throwing phone normalization in the Intake Normalization/Validation pipeline and optional `external_customer_id` / `acquisition_source` metadata on `customers`. |
| **Tenant Security & RBAC** | `JwtAuthenticationFilter`, `TenantContextHolder`, `TenantAuthorizationService` (`@PreAuthorize("@tenantAuth.hasMinimumRole(...)")`), `MerchantRole`, `AuditLogRepository` | **Reuse directly** on all `/api/v1/intake/**` and merchant-facing `/api/v1/integrations/**` endpoints. |
| **Webhook Security Pattern** | `SecurityConfig.java`, `CallingWebhookController.java`, `WebhookSignatureVerifier.java` | **Follow pattern.** `SecurityConfig` permits unauthenticated POSTs to provider webhook paths while controllers enforce cryptographic HMAC-SHA256 verification (`X-Shopify-Hmac-Sha256`, `X-WC-Webhook-Signature`) against raw request bytes. |
| **Customer Intelligence** | `CustomerIntelligenceService.java`, `CustomerIntelligenceCalculator.java`, `CustomerBehaviouralEventRepository` | **Reuse directly.** Because Customer Intelligence aggregates directly over `orders`, `order_items`, `customers`, and `customer_behavioural_events`, every canonical order persisted into `orders` automatically updates the Customer Graph, RFM metrics, and segments. |
| **Four-Pillar RTO Engine** | `RtoRiskScoringService.java`, `RtoRiskAssessmentDto.java` | **Reuse directly.** Invoked safely (non-blocking `try/catch` observability) on newly created canonical `Order` entities — never on incomplete `OrderDraft` records. |
| **NBIE Engine** | `com.ordexa.intervention.*` | **Preserve untouched.** Triggered only via policy/operator evaluation on canonical orders, never automatically during raw ingestion. |
| **Frontend Primitives & API Client** | `src/components/ui/Primitives.jsx`, `src/services/api/apiClient.js`, `src/store/useAuthStore.js`, `src/store/useOrdexaStore.js` | **Reuse directly.** Note: `apiClient.js` currently sets `Content-Type: application/json` whenever `body` is non-null; we will enhance `apiClient.js` to detect `FormData` so `multipart/form-data` CSV and WhatsApp screenshot uploads work natively with automatic JWT refresh. |

---

## 3. Missing Functionality Identified in Audit

1. **Placeholder Packages Only for Integrations & Stores:**
   - `com.ordexa.integration` and `com.ordexa.store` contain only 4-line `package-info.java` files. No `StoreConnection` entity, encryption service, OAuth state flow, Shopify GraphQL client, WooCommerce REST client, or webhook event ledger exists yet.
   - Frontend `src/pages/IntegrationsPage.jsx` currently renders hardcoded mock stores from `useOrdexaStore.js` (`mockData.js`) with no backend API calls.
2. **Basic Single-Pass CSV Importer Only:**
   - `CsvOrderImportService.java` requires exact fixed headers (`customerName`, `customerPhone`, `productName`, `sku`, `quantity`, `unitPrice`, `paymentMethod`, `shippingAddress`) and imports synchronously in one step without header detection, column mapping profiles, preview, 5-state validation (`VALID`, `INVALID`, `MISSING`, `NEEDS_REVIEW`, `UNKNOWN`), job tracking, or streaming batch support.
3. **Canonical Model Gaps:**
   - `orders` lacks `external_order_id`, `external_order_number`, `store_connection_id`, `import_job_id`, `source_event_id`, `source_payload_ref`, `source_created_at`, `received_at`, `tax_amount`, `fulfillment_status`, `customer_instructions`, `deduplication_key`, and structured address fields (`house_flat_number`, `address_line1`, `address_line2`, `locality`, `landmark`, `city`, `state_region`, `pincode`, `country`, `completeness_status`).
   - `order_items` lacks `external_product_id`, `discount`, `variant_title`, `size`, and `color`.
   - `OrderSource` only defines `MANUAL`, `SHOPIFY`, `WOOCOMMERCE`, `CSV` (missing `WHATSAPP_SCREENSHOT`, `WHATSAPP_BUSINESS`, `INSTAGRAM`, `AMAZON`, `FLIPKART`, `MARKETPLACE_OTHER`).
4. **No Source Adapter, Normalization, 10-Validator Engine, or Order Draft System:**
   - No `OrderSourceAdapter` contract, central `OrderNormalizationService`, deterministic 10-component `OrderValidationEngine`, or `OrderDraft` review/approval lifecycle exists.
5. **No WhatsApp Screenshot Intake or AI Provider Interfaces:**
   - No private merchant-scoped binary object storage abstraction (Supabase Storage / private local storage fallback), conversation grouping, `OcrProvider` / `ConversationExtractionProvider` / `IntentClassificationProvider` / `OrderExtractionProvider` contracts, or field-level provenance/confidence draft review UI exists.

---

## 4. Required Database Changes (`V7__unified_order_intake_foundation.sql`)

Additive migration `V7__unified_order_intake_foundation.sql` (compatible with both Supabase PostgreSQL 17 and H2 `MODE=PostgreSQL`):
1. **`store_connections`**: Merchant-scoped connected stores (`SHOPIFY`, `WOOCOMMERCE`, future marketplaces), AES-GCM encrypted credentials, OAuth nonce/state, scopes, API version, sync counters, webhook health.
2. **`intake_import_mapping_profiles`**: Reusable merchant-scoped CSV header-to-canonical-field mapping profiles.
3. **`intake_import_jobs`**: Persistent, observable, retry-safe job tracking for CSV imports, Shopify/WooCommerce syncs, and WhatsApp screenshot batches.
4. **`intake_webhook_events`**: Idempotent external webhook ledger (`UNIQUE (platform, store_connection_id, webhook_event_id)`) with HMAC verification flag, out-of-order timestamp guard, and payload storage reference.
5. **`whatsapp_conversations`**, **`whatsapp_conversation_screenshots`**, **`whatsapp_conversation_messages`**: Multi-screenshot conversation grouping, sequence ordering, SHA-256 duplicate screenshot detection, private merchant-scoped storage object keys (zero binary blobs in PostgreSQL), and typed OCR/message metadata.
6. **`intake_order_drafts`**: Universal `OrderDraft` staging table (`UPLOADED`, `QUEUED`, `PROCESSING`, `EXTRACTION_PENDING`, `REVIEW_REQUIRED`, `APPROVED`, `REJECTED`, `FAILED`) storing candidate customer/address/item/financial JSONB structures, per-field confidence/provenance, missing fields, and validation issues.
7. **Extend Existing Canonical Tables Additively**:
   - Expand `orders.chk_orders_source` to include `WHATSAPP_SCREENSHOT`, `WHATSAPP_BUSINESS`, `INSTAGRAM`, `AMAZON`, `FLIPKART`, `MARKETPLACE_OTHER`.
   - Add nullable/defaulted canonical columns on `orders`, `order_items`, and `customers`, plus `UNIQUE (merchant_id, deduplication_key)` and `UNIQUE (merchant_id, source, store_connection_id, external_order_id)`.
   - Create normalized `order_addresses` (`SHIPPING`, `BILLING`) linked to `orders(id)`.

---

## 5. Backend Implementation Plan

- **`com.ordexa.store`**:
  - `StoreConnection`, `StoreConnectionStatus`, `StorePlatform`, `WebhookHealthStatus`, `StoreConnectionRepository`, `CredentialEncryptionService` (AES-256-GCM derived from configured key material; secrets never serialized to DTOs).
- **`com.ordexa.intake.storage`**:
  - `IntakeObjectStorageService` interface + `SupabaseAndLocalPrivateStorageService` (supports Supabase Storage REST API when `SUPABASE_STORAGE_URL` & `SUPABASE_SERVICE_ROLE_KEY` are configured, with automatic merchant-isolated private filesystem storage fallback for local/test runs and HMAC-signed short-lived download tokens — never public URLs and never DB `BYTEA`).
- **`com.ordexa.intake.canonical` & `normalization` & `validation`**:
  - Canonical DTOs (`CanonicalOrderCandidate`, `CanonicalCustomerData`, `CanonicalAddressData`, `CanonicalOrderItemData`, `CanonicalSourceMetadata`).
  - `OrderNormalizationService`: Normalizes phone numbers, currencies, addresses, line items, timestamps, and payment modes (keeping unknown payment mode `UNKNOWN`/`null` — never assuming `COD`).
  - `OrderValidationEngine` with all 10 required deterministic validators returning `ValidationState` (`VALID`, `INVALID`, `MISSING`, `NEEDS_REVIEW`, `UNKNOWN`) and field-level issues.
- **`com.ordexa.intake.adapter`**:
  - `OrderSourceAdapter<T>` implemented by `ManualOrderAdapter`, `CsvOrderAdapter`, `WhatsAppScreenshotAdapter`, `ShopifyOrderAdapter`, `WooCommerceOrderAdapter`, and `FutureMarketplaceAdapter`.
- **`com.ordexa.intake.ai`**:
  - Versioned (`EXTRACTION_SCHEMA_V1`) provider-independent interfaces: `OcrProvider`, `IntentClassificationProvider`, `ConversationExtractionProvider`, `OrderExtractionProvider`, backed by explicit development stub implementations (`StubDevelopmentOcrProvider`, etc., clearly marked `stub=true`, `provider="DEV_STUB_NON_AI"`).
- **`com.ordexa.intake.service` & `com.ordexa.integration`**:
  - `CanonicalOrderIngestionService` (deduplication, customer resolution, canonical `Order` + `OrderAddress` persistence, non-blocking `RtoRiskScoringService` assessment, zero automatic call/intervention dispatch).
  - `CsvIntakeService` (streaming CSV reader, header auto-detection, mapping profile CRUD, preview, validation, batch import, error report).
  - `WhatsAppScreenshotIntakeService` & `OrderDraftService` (PNG/JPG/JPEG/WEBP validation, private storage, conversation grouping, stub extraction pipeline, draft review/edit/approve/reject).
  - `ShopifyIntegrationService` & `ShopifyGraphQlClient` (OAuth URL + state nonce, OAuth callback + HMAC verification, webhook HMAC-SHA256 on raw body for `orders/create`, `orders/updated`, `orders/cancelled`, `fulfillments/create`, `fulfillments/update`, out-of-order protection, paginated GraphQL Admin API client using configurable API version `2025-01`).
  - `WooCommerceIntegrationService` & `WooCommerceRestClient` (encrypted consumer key/secret connection, `X-WC-Webhook-Signature` base64 HMAC-SHA256 verification, REST v3 paginated order sync).
  - `IntakeBackgroundJobExecutor` (async/retry-safe DB-backed job runner abstraction without requiring RabbitMQ).

---

## 6. Frontend Implementation Plan

1. **Enhance `src/services/api/apiClient.js`**: Support `FormData` bodies (omitting `Content-Type: application/json` so browser sets multipart boundary) while preserving bearer auth and 401 refresh.
2. **Create `src/services/api/intakeApi.js` & `src/services/api/integrationsApi.js`**: Complete real API bindings for intake overview, jobs, manual intake, CSV upload/mapping/preview/process/errors, WhatsApp screenshot upload/conversations/draft review/approve/reject, and Shopify/WooCommerce store connections & sync.
3. **Create Unified Order Intake Workspace (`src/pages/OrderIntakePage.jsx`, route `/app/intake`)**:
   - Intake KPIs (total orders by source, pending/failed imports, drafts awaiting review, connected stores, recent jobs).
   - Source launcher tabs: **Manual Order** (with existing customer picker, multi-item builder, structured address + landmark, save-as-draft vs create order), **CSV Import Wizard** (upload → column mapper + saved profiles → normalized validation preview → batch import → error report), **WhatsApp Screenshot Intake** (multi-image drag-and-drop → conversation grouping → AI-stub vs merchant-confirmed field provenance badges, confidence indicators, editable draft form → Approve / Reject), plus quick links to **Shopify / WooCommerce** & labelled Coming Soon connectors (Instagram, WhatsApp Business API, Amazon, Flipkart).
4. **Upgrade `src/pages/IntegrationsPage.jsx` (`/app/integrations`)**:
   - Replace mock Zustand store cards with real PostgreSQL-backed `store_connections` management for Shopify (OAuth initiation, connected stores, webhook health, sync trigger, disconnect) and WooCommerce (REST v3 connection modal, webhook health, sync trigger, disconnect), while clearly distinguishing verified local/sandbox fixture syncs from live external credentials.

---

## 7. Integration Dependencies & Compatibility Risks

- **Raw Body Preservation for Webhook HMACs:** Shopify (`X-Shopify-Hmac-Sha256`) and WooCommerce (`X-WC-Webhook-Signature`) compute HMAC-SHA256 over exact raw HTTP request bytes. Webhook controllers must accept `byte[]` / `String` raw body directly before Jackson deserialization.
- **Backward Compatibility with Existing `OrdersPage` & 65 Existing Tests:**
  - Existing `/api/v1/orders` and `/api/v1/orders/import-csv` endpoints and `OrderSummaryDto` / `CreateOrderRequest` signatures must remain intact so all 65 existing backend tests and `OrdersPage.jsx` continue working without regression.
  - `PaymentMethod` enum values (`COD`, `PREPAID`, `UPI`, `CARD`, `NETBANKING`) must remain unchanged on confirmed `Order` rows so `CustomerIntelligenceCalculator` payment distribution maps stay backward-compatible, while `CanonicalPaymentMode` (`COD`, `PREPAID`, `UPI`, `CARD`, `NETBANKING`, `UNKNOWN`) represents unverified/missing payment modes during normalization and `OrderDraft` review.
