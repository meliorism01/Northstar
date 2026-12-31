# NORTHSTAR (formerly ORDEXA) — Complete System Technical Audit

**Audit Date:** 2026-12-31  
**Auditor Role:** Senior Software Architect, Principal Backend Engineer, AI/ML Engineer & QA Auditor  
**Scope:** Full-repository static, architectural, security, and live test verification (zero application code modified).

---

## 1. Executive Summary & Feature-Weighted Completion Scorecard

| Audit Domain | Weight | Score | Status Summary |
|---|---:|---:|---|
| **Backend Core & Business Engines** | 20% | **79.4%** | 16 controllers, 54 services, 46 repos, 52 entities; Auth, Intake, Customer Graph, RTO V2, NBIE, and Calling (`SANDBOX`) verified. NDR backend & Meta WhatsApp API missing. |
| **Database & Flyway Migrations (`V1`–`V11`)** | 15% | **80.0%** | Flyway V1–V11 validated on Supabase PostgreSQL 17.12 (`ddl-auto: validate`); tenant isolation enforced in app layer, but PostgreSQL RLS policies are not enabled. |
| **AI & OCR Microservices** | 20% | **75.0%** | `ocr-service` (`PP-OCRv5`, `:8091`) & `ai-service` (`Qwen/Qwen3-VL-2B-Instruct`, `:8092`, CUDA NF4) verified live (`8/8` & `5/5` pytest). `voice-service` lacks `node_modules`/SIP keys; raw image pixels disabled by default. |
| **Frontend Application (React 18 + Vite)** | 20% | **73.3%** | 10 pages 100% live-connected; 2 hybrid (`DashboardPage` chart series mocked; `SettingsPage` rules local); 3 pages (`AnalyticsPage`, `FinancialIntelligencePage`, `NdrRecoveryPage`) 100% mock `useOrdexaStore`. |
| **External Integrations & Channels** | 15% | **57.1%** | CSV & Manual intake complete. Shopify/WooCommerce/LiveKit/Courier webhooks implemented structurally but `BLOCKED` without live external credentials. Meta WhatsApp Cloud API `NOT IMPLEMENTED`. |
| **Testing & Production Readiness** | 10% | **75.0%** | `88/88` Maven tests (1 Testcontainers skipped), `8/8` OCR pytest, `5/5` AI pytest, `vite build` pass. No frontend unit/E2E tests; in-memory rate limiter; no CI/CD workflow. |
| **Weighted Overall Implementation** | **100%** | **73.6% (~74%)** | Strong core backend + AI/RTO/NBIE engines; primary gaps are 3 mock frontend analytics/NDR pages, external store/telecom activation, and production hardening. |

### Feature Count Breakdown (35 Audited Capabilities)
- **COMPLETE:** 21
- **PARTIALLY COMPLETE:** 6
- **BLOCKED (Code Complete, External Credentials/Docker Unavailable):** 4
- **NOT IMPLEMENTED:** 4
- **BROKEN:** 0 (after prior WhatsApp OCR/Qwen/Rescue fixes; see Broken Points Register for historical & residual edge issues)

---

## 2. Actual System Architecture

```mermaid
flowchart LR
    UI["React 18 + Vite (:5173)<br/>16 Routes · Zustand Auth + Legacy Store"] -->|"REST /api/v1/* (JWT + HttpOnly Refresh)"| SB["Spring Boot 3.4.3 (:8080)<br/>Modular Monolith (Java 17/21)"]
    SB -->|"JDBC + Flyway V1-V11"| PG["Supabase Cloud PostgreSQL 17.12<br/>52 Entities · ddl-auto: validate"]
    SB -->|"HTTP/1.1 Multipart (:8091)"| OCR["ocr-service (FastAPI)<br/>PP-OCRv5 (CPU)"]
    SB -->|"HTTP/1.1 JSON (:8092)"| AI["ai-service (FastAPI)<br/>Qwen3-VL-2B-Instruct (CUDA NF4)"]
    SB -->|"SANDBOX Default / HTTP :3104 (DRY_RUN)"| VS["voice-service (Node.js)<br/>LiveKit + Sarvam + OpenAI (Pending LIVE)"]
```

