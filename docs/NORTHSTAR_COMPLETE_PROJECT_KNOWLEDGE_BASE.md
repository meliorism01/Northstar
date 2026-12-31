# NORTHSTAR — Complete Project Knowledge Base

**Documentation Date:** 31 December 2026  
**Project Name:** NORTHSTAR (formerly ORDEXA)  
**Repository:** `https://github.com/meliorism01/Northstar`  
**Default Branch:** `main`  
**Verified Commit Hash:** `31e57901c5e4ae906cc4bc68cc80b64b6b84fa9e`

> **Purpose of This Document:** This is the self-contained master technical and product knowledge base for NORTHSTAR, structured for direct ingestion by Google Gemini Notebook, engineering onboarding, architectural reviews, and technical demonstrations. Every module, service name, database migration, and test figure reflects verified repository evidence as of 31 December 2026.

---

## Chapter 1: Project Identity

### 1.1 What NORTHSTAR Is
**NORTHSTAR** (formerly **ORDEXA**) is a multi-tenant, AI-powered commerce intelligence, order management, and Return-to-Origin (**RTO**) prevention SaaS platform designed primarily for Indian Direct-to-Consumer (**D2C**) brands, Cash-on-Delivery (**COD**) merchants, dropshippers, and WhatsApp/social-commerce sellers.

### 1.2 Vision & Positioning
**Positioning:** *NORTHSTAR — Intelligent Commerce. Predictive Decisions. Automated Operations.*  
NORTHSTAR replaces fragmented spreadsheets, opaque black-box risk scores, and unverified COD shipments with a unified, explainable, human-governed intelligence pipeline.

### 1.3 Problem Statement & Target Users
- **Target Users:** Indian D2C merchants, COD-heavy e-commerce operators, social-commerce sellers (WhatsApp/Instagram), and operations teams managing multi-channel orders.
- **Core Problems Addressed:**
  1. High COD order cancellations and doorstep refusals causing two-way shipping losses (RTO).
  2. Fragmented order intake across Shopify, WooCommerce, CSV exports, and unstructured Hindi/Hinglish/English WhatsApp chat screenshots.
  3. Incomplete Indian shipping addresses (missing flat numbers, landmarks, or valid 6-digit Postal Index Number / **PIN** codes).
  4. Lack of cross-order customer intelligence distinguishing pre-dispatch buyer cancellations from actual courier delivery refusals.
  5. Unsafe automation where unvalidated AI outputs or unverified phone calls mutate canonical order states.

### 1.4 Core Architectural Principle: Strict AI Authority Boundary
NORTHSTAR enforces a strict separation between **extraction/conversation AI** and **deterministic business authority**:
- AI models (`Qwen/Qwen3-VL-2B-Instruct`, `PP-OCRv5`, and Voice AI) extract structured signals, intents, and evidence.
- Deterministic backend engines (`DraftCanonicalValidationService`, `RtoRiskScoringService`, `InterventionEngineService`, `CallingOutcomeAuthorization`, and `CallingBusinessActionService`) compute risk scores, enforce policies, and require merchant/operator review before mutating canonical order or customer state.

---

## Chapter 2: Complete Product Functionality

