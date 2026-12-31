# NORTHSTAR — Feature Completion Matrix

**Classification Legend:**
- `COMPLETE`: Implemented end-to-end (DB + Backend + Frontend/Service) and verified via tests or live execution.
- `PARTIALLY COMPLETE`: Core logic implemented, but missing backend persistence, live external API, or using partial mock data.
- `BLOCKED`: Code implemented, but live verification/activation is blocked by missing external credentials, Docker, or local dependencies.
- `NOT IMPLEMENTED`: No backend implementation or real data wiring exists.
- `BROKEN`: Present but non-functional at runtime.

---

| # | Domain | Feature | Classification | Evidence / Notes |
|---:|---|---|---|---|
| 1 | Auth & Tenancy | User Registration, Login, JWT + Refresh Cookies | `COMPLETE` | `AuthController`, `JwtTokenService`, `application-supabase.yml`, `88` Maven tests pass. |
| 2 | Auth & Tenancy | Multi-Workspace Selection & RBAC (`OWNER`–`VIEWER`) | `COMPLETE` | `MerchantWorkspaceController`, `@PreAuthorize("@tenantAuth.hasMinimumRole(...)")`. |
| 3 | Auth & Tenancy | Rate Limiting on Auth & AI Endpoints | `PARTIALLY COMPLETE` | `AuthRateLimitFilter` covers `/login` & `/register` in-memory only; `/refresh`, `/ai/*`, `/ocr/*` unthrottled. |
| 4 | Database | Flyway Migrations `V1`–`V11` + Hibernate `validate` | `COMPLETE` | Validated on H2 (`mvn test`) and live Supabase PostgreSQL 17.12. |
| 5 | Database | PostgreSQL Row-Level Security (RLS) | `NOT IMPLEMENTED` | Tenant isolation enforced in JPA queries; no `ENABLE ROW LEVEL SECURITY` in `V1`–`V11`. |
| 6 | Order Management | Manual Order Intake (Direct & Draft) | `COMPLETE` | `POST /api/v1/intake/manual`, `OrderIntakePage.jsx`. |
| 7 | Order Management | CSV Batch Upload, Column Mapping & Preview | `COMPLETE` | `/api/v1/intake/csv/*`, `OrderIntakePage.jsx`. |
| 8 | Order Management | Order Lifecycle Transitions & History | `COMPLETE` | `OrderController`, `OrdersPage.jsx`, `order_status_history`. |
| 9 | Order Management | Canonical Data Validation & Field Provenance | `COMPLETE` | `DraftCanonicalValidationService`, `V10`, `OrderDraft` -> `Order` approval gate. |
| 10 | Customer Graph | Customer Profiling, LTV & Payment Behaviour | `COMPLETE` | `CustomerIntelligenceService`, `CustomerGraphPage.jsx`. |
| 11 | Customer Graph | Customer Segmentation & Product Co-Purchase Graph | `COMPLETE` | `V4`, `/api/v1/intelligence/segments`, `/products/co-purchases`. |
| 12 | AI & OCR | Standalone OCR Extraction (`PP-OCRv5` `:8091`) | `COMPLETE` | `ocr-service`, `8/8` pytest passed; live-verified (`0.9524` conf). |
| 13 | AI & OCR | WhatsApp Screenshot Auto-OCR + SHA-256 Deduplication | `COMPLETE` | `OrdexaOcrProviderImpl`, `ConversationReconstructionService`. |
| 14 | AI & OCR | Qwen3-VL-2B-Instruct Inference (`:8092`, CUDA NF4) | `COMPLETE` | `ai-service`, `5/5` pytest passed; live-verified (`~42s` on RTX 4050). |
| 15 | AI & OCR | Multimodal Raw Pixel Attachment in Live Upload | `PARTIALLY COMPLETE` | `includeScreenshotImages` defaults to `false`; Qwen analyzes reconstructed OCR text. |
| 16 | AI & OCR | OCR + Qwen Structured Reconciliation & Auto Draft Sync | `COMPLETE` | `OcrStructuredFieldExtractor` + `AiProcessingOrchestrator`. |
| 17 | RTO Risk Engine | Deterministic Four-Pillar RTO Scoring (`RTO_ENGINE_V2`) | `COMPLETE` | `RtoRiskAssessmentService`, `V11`, live-verified (`0`/`34`/`42`/`62`/`100`). |
| 18 | RTO Risk Engine | Merchant Configurable Thresholds & Calibration | `COMPLETE` | `MerchantRiskConfiguration`, `RtoCalibrationService`. |
| 19 | RTO Risk Engine | PIN-Code Performance Intelligence | `COMPLETE` | `PinCodeIntelligenceService` (`minHistoricalSampleSize=5`). |
| 20 | RTO Risk Engine | AI RTO Rescue Page (`/app/rescue`) Live Backend UI | `COMPLETE` | `RescueCentrePage.jsx` + `GET /api/v1/risk/assessments`. |
| 21 | NBIE Engine | Deterministic Rule Evaluation, Consent & DND Gate | `COMPLETE` | `InterventionEngineService`, `InterventionInputAssembler`, `V6`. |
| 22 | NBIE Engine | NBIE Interventions Queue (`/app/interventions`) | `COMPLETE` | `InterventionsPage.jsx` with 4-pillar deltas, courier telemetry, Qwen intents. |
| 23 | Calling Agent | Calling Queue, Scheduler, DND & Sandbox Simulation | `COMPLETE` | `CallingWorkflowService`, `CallingQueueScheduler`, `CallingIntelligencePage.jsx`. |
| 24 | Calling Agent | LiveKit + Sarvam + OpenAI SIP Voice Worker | `BLOCKED` | `voice-service/` implemented; `node_modules` not installed & no LiveKit/Sarvam/Vobiz keys. |
| 25 | Calling Agent | Call Recording Storage (LiveKit Egress) | `NOT IMPLEMENTED` | `call_attempts.recording_url` column exists; egress upload pipeline not built. |
| 26 | WhatsApp | Outbound/Inbound Meta WhatsApp Business Cloud API | `NOT IMPLEMENTED` | `WhatsAppRescueService` is `sandbox_mode=true` DB-only. |
| 27 | Integrations | Shopify OAuth, GraphQL Sync & HMAC Webhooks | `BLOCKED` | `ShopifyIntegrationService` implemented; untested against a live Shopify store. |
| 28 | Integrations | WooCommerce REST v3 Sync & Webhooks | `BLOCKED` | `WooCommerceIntegrationService` implemented; untested against a live WooCommerce store. |
| 29 | Integrations | Courier Webhook Ingestion (`POST /risk/courier-events`) | `PARTIALLY COMPLETE` | Normalization & idempotency complete; no live courier API polling/credentials. |
| 30 | Frontend | Dashboard (`/app/dashboard`) | `PARTIALLY COMPLETE` | KPIs from `/orders` & `/customers`; `capsuleSeries` chart & NDR/activity mocked via `useOrdexaStore`. |
| 31 | Frontend | Analytics Page (`/app/analytics`) | `NOT IMPLEMENTED` | 100% mock `useOrdexaStore` data; zero backend API calls. |
| 32 | Frontend | Financial Intelligence Page (`/app/financial`) | `NOT IMPLEMENTED` | 100% mock `useOrdexaStore` data; zero backend API calls. |
| 33 | Frontend | NDR Recovery Page (`/app/ndr`) | `NOT IMPLEMENTED` | 100% mock `useOrdexaStore` data; no backend NDR module exists. |
| 34 | Frontend | Settings Page (`/app/settings`) | `PARTIALLY COMPLETE` | Workspace & members live (`workspaceApi`); automation/privacy/notification toggles local Zustand only. |
| 35 | Testing & Infra | Automated Tests & Docker/PostgreSQL Verification | `BLOCKED` | `88/88` Maven (H2), `8/8` OCR, `5/5` AI, `vite build` pass; `PostgresTestcontainersIntegrationTest` skipped (no Docker). |