---

## 3. Module-by-Module Technical Findings

### A. Customer Intelligence Graph — **COMPLETE**
- **Backend:** `CustomerIntelligenceService`, `CustomerIntelligenceController` (`/api/v1/intelligence/*`), `V4__customer_intelligence.sql`.
- **Capabilities:** Merchant-scoped customer profiles, LTV, repeat purchase rate, payment distribution (COD vs Prepaid), order outcome tracking (distinguishing pre-delivery cancellation from courier RTO), deterministic customer segmentation (`NEW_CUSTOMER`, `REPEAT_CUSTOMER`, `HIGH_VALUE`, etc.), product preferences & co-purchases, and purchase timeline.
- **Frontend:** `CustomerGraphPage.jsx` (`/app/graph`) is 100% connected to backend APIs with Constellation Graph visualization and Customer 360 modal.

### B. AI RTO Rescue Engine (`RTO_ENGINE_V2`) — **COMPLETE**
- **Backend:** `RtoRiskScoringService` + `RtoRiskAssessmentService` + `RtoRiskController` (`/api/v1/risk/*`), `V11__phase4_rto_and_phase5_nbie_rescue.sql`.
- **Architecture:** Deterministic Four-Pillar scoring (`BEHAVIOURAL`, `ORDER`, `CALLING_OUTCOME`, `HISTORICAL_PIN`), clamped `0–100`, configurable `MerchantRiskConfiguration` thresholds (default `0–24 LOW`, `25–54 MEDIUM`, `55–100 HIGH`), `PinCodePerformance` sample-thresholded intelligence, and idempotent `CourierEventNormalizationService`.
- **Frontend:** `RescueCentrePage.jsx` (`/app/rescue`) and `OrdersPage.jsx` Order Detail Drawer both consume persisted backend assessments (`/api/v1/risk/assessments`, `/risk/orders/{id}`).

### C. Order Management & Unified Intake — **COMPLETE**
- **Backend:** `OrderController`, `OrderIntakeController`, `OrderDraftService`, `CanonicalOrderIngestionService`, `DraftCanonicalValidationService` (`V3`, `V7`, `V10`).
- **Capabilities:** Standardized canonical pipeline across Manual, CSV, WhatsApp, Shopify, and WooCommerce sources. Enforces merchant approval (`OrderDraft` -> `Order`), separation of `PaymentStatus` and `FulfillmentStatus`, and automatic RTO + NBIE evaluation upon approval.

### D. WhatsApp Intelligence — **PARTIALLY COMPLETE**
- **Inbound Screenshot OCR + Qwen3-VL + Canonical Mapping:** **COMPLETE & LIVE-VERIFIED.** Single upload triggers `PP-OCRv5` (`:8091`) → `ConversationReconstructionService` → `OcrStructuredFieldExtractor` → `Qwen3-VL-2B-Instruct` (`:8092`) → `OrderDraft` → `DraftCanonicalValidationService`.
- **Outbound / Inbound Live WhatsApp Business Messaging:** **NOT IMPLEMENTED.** `WhatsAppRescueService` persists messages locally in `whatsapp_rescue_messages` with `sandbox_mode = true`; no Meta WhatsApp Cloud API client exists.

### E. NBIE (Next-Best-Intervention Engine) — **COMPLETE**
- **Backend:** `InterventionEngineService`, `InterventionInputAssembler`, `InterventionRuleEvaluator`, `InterventionFeasibilityService`, `InterventionRankingService`, `InterventionController` (`/api/v1/interventions/*`), `NbieRescueController` (`/api/v1/nbie/*`) (`V6`, `V11`).
- **Capabilities:** Strictly advisory (`COD_CONFIRMATION`, `ADDRESS_CLARIFICATION`, `HUMAN_REVIEW`, `OPTIONAL_PARTIAL_ADVANCE`, `NO_INTERVENTION`). Reuses `RTO_ENGINE_V2`, enforces consent & TRAI DND quiet hours, persists `rtoRiskFactors`, `courierOutcomes`, and `qwenIntelligence` in `evidenceSnapshot`.
- **Frontend:** `InterventionsPage.jsx` (`/app/interventions`) displays full pillar scores, factor deltas, courier telemetry, Qwen intents, and approval/execution/outcome workflows.