| Module | Business Capability | Implementation Status |
|---|---|---|
| **Order Management** | Canonical order lifecycle (`CREATED`, `CONFIRMED`, `CANCELLED`, `DELIVERED`, `RTO`), COD vs. Prepaid tracking, status history, optimistic locking (`version`) | **VERIFIED** |
| **Unified Order Intake** | Multi-source ingestion (Manual, CSV, WhatsApp Screenshots, Shopify, WooCommerce) into `OrderDraft` with 7 deterministic validators | **VERIFIED** (Live store sync **BLOCKED**) |
| **Customer Intelligence Graph** | Customer 360 profiles, Lifetime Value (**LTV**), repeat purchase rate, 7 behavioral segments, SKU co-purchase analytics | **VERIFIED** |
| **RTO Engine V2** | Deterministic 4-pillar risk scoring (`0–100`: `LOW 0–24`, `MEDIUM 25–54`, `HIGH 55–100`), explainable reason codes, PIN intelligence | **VERIFIED** |
| **NBIE (Northstar Business Intelligence Engine)** | Advisory intervention recommendations (`COD_CONFIRMATION`, `ADDRESS_CLARIFICATION`, `OPTIONAL_PARTIAL_ADVANCE`, `HUMAN_REVIEW`, `NO_INTERVENTION`) | **VERIFIED** |
| **AI Calling Agent** | Automated COD verification, durable outbox dispatch, Sarvam/OpenAI/LiveKit voice runtime, Business Action Queue, post-call feedback | **VERIFIED (`SANDBOX`/`DRY_RUN`)** · Live PSTN **BLOCKED** |
| **OCR Intelligence** | `PP-OCRv5` text detection/recognition on WhatsApp screenshots with OpenCV preprocessing and bounding-box provenance | **VERIFIED** |
| **AI Intelligence Service** | `Qwen/Qwen3-VL-2B-Instruct` (`nf4_4bit`) conversation understanding, 23 intent categories, contradiction & modification tracking | **VERIFIED** |
| **WhatsApp Intelligence** | Automated screenshot OCR + Qwen extraction + sandbox rescue templates (`en`/`hi`/`hinglish`) | **VERIFIED (Screenshot)** · Live Cloud API **NOT IMPLEMENTED** |
| **Financial Intelligence** | Financial & COD revenue ledger UI (`FinancialIntelligencePage.jsx`) | **MOCK-BACKED** (`useOrdexaStore`) |
| **NDR Recovery** | Non-Delivery Report (**NDR**) recovery UI (`NdrRecoveryPage.jsx`) | **MOCK-BACKED** (`useOrdexaStore`) |
| **Analytics & Dashboard** | `AnalyticsPage.jsx` (mock-backed); `DashboardPage.jsx` (live KPIs + hardcoded `capsuleSeries` chart) | **MOCK-BACKED / PARTIALLY VERIFIED** |

---

## Chapter 3: Complete AI Calling Agent

The **NORTHSTAR AI Calling Agent** (`com.ordexa.calling.*` + `voice-service/`) automates COD order verification and post-call intelligence while preventing duplicate dials, false confirmations, and unauthorized order mutations.

### 3.1 Calling Enrollment (`CallingEnrollmentService`)
- Enrolls eligible `CREATED` COD orders inside the same database transaction as `OrderService` and `CanonicalOrderIngestionService`.
- Enforces single-session-per-order uniqueness, reconciles lifecycle changes (e.g., cancels pending dispatch if order transitions to `CONFIRMED`/`CANCELLED`), and revokes pending sessions before order deletion.
- Provides `POST /api/v1/calling/sync-eligible-orders` for idempotent manual backfill (`newlyEnrolledCount` prevents duplicates).

### 3.2 Durable Dispatch Architecture (`DispatchOutbox`, `DispatchCoordinator`, `DispatchWorker`)
- Uses `call_dispatches` (`V13`) as a transactional outbox table with lease tokens (`lease_token`), `due_at` scheduling, and explicit states: `READY`, `CLAIMED`, `IN_FLIGHT`, `UNKNOWN`, `CHECKING`, `ACCEPTED`, `REJECTED`, `CANCELLED`, `REVIEW`.
- Prevents duplicate calls across concurrent schedulers and recovers cleanly after service restarts.

### 3.3 Voice Infrastructure (`voice-service`, Port `3104`)
- Node.js `24` Express HTTP gateway (`src/server.js`) + `@livekit/agents` (`1.2.6`) worker (`src/livekit-worker.js`) + SQLite WAL single-host ledger (`src/lib/dispatch-ledger.js`).
- **Providers:**
  - **Sarvam AI (`SARVAM_ONLY` profile):** Sarvam Saaras v4 Speech-to-Text (**STT**) + Bulbul v4 Text-to-Speech (**TTS**) + Silero Voice Activity Detection (**VAD**).
  - **OpenAI Hybrid (`openai-interpreter.js`, `hybrid-routing-policy.js`):** Optional Tier-2 LLM fallback (`gpt-4o-mini`) guarded by PII redaction, strict JSON schema validation, circuit breakers, and per-call cost caps (`usage-cost.js`).
  - **LiveKit (`livekit-server-sdk`, `@livekit/rtc-node`):** WebRTC room runtime and SIP trunk bridging (for Vobiz Indian PSTN).

### 3.4 AI Conversation Intelligence
- Supports **English, Hindi, and Hinglish** (including Devanagari) dialogues, product/amount Q&A, barge-in interruption handling, and spoken order-reference normalization (`SpokenReferenceNormalizer`, `spoken-reference.js`).
- **Safety Guarantees:** Conditional statements, ambiguous speech, noisy transcripts, and unverified caller identities are blocked from becoming `CONFIRMED` or `CANCELLATION_REQUESTED` (`CallingIntentPolicy`: `181` unit tests; `voice-service` Benchmark V2: `1,080` scenarios).

### 3.5 Outcome Authorization & Business Action Queue
- `CallingOutcomeAuthorization` validates `OutcomeProposal` evidence before accepting terminal outcomes.
- `CallingBusinessActionService` (`V14`) stages sensitive outcomes into the **Business Action Queue** (`call_business_actions`), requiring operator action for:
  - Callback scheduling (`schedule-callback`) within merchant quiet hours.
  - Cancellation approval (`approve-cancellation`) with optimistic `Order.version` checks.
  - Shipping address update approval (`approve-address`) with PIN validation.
  - Customer Do-Not-Call (**DNC**) opt-out (`approve-opt-out`) supporting `VOICE_ONLY` vs. `ALL_CHANNELS` (`V15`).
  - Human escalation assignment/resolution (`assign`, `resolve-escalation`) and proposal rejection (`reject`).

### 3.6 Post-Call Intelligence (`PostCallIntelligenceService`)
- Persists verified call outcomes to `CustomerBehaviouralEvent` and invokes `RtoRiskAssessmentService` (`RTO_ENGINE_V2`) and `InterventionRecommendationService` (NBIE) so risk scores and rescue recommendations immediately reflect verified call evidence.

### 3.7 Calling Security & Dashboards
- **Security:** `CallingProdSecurityGuard` (`@Profile("prod")`), `CallingWebhookRateLimitFilter` (`600 req/min`), HMAC-SHA256 raw-body verification (`CallingWebhookController`), strict Jackson deserialization, and `CallingDndPolicy` (merchant timezone quiet hours).
- **Merchant Dashboard:** `CallingIntelligencePage.jsx` (`/app/calling`) renders real backend sessions, Business Action Queue KPIs, and merchant calling configuration.
- **Developer-Only Voice Lab:** `VoiceLabPage.jsx` (`/dev/voice-lab`) and `PstnPilotController` are strictly `@Profile("!prod")`, `ADMIN`-gated, and disabled in production.

### 3.8 Operational Modes & Blockers
- **`SANDBOX` / `DRY_RUN` (VERIFIED):** Full enrollment, outbox, signed gateway dispatch, and offline/WebRTC tests pass with zero external calls.
- **`LIVE` PSTN (BLOCKED):** Requires `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_SIP_TRUNK_ID_VOBIZ`, `CALLING_SIP_CALLER_ID`, `SARVAM_API_KEY`, Vobiz DLT/KYC approval, INR balance, and LiveKit Egress recording storage.

---

## Chapter 4: Complete System Architecture

```mermaid
flowchart TD
    M["Merchant / Operator"] --> FE["React 18 + Vite (:5173)"]
    FE -->|"REST + JWT + HttpOnly Refresh"| API["Spring Boot 3.4.3 (:8080)"]

    subgraph Core["Modular Monolith Engines"]
        AUTH["Auth & TenantContext"]
        INTAKE["Unified Order Intake & Validation"]
        ORDER["Order Management"]
        CIG["Customer Intelligence Graph"]
        RTO["RTO_ENGINE_V2"]
        NBIE["NBIE Advisory Engine"]
        CALL["Calling Enrollment, Outbox & Business Actions"]
    end

    API --> AUTH & INTAKE & ORDER & CIG & RTO & NBIE & CALL
    INTAKE -->|"Multipart HTTP (:8091)"| OCR["ocr-service (PP-OCRv5)"]
    INTAKE -->|"JSON HTTP (:8092)"| AI["ai-service (Qwen3-VL-2B NF4)"]
    CALL -->|"HMAC-SHA256 (:3104)"| VOICE["voice-service (LiveKit + Sarvam)"]
    VOICE -->|"Signed Webhooks"| API
    Core --> DB[("PostgreSQL / Supabase (V1–V16)")]
    VOICE --> LEDGER[("SQLite WAL Ledger")]
```

---

## Chapter 5: Technology Stack