### F. Integrations — **PARTIALLY COMPLETE / BLOCKED**
- **CSV & Manual Intake:** **COMPLETE.**
- **Shopify & WooCommerce:** Code implemented (`StoreIntegrationsController`, `ShopifyIntegrationService`, `WooCommerceIntegrationService`, AES-256 encrypted credentials, HMAC webhook verification), **`BLOCKED`** on live external store verification due to absence of test store credentials.
- **Courier Webhooks & Live Calling:** `POST /api/v1/risk/courier-events` implemented (`simulated` flag supported); `voice-service` (`:3104`) implemented for LiveKit + Sarvam + OpenAI, **`BLOCKED`** on `voice-service/node_modules`, DLT KYC, and SIP trunk credentials.

### G. Frontend Analytics, Financial Ledger & NDR Recovery — **MOCKED / NOT IMPLEMENTED**
- `AnalyticsPage.jsx`, `FinancialIntelligencePage.jsx`, and `NdrRecoveryPage.jsx` read exclusively from local Zustand `useOrdexaStore` mock arrays (`orders`, `customers`, `ndrCases`, `messagingExpenses`).
- `DashboardPage.jsx` fetches live KPIs from `/api/v1/orders` and `/api/v1/customers`, but its `MirroredCapsuleChart` series (`capsuleSeries`) uses hardcoded numbers (`34 + boost`, etc.) and its activity/NDR widgets read from `useOrdexaStore`.
- `SettingsPage.jsx` uses real `workspaceApi` for workspace/members, while `automationRules`, `privacySettings`, and `notificationPrefs` are local Zustand state only.

---

## 4. Security & Production Readiness Assessment

- **Strengths:** Stateless JWT + `HttpOnly` refresh cookies, BCrypt (`strength=10`), `@PreAuthorize` RBAC (`VIEWER`, `OPERATOR`, `ADMIN`, `OWNER`), merchant-scoped `TenantContextHolder`, `SecurityConfig` security headers (`X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`), HMAC-SHA256 webhook verification (`CallingWebhookController`, Shopify, WooCommerce), and `ddl-auto: validate`.
- **Production Risks:**
  1. Fallback dev secrets in `application.yml`, `application-local.yml`, and `application-supabase.yml` (mitigated only when `SPRING_PROFILES_ACTIVE=prod` is explicitly set).
  2. `AuthRateLimitFilter` uses an unbounded in-memory `ConcurrentHashMap` covering only `/login` and `/register` (not distributed; `/refresh`, `/ai/*`, `/ocr/*` unthrottled).
  3. No PostgreSQL Row-Level Security (RLS) policies in `V1`–`V11`; multi-tenancy relies solely on JPA repository `merchantId` filtering.
  4. `csrf().disable()` is acceptable for pure Bearer JWT, though `/api/v1/auth/refresh` uses an `HttpOnly` cookie with `SameSite=Lax` (recommended to enforce `SameSite=Strict` or CSRF double-submit in `prod`).

---

## 5. Remaining Effort Estimate (To Production-Ready SaaS)
- **Wire `AnalyticsPage`, `FinancialIntelligencePage`, `NdrRecoveryPage`, `DashboardPage` charts, & `SettingsPage` rules to backend APIs:** ~2–3 weeks (1 full-stack engineer).
- **Meta WhatsApp Cloud API + Live Courier Webhook Connectors:** ~1–2 weeks.
- **Voice Service Live Activation (`npm install`, LiveKit Egress recording storage, Vobiz DLT KYC, staging SIP test):** ~1 week (plus carrier KYC lead time).
- **Production Hardening (Redis rate limiting, PostgreSQL RLS policies, frontend E2E tests, CI/CD):** ~1–2 weeks.
- **Total Estimated Effort to Production:** **~5–8 engineering weeks.**