| Layer | Technology & Version | Role |
|---|---|---|
| **Backend** | Java `17` / `21` LTS, Spring Boot `3.4.3`, Maven `3.9.x`, `jjwt` `0.12.6`, Springdoc OpenAPI `2.8.5` | Modular monolith REST API, security, orchestration, business engines |
| **Database** | PostgreSQL `16` / `17` (Supabase Cloud or local), Flyway (`V1`–`V16`), Hibernate (`ddl-auto=validate`), H2 (test) | Relational persistence, schema versioning, transactional outbox |
| **Frontend** | React `18.3.1`, Vite `6.0.5`, React Router `6.28.0`, Zustand `5.0.2`, Tailwind CSS `3.4.17`, Recharts `2.15.0`, `livekit-client` `2.15.1` | Multi-tenant merchant console and dev Voice Lab |
| **OCR Service** | Python `3.12`, FastAPI `>=0.115.0`, PaddleOCR `>=3.8.0` (`PP-OCRv5`), OpenCV headless `>=4.10.0` | Image preprocessing, bounding boxes, EN/HI text extraction |
| **AI Service** | Python `3.12`, FastAPI `>=0.115.0`, Transformers `>=4.57.0`, BitsAndBytes `>=0.44.0`, `Qwen/Qwen3-VL-2B-Instruct` | 4-bit NF4 multimodal conversation understanding & intent JSON |
| **Voice Service** | Node.js `24`, Express, `@livekit/agents` `1.2.6`, `@livekit/agents-plugin-sarvam` `1.2.6`, `@livekit/agents-plugin-openai` `1.2.6`, `@livekit/agents-plugin-silero` `1.2.6`, `zod` `3.25.76` | Stateless voice gateway, dialogue state machine, SQLite WAL ledger |

---

## Chapter 6: Database Architecture

- **Scale:** `52` JPA entities and `46` Spring Data JPA repositories validated against Flyway migrations **`V1`–`V16`**.
- **Migration Timeline:**
  - `V1`–`V3`: Core multi-tenant auth, merchants, memberships, users, orders, customers, addresses.
  - `V4`: Customer Intelligence Graph (`customer_behavioural_events`, segments).
  - `V5`: Core AI Calling (`calling_configurations`, `call_sessions`, `call_attempts`, `call_events`, `customer_calling_preferences`).
  - `V6`: NBIE recommendations and intervention history.
  - `V7`: Unified Order Intake (`order_drafts`, `store_connections`, CSV profiles).
  - `V8`: OCR documents (`ocr_documents`).
  - `V9`: Qwen AI analysis (`ai_conversation_analyses`).
  - `V10`: Phase 2 Canonical Data Validation (`canonical_validation_records`, `draft_field_correction_history`).
  - `V11`: Phase 4 & 5 RTO Engine V2 & NBIE Rescue (`rto_risk_assessments`, `pin_code_performance`, `courier_events`, `whatsapp_rescue_messages`, `rescue_effectiveness_records`).
  - `V12`–`V16`: AI Calling Agent hardening (`live_order_version`, `call_dispatches` outbox, `call_business_actions`, `opt_out_scope` & `merchant_timezone`, `auto_confirm_order_on_yes` default `FALSE`).
- **Verification Caveat:** `V1`–`V16` are **VERIFIED** under H2 PostgreSQL compatibility mode (`ddl-auto=validate`). Native PostgreSQL execution is **BLOCKED** locally because the `.env` Supabase project is unreachable (`ENOTFOUND`), local PostgreSQL test credentials are unset, and Docker is unavailable.

---

## Chapter 7: AI and Machine Learning Architecture

1. **OCR Pipeline (`ocr-service`, Port `8091`):** Validates MIME magic bytes and dimensions (`100x80`–`4096px`, `<=8 MB`), runs OpenCV preprocessing (bilateral denoise, CLAHE, unsharp mask, Laplacian blur score), and executes `PP-OCRv5` detection + English/Devanagari recognition.
2. **Conversation AI (`ai-service`, Port `8092`):** `ConversationReconstructionService` orders OCR regions chronologically; `PersistentQwenAiEngine` runs `Qwen/Qwen3-VL-2B-Instruct` (`nf4_4bit` on CUDA, `fp16`/`cpu_fp32` fallback) to emit 23 intent categories across 8 lifecycle states; `AiOutputValidationService` blocks seller claims from masquerading as buyer confirmation.
3. **Voice AI (`voice-service`, Port `3104`):** Combines deterministic fast-path intent recognition (`intent-recognizer.js`), Sarvam v4 STT/TTS, Silero VAD, and optional OpenAI `gpt-4o-mini` fallback with zero-false-confirmation safety gates.

---

## Chapter 8: API and Backend Architecture

- **Controllers (`16`+ REST controllers under `/api/v1`):** Auth (`/auth`), Orders (`/orders`), Unified Intake (`/intake`), OCR (`/ocr`), AI Intelligence (`/ai`), Customer Intelligence (`/intelligence`, `/customers`), RTO Risk (`/risk`), NBIE (`/interventions`, `/nbie`), Calling (`/calling`, `/calling/webhooks`), Store Integrations (`/integrations`), Workspaces (`/workspaces`), Health (`/health`), and Dev-Only (`/dev/voice-lab`, `/dev/pstn-pilot`).
- **Pattern:** Thin `@RestController` → `@Transactional` `@Service` → tenant-scoped `JpaRepository` → `ApiResponse<T>` envelope with `GlobalExceptionHandler`.

---

## Chapter 9: Frontend Architecture

- **Framework:** React `18.3.1` + Vite `6.0.5` with `React.lazy` route splitting and Rollup vendor chunks (`vendor-react`, `vendor-charts`, `vendor-livekit`, `vendor-motion`, `vendor-icons`).
- **State:** `useAuthStore.js` (JWT + active workspace) and `useOrdexaStore.js` (legacy mock store used by `AnalyticsPage`, `FinancialIntelligencePage`, `NdrRecoveryPage`, and partial widgets in `DashboardPage` and `SettingsPage`).
- **Live-Connected Pages:** `LoginPage`, `RegisterPage`, `WorkspaceSelectPage`, `OrderIntakePage`, `OrdersPage`, `CustomerGraphPage`, `RescueCentrePage`, `InterventionsPage`, `CallingIntelligencePage`, `VoiceLabPage` (`/dev/voice-lab`, `ADMIN`), `IntegrationsPage` (live API; external stores blocked without creds).

---

## Chapter 10: End-to-End Business Workflows

### 10.1 Primary Happy Path (New COD Order → Verification → Post-Call Feedback)
1. **Intake:** Merchant creates or ingests a `CREATED` `COD` order (`OrderService` or `CanonicalOrderIngestionService`).
2. **Customer Intelligence:** Customer is matched/created within the merchant workspace; `CustomerIntelligenceService` updates profile & behavioural metrics.
3. **RTO Risk Assessment:** `RtoRiskScoringService` (`RTO_ENGINE_V2`) computes a deterministic `0–100` score and `LOW`/`MEDIUM`/`HIGH` band.
4. **Calling Enrollment & Outbox:** `CallingEnrollmentService` atomically writes `call_sessions`, `call_attempts`, and `call_dispatches` (`READY`).
5. **Dispatch:** `DispatchWorker` claims lease and dispatches signed payload to `voice-service` (`:3104`).
6. **Conversation & Intent:** Voice worker conducts EN/HI/Hinglish dialogue and emits `OutcomeProposal`.
7. **Authorization & Action:** `CallingWebhookController` verifies HMAC-SHA256; `CallingOutcomeAuthorization` & `CallingBusinessActionService` either record confirmation or stage an operator action.
8. **Post-Call Intelligence:** `PostCallIntelligenceService` records `CustomerBehaviouralEvent` and refreshes `RTO_ENGINE_V2` and NBIE.

### 10.2 Alternative Flows
- **Cancellation Intent:** Never auto-cancels on unverified speech; stages a `CANCELLATION_REVIEW` item in the Business Action Queue requiring operator approval (`approve-cancellation`) with optimistic `Order.version` verification.
- **Unanswered / Busy Calls:** Schedules bounded retries (`RETRY_SCHEDULED`) respecting merchant quiet hours (`CallingDndPolicy`) and max attempt limits without duplicate dials.
- **Ambiguous / Noisy Responses:** Triggers clarification turns or escalates to human review (`REQUIRES_HUMAN_REVIEW`), never assuming COD consent.

---

## Chapter 11: Security Architecture

- **Authentication:** Stateless Bearer JWT (`JJWT 0.12.6`), BCrypt-10 password hashing, rotated SHA-256 `HttpOnly` refresh cookies.
- **Authorization:** `@PreAuthorize("@tenantAuth.hasMinimumRole(...)")` (`VIEWER`, `OPERATOR`, `ADMIN`, `OWNER`) + `TenantContextHolder` merchant isolation.
- **Webhook Security:** `CallingWebhookRateLimitFilter` (`600 req/min`), HMAC-SHA256 raw-body verification (`X-Northstar-Timestamp`, `X-Northstar-Signature`, optional `X-Northstar-Evidence-Signature`), strict Jackson deserialization (`STRICT_DUPLICATE_DETECTION`, `FAIL_ON_UNKNOWN_PROPERTIES`).
- **Production Guards:** `CallingProdSecurityGuard` (`@Profile("prod")`) fails closed on placeholder/short secrets or enabled dev flags (`voice-lab`, `pstn-pilot`, `simulator`).
- **Known Gaps:** Per-JVM `ConcurrentHashMap` rate limiters (Redis needed for multi-instance scale) and absence of PostgreSQL Row-Level Security (RLS) policies.

---

## Chapter 12: Testing and Verification

Verified on `main` (`31e5790`, **31 December 2026**):
- **Spring Boot (`cd server && mvn clean test`):** `392` passed, `0` failed, `0` errors, `1` skipped (`PostgresTestcontainersIntegrationTest`, no Docker). `8` native PostgreSQL suites skipped in `@BeforeAll` via `assumeTrue` without `NORTHSTAR_TEST_PG_URL`.
- **Voice Service (offline Node.js suite with `--experimental-test-coverage`):** `100` passed, `0` failed, `0` skipped, `94.28%` line coverage (`87.42%` branch). `3` live-network/WebRTC suites excluded offline.
- **OCR Service (`cd ocr-service && pytest -q`):** `8` passed, `0` failed (`61.01s`).
- **AI Service (`cd ai-service && pytest -q`):** `5` passed, `0` failed (`278.74s`).
- **Frontend (`npm ci && npm run build`):** `2,403` modules transformed (`38.14s`, exit `0`).
- **Live E2E Stack (`:8080` + `:3104`):** `10/10` HTTP workflow & security checks passed (`e2e_verify.py`).

---

## Chapter 13: Implementation Status Matrix

| Capability | Status | Notes |
|---|---|---|
| Auth, RBAC & Multi-Tenant Isolation | **VERIFIED** | JWT, BCrypt-10, `401`/`404` isolation verified live |
| Order Management & Unified Intake | **VERIFIED** | Manual, CSV, WhatsApp draft pipeline verified |
| Customer Intelligence Graph | **VERIFIED** | Profiles, segments, co-purchase graph verified |
| RTO Engine V2 (`RTO_ENGINE_V2`) | **VERIFIED** | 4-pillar scoring, thresholds, PIN intelligence verified |
| NBIE Advisory Engine | **VERIFIED** | Rules, consent/DND, rescue attribution verified |
| AI Calling Agent (`SANDBOX`/`DRY_RUN`) | **VERIFIED** | Enrollment, outbox, dialogue, Business Action Queue, security |
| OCR (`PP-OCRv5`) & AI (`Qwen3-VL-2B`) | **VERIFIED** | Independent FastAPI services pass `8/8` & `5/5` |
| Native PostgreSQL `V1`–`V16` Execution | **PARTIALLY VERIFIED** | Verified on H2 PG mode; live PG/Docker blocked locally |
| Shopify & WooCommerce Connectors | **PARTIALLY VERIFIED** | Adapters/unit tests pass; live store sync **BLOCKED** |
| Frontend Interactive Browser UI | **PARTIALLY VERIFIED** | Build + APIs verified; Chrome DevTools **BLOCKED** (`ENOENT`) |
| `AnalyticsPage`, `FinancialIntelligencePage`, `NdrRecoveryPage` | **MOCK-BACKED** | Local `useOrdexaStore` mock arrays |
| Live PSTN / SIP Calling | **BLOCKED** | Missing LiveKit Cloud, Vobiz DLT/KYC, `SARVAM_API_KEY`, Egress storage |
| Meta WhatsApp Cloud API | **NOT IMPLEMENTED** | `WhatsAppRescueService` is sandbox-only |

---

## Chapter 14: Production Readiness

NORTHSTAR is **ready for controlled staging/sandbox deployment** (`SANDBOX` or `VOICE_SERVICE` with `DRY_RUN=true`) once a reachable PostgreSQL 16/17 database and strong production secrets (`JWT_SECRET`, `INTEGRATION_ENCRYPTION_SECRET`, `CALLING_WEBHOOK_SECRET`, `CALLING_EVIDENCE_SECRET`) are provisioned. Live PSTN calling must remain disabled until external carrier/provider prerequisites are satisfied and pilot-verified.

---

## Chapter 15: Project Evolution

1. **ORDEXA Foundation (`V1`–`V11`):** Built multi-tenant auth, Unified Order Intake, `PP-OCRv5` OCR microservice, `Qwen3-VL-2B-Instruct` AI microservice, Phase 2 Canonical Data Validation, Customer Intelligence Graph, Phase 4 Four-Pillar RTO Engine, and Phase 5 NBIE Rescue Engine.
2. **Rebrand & AI Calling Agent Integration (`V12`–`V16`, Commit `cedbc32` + `31e5790`):** Integrated `47` commits from `feat/northstar-ai-calling-agent` adding durable outbox dispatch, Sarvam/OpenAI/LiveKit voice runtime, Business Action Queue, post-call intelligence feedback, `CallingProdSecurityGuard`, and `VoiceLabPage`.

---

## Chapter 16: Future Development Roadmap

1. **Frontend-Backend Wiring:** Replace `useOrdexaStore` mocks in `AnalyticsPage.jsx`, `FinancialIntelligencePage.jsx`, `NdrRecoveryPage.jsx`, `DashboardPage.jsx` (`capsuleSeries`), and `SettingsPage.jsx` with real backend endpoints.
2. **Live Calling Activation:** Provision LiveKit Cloud, Vobiz DLT/KYC & SIP trunk, `SARVAM_API_KEY`, and LiveKit Egress recording storage; run supervised pilot.
3. **External Channel Activation:** Implement Meta WhatsApp Cloud API client and verify live Shopify/WooCommerce store sync.
4. **Database & Infra Hardening:** Run native PostgreSQL 16/17 CI suite, enable PostgreSQL RLS policies, migrate rate limiters to Redis, and add frontend E2E tests.

---

## Chapter 17: Glossary

| Term | Definition |
|---|---|
| **RTO (Return-to-Origin)** | A shipped order (typically COD) that fails delivery or is refused by the buyer and returns to the merchant at two-way shipping cost. |
| **COD (Cash-on-Delivery)** | Payment collected in cash/UPI at doorstep delivery rather than prepaid at checkout. |
| **NBIE (Northstar Business Intelligence Engine)** | Deterministic advisory engine recommending proportionate pre-dispatch interventions without auto-cancelling orders. |
| **RTO_ENGINE_V2** | Four-pillar deterministic risk scoring engine (`BEHAVIOURAL`, `ORDER`, `CALLING_OUTCOME`, `HISTORICAL_PIN`). |
| **PIN (Postal Index Number)** | 6-digit Indian postal code used for address validation and `PinCodePerformance` risk intelligence. |
| **DLT / KYC** | Distributed Ledger Technology / Know Your Customer telecom compliance required in India for commercial voice/SMS caller IDs. |
| **VAD / STT / TTS** | Voice Activity Detection (Silero) / Speech-to-Text (Sarvam Saaras v4) / Text-to-Speech (Sarvam Bulbul v4). |
| **Business Action Queue** | Operator-reviewed queue (`call_business_actions`) for approving cancellations, address updates, callbacks, opt-outs, and escalations. |

---

## Chapter 18: Important Technical Facts

- **Documentation Date:** 31 December 2026
- **Verified Commit:** `31e57901c5e4ae906cc4bc68cc80b64b6b84fa9e` (`main`)
- **Service Ports:** Frontend `:5173`, Spring Boot `:8080`, `ocr-service` `:8091`, `ai-service` `:8092`, `voice-service` `:3104`
- **Database Scale:** `52` JPA entities, `46` repositories, Flyway `V1`–`V16`
- **AI/ML Models:** `Qwen/Qwen3-VL-2B-Instruct` (`nf4_4bit` CUDA), `PP-OCRv5` (detection + EN/Devanagari recognition), Sarvam v4 + Silero VAD + optional OpenAI `gpt-4o-mini`
- **Latest Verified Test Counts:** Backend `392` passed / `1` skipped; Voice Service `100` passed (`94.28%` line coverage); OCR `8` passed; AI `5` passed; Vite build `2,403` modules.
