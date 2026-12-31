<div align="center">

# NORTHSTAR

### **Intelligent Commerce. Predictive Decisions. Automated Operations.**

*AI-Powered Order Intelligence, Explainable RTO Risk Prevention, and Automated Voice Verification for Modern E-Commerce*

[![Java 17 | 21](https://img.shields.io/badge/Java-17%20%7C%2021-ED8B00?style=for-the-badge&logo=openjdk&logoColor=white)](server/pom.xml)
[![Spring Boot 3.4.3](https://img.shields.io/badge/Spring_Boot-3.4.3-6DB33F?style=for-the-badge&logo=springboot&logoColor=white)](server/pom.xml)
[![React 18.3](https://img.shields.io/badge/React-18.3-61DAFB?style=for-the-badge&logo=react&logoColor=black)](package.json)
[![PostgreSQL / Supabase](https://img.shields.io/badge/PostgreSQL-Supabase-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)](server/src/main/resources/db/migration)
[![Flyway V1-V16](https://img.shields.io/badge/Flyway-V1--V16-CC0200?style=for-the-badge&logo=flyway&logoColor=white)](server/src/main/resources/db/migration)
[![Qwen3-VL-2B](https://img.shields.io/badge/AI-Qwen3--VL--2B--Instruct-5C6BC0?style=for-the-badge)](ai-service/requirements.txt)
[![PP-OCRv5](https://img.shields.io/badge/OCR-PP--OCRv5-009688?style=for-the-badge)](ocr-service/requirements.txt)
[![Voice Gateway](https://img.shields.io/badge/Voice-LiveKit_%2B_Sarvam_v4-7C3AED?style=for-the-badge)](voice-service/package.json)

**Documentation Date:** 31 December 2026 · **Verified Commit:** [`31e5790`](https://github.com/meliorism01/Northstar/commit/31e57901c5e4ae906cc4bc68cc80b64b6b84fa9e) · **Branch:** `main`

[Platform Overview](#-platform-overview) •
[AI Calling Agent](#-ai-calling-agent) •
[Architecture](#-system-architecture) •
[Database](#-database-architecture) •
[Testing](#-testing--verification) •
[Readiness](#-production-readiness--known-limitations) •
[Setup](#-local-setup--deployment)

</div>

---

**NORTHSTAR** (formerly **ORDEXA**) is a multi-tenant commerce intelligence, order management, and Return-to-Origin (RTO) prevention platform built for Indian D2C brands, Cash-on-Delivery (COD) merchants, dropshippers, and social-commerce sellers. It unifies fragmented order channels into a single deterministic pipeline combining **Vision OCR (`PP-OCRv5`)**, **Multimodal Conversation AI (`Qwen/Qwen3-VL-2B-Instruct`)**, a **Customer Intelligence Graph**, an explainable **Four-Pillar RTO Risk Engine (`RTO_ENGINE_V2`)**, a policy-governed **Next-Best-Intervention Engine (NBIE)**, and an **AI Calling Agent** (`SANDBOX` / `DRY_RUN` verified).

> [!IMPORTANT]
> **Operational & Verification Transparency:** Core backend services (`392` passing Maven tests), `voice-service` offline workflows (`100` passing tests, `94.28%` line coverage), `ocr-service` (`8/8`), `ai-service` (`5/5`), and the React 18 production build (`2,403` modules) are verified. Outbound telephony and WhatsApp Business messaging default to **`SANDBOX` / `DRY_RUN`** mode; live PSTN calling, live Shopify/WooCommerce store sync, Meta WhatsApp Cloud API, and native PostgreSQL 16/17 execution on this host remain **blocked on external credentials, carrier DLT/KYC, or infrastructure**.

---

## 🎯 Problem Statement

Indian D2C and social-commerce merchants face severe margin erosion from avoidable COD Return-to-Origin (RTO) losses and fragmented operations:

| Operational Challenge | Industry Impact | NORTHSTAR Approach |
|---|---|---|
| **Fragmented Order Channels** | Orders arrive across Shopify, WooCommerce, CSV sheets, and unstructured Hindi/Hinglish WhatsApp screenshots. | Single `OrderSourceAdapter` intake pipeline normalizing all channels into one canonical `OrderDraft` -> `Order` schema. |
| **Incomplete Indian Addresses** | Missing flat numbers, landmarks, or valid 6-digit PIN codes cause last-mile delivery failures. | Deterministic `AddressValidator` + `PinCodePerformance` intelligence + targeted clarification workflows. |
| **High COD Cancellations & Impulse Orders** | Unverified COD shipments lead to buyer refusal at the doorstep and two-way shipping losses. | `RTO_ENGINE_V2` risk scoring + automated **AI Calling Agent** COD confirmation with strict evidence authorization. |
| **Lack of Customer Intelligence** | Merchants lack cross-order behavioural visibility (true courier RTO vs. pre-dispatch cancellation). | Merchant-scoped **Customer Intelligence Graph** separating courier refusal from pre-dispatch cancellation. |
| **Black-Box AI Risk & Unsafe Automation** | Arbitrary AI percentages or unguarded auto-cancellations destroy legitimate revenue. | **Strict AI Authority Boundary:** AI extracts signals; deterministic engines score risk and require operator approval before mutating canonical state. |

---

## 🧩 Platform Overview

| Module | Purpose | Current Status |
|---|---|---|
| **Order Management System** | Canonical order lifecycle (`CREATED` → `CONFIRMED` / `CANCELLED` → `DELIVERED` / `RTO`), COD & prepaid separation, optimistic locking | **Verified** |
| **Unified Order Intake** | Manual, CSV, WhatsApp Screenshot, Shopify, and WooCommerce ingestion into `OrderDraft` with 7 deterministic validators | **Verified** (Live store sync **Blocked** without creds) |
| **Customer Intelligence Graph** | Customer 360 profiles, lifetime value, repeat rate, 7 behavioral segments, SKU co-purchase analytics | **Verified** |
| **RTO Engine V2 (`RTO_ENGINE_V2`)** | Deterministic 4-pillar scoring (`0–100`: `LOW 0–24`, `MEDIUM 25–54`, `HIGH 55–100`), reason codes, PIN calibration | **Verified** |
| **NBIE (Business Intelligence Engine)** | Strictly advisory rescue recommendations (`COD_CONFIRMATION`, `ADDRESS_CLARIFICATION`, `OPTIONAL_PARTIAL_ADVANCE`, `HUMAN_REVIEW`) | **Verified** |
| **AI Calling Agent** | Automated COD verification, durable outbox dispatch, Sarvam/OpenAI/LiveKit runtime, Business Action Queue, post-call feedback | **Verified (`SANDBOX`/`DRY_RUN`)** · Live PSTN **Blocked** |
| **OCR Intelligence (`ocr-service`)** | Independent FastAPI service (`:8091`) running `PP-OCRv5` with OpenCV preprocessing, bounding boxes & blur scoring | **Verified** |
| **AI Intelligence (`ai-service`)** | Independent FastAPI service (`:8092`) running `Qwen/Qwen3-VL-2B-Instruct` (`nf4_4bit` CUDA + CPU fallback) | **Verified** |
| **WhatsApp Intelligence** | Automated screenshot OCR + Qwen extraction + sandbox rescue templates (`en`/`hi`/`hinglish`) | **Verified (Screenshot)** · Live Cloud API **Not Implemented** |
| **Analytics, Financial & NDR Pages** | Merchant dashboards (`AnalyticsPage`, `FinancialIntelligencePage`, `NdrRecoveryPage`) | **Mock-Backed** (`useOrdexaStore`) |

<details>
<summary><strong>Deep Dive: Core Commerce & Intelligence Modules</strong></summary>

- **Order Management & Unified Intake (`com.ordexa.order`, `com.ordexa.intake`):** All channels pass through `OrderSourceAdapter`, `CanonicalValidationEngine` (7 validators: Customer, Address, Product, Order, Payment, DuplicateDetection, CrossFieldConsistency), and mandatory merchant review (`OrderDraft` → `Order`). `PaymentStatus` (`PENDING`/`PAID`) and `FulfillmentStatus` remain decoupled so COD preference is never misclassified as paid.
- **Customer Intelligence Graph (`com.ordexa.customer.intelligence`):** Computes merchant-scoped Customer 360 profiles, behavioural events (`CustomerBehaviouralEvent`), RFM/segmentation, and product co-purchase graphs rendered in `CustomerGraphPage.jsx`.
- **RTO Engine V2 (`com.ordexa.risk`):** Combines 4 deterministic pillars—**Behavioural**, **Order Characteristics**, **Calling Outcome**, and **Historical/PIN**—with merchant-configurable thresholds (`MerchantRiskConfiguration`) and sample-thresholded `PinCodePerformance`.
- **NBIE (`com.ordexa.intervention`):** Evaluates `InterventionInputAssembler` context against `InterventionRuleEvaluator` and `InterventionFeasibilityService` (consent, TRAI DND quiet hours, contact caps). Never auto-cancels or auto-approves orders.
- **Financial Intelligence, NDR Recovery & Analytics (`src/pages/FinancialIntelligencePage.jsx`, `NdrRecoveryPage.jsx`, `AnalyticsPage.jsx`):** Currently render local Zustand `useOrdexaStore` mock arrays; `DashboardPage.jsx` mixes live order/customer KPIs with hardcoded `capsuleSeries` chart values, and `SettingsPage.jsx` mixes live `workspaceApi` with local store preferences.

</details>

---

## 📞 AI Calling Agent

The **NORTHSTAR AI Calling Agent** (`com.ordexa.calling` + `voice-service/`) is an automated COD verification and rescue system engineered to confirm buyer intent, detect cancellation/address-change requests, and feed verified outcomes back into `RTO_ENGINE_V2` and NBIE.

### 1. Calling Enrollment (`CallingEnrollmentService`)
- Automatically enrolls eligible `CREATED` COD orders inside the order creation/ingestion transaction (`OrderService`, `CanonicalOrderIngestionService`), preventing orphan orders or duplicate sessions.
- Supports manual idempotent sync (`POST /api/v1/calling/sync-eligible-orders`), lifecycle reconciliation on order status/payment updates, and revocation on deletion.

### 2. Durable Dispatch Architecture (`DispatchOutbox`, `DispatchCoordinator`, `DispatchWorker`)
- Persists dispatch intent in `call_dispatches` (`V13`) with lease tokens (`READY` → `CLAIMED` → `IN_FLIGHT` → `ACCEPTED` / `UNKNOWN` / `CHECKING` / `REVIEW`).
- Guarantees single-dial idempotency across concurrent schedulers and safe recovery after process restarts.

### 3. Voice Infrastructure (`voice-service`, Port `3104`)
- Node.js 24 Express gateway + `@livekit/agents` (`1.2.6`) worker backed by a single-host SQLite WAL dispatch/budget ledger (`dispatch-ledger.js`).
- **Hybrid Provider Architecture:** Supports `SARVAM_ONLY` (Sarvam Saaras v4 STT + Bulbul v4 TTS + Silero VAD) and optional OpenAI (`gpt-4o-mini` / `openai-interpreter.js`) hybrid conversational routing with strict cost caps (`usage-cost.js`).

### 4. AI Conversation Intelligence & Safety Guards
- Handles **English, Hindi, and Hinglish** (including Devanagari) verification dialogues, Q&A, barge-in recovery, and spoken order-reference normalization (`SpokenReferenceNormalizer`, `spoken-reference.js`).
- **Zero False Confirmation Guard:** Ambiguous, conditional, noisy, or unverified turns never trigger `CONFIRMED` or auto-cancellation (`CallingIntentPolicy`, verified across 181 Java policy tests and 1,080-scenario Benchmark V2).

### 5. Outcome Authorization & Business Action Queue
- `CallingOutcomeAuthorization` requires evidence-backed proposals before mutating canonical state.
- `CallingBusinessActionService` (`V14`) routes sensitive outcomes—cancellations, address updates, callbacks, Do-Not-Call opt-outs (`VOICE_ONLY` vs. `ALL_CHANNELS`), and escalations—through an operator-reviewed **Business Action Queue** with optimistic order version checks.

### 6. Post-Call Intelligence (`PostCallIntelligenceService`)
- Persists verified call outcomes as `CustomerBehaviouralEvent` records and triggers `RtoRiskAssessmentService` (`RTO_ENGINE_V2`) and `InterventionRecommendationService` (NBIE) re-evaluation.

### 7. Calling Security & Dashboards
- **Security:** `CallingProdSecurityGuard` (`@Profile("prod")` fail-closed secret/flag validation), `CallingWebhookRateLimitFilter` (600 req/min bounded window), HMAC-SHA256 raw-body signature verification (`CallingWebhookController`), strict Jackson deserialization, and TRAI DND quiet-hours enforcement (`CallingDndPolicy`).
- **Dashboards:** `CallingIntelligencePage.jsx` (`/app/calling`) provides merchant session monitoring and the Business Action Queue. `VoiceLabPage.jsx` (`/dev/voice-lab`) and `PstnPilotController` are **development-only** (`@Profile("!prod")`, `ADMIN`-gated, disabled in `prod`).

### 8. Operational Modes

| Mode | Behaviour | Status |
|---|---|---|
| `SANDBOX` / `DRY_RUN` | Executes full enrollment, outbox, signed gateway dispatch, and offline/WebRTC dialogue without placing real telecom calls | **Verified** |
| `LIVE` (PSTN / SIP) | Places outbound Indian PSTN calls via LiveKit Cloud + Vobiz SIP + Sarvam v4 | **Blocked** (Pending credentials, DLT/KYC, SIP trunk & Egress storage) |

---

## 🏗 System Architecture

### Overall Platform Architecture

```mermaid
flowchart TD
    User["Merchant / Operator"] --> UI["React 18 + Vite Frontend (:5173)"]
    UI -->|"HTTPS REST + Bearer JWT"| SB["Spring Boot 3.4.3 Monolith (:8080)"]

    subgraph Engines["Core Business & Intelligence Engines"]
        ORDER["Order Management & Unified Intake"]
        CIG["Customer Intelligence Graph"]
        RTO["RTO Engine V2 (Four-Pillar)"]
        NBIE["NBIE Advisory Engine"]
        CALL["Calling Enrollment, Outbox & Business Actions"]
    end

    SB --> ORDER & CIG & RTO & NBIE & CALL
    ORDER --> CIG --> RTO --> NBIE --> CALL

    SB -->|"Multipart HTTP (:8091)"| OCR["ocr-service (FastAPI · PP-OCRv5)"]
    SB -->|"JSON HTTP (:8092)"| AI["ai-service (FastAPI · Qwen3-VL-2B NF4)"]
    CALL -->|"HMAC-SHA256 HTTP (:3104)"| VOICE["voice-service (Node.js · LiveKit/Sarvam)"]
    VOICE -->|"Signed Webhooks"| SB

    Engines --> PG[("PostgreSQL / Supabase (Flyway V1–V16)")]
    VOICE --> SQLITE[("SQLite WAL Ledger (Single-Host)")]
```

### AI Calling Agent & Post-Call Feedback Loop

```mermaid
sequenceDiagram
    participant O as Order Intake / Service
    participant E as CallingEnrollmentService
    participant Q as DispatchOutbox & Worker
    participant V as voice-service (:3104)
    participant W as CallingWebhookController
    participant B as CallingBusinessActionService
    participant P as PostCallIntelligenceService

    O->>E: Enroll CREATED COD Order (same TX)
    E->>Q: Write call_dispatches (READY)
    Q->>V: Lease & Signed Dispatch (DRY_RUN / LIVE)
    V-->>W: HMAC-SHA256 OutcomeProposal + Evidence
    W->>B: Authorize & Stage Action / Update Session
    B->>P: Publish Verified Call Outcome
    P->>O: Refresh Customer Graph, RTO_ENGINE_V2 & NBIE
```

---

## 🗄 Database Architecture

- **ORM & Migration Stack:** `52` JPA entities, `46` Spring Data repositories, Hibernate `ddl-auto=validate`, Flyway migrations **`V1`–`V16`**.
- **Core Schema (`V1`–`V11`):** Multi-tenant merchants, users/RBAC, orders/items/addresses, Customer Intelligence Graph (`V4`), calling core (`V5`), NBIE (`V6`), unified intake (`V7`), OCR documents (`V8`), Qwen AI (`V9`), canonical validation (`V10`), and RTO Engine V2 / NBIE rescue (`V11`).
- **Calling Agent Extensions (`V12`–`V16`):**
  - `V12__calling_dispatch_evidence.sql`: Adds `live_order_version` tracking to `call_attempts`.
  - `V13__calling_dispatch_outbox.sql`: Creates `call_dispatches` durable outbox with lease/state constraints and indexes.
  - `V14__calling_business_actions.sql`: Creates `call_business_actions` for operator-reviewed cancellations, address updates, callbacks, opt-outs, and escalations.
  - `V15__calling_opt_out_scope_and_timezone.sql`: Adds `merchant_timezone`, `opt_out_scope` (`VOICE_ONLY` / `ALL_CHANNELS`), provisional opt-out index, and restoration audit fields.
  - `V16__calling_review_only_default.sql`: Defaults `auto_confirm_order_on_yes` to `FALSE` for new merchant configurations.
- **Tenant Isolation:** Enforced at the application/JPA layer via `merchantId` filtering and pessimistic locks (`OrderRepository.lockByIdAndMerchantId`); PostgreSQL Row-Level Security (RLS) policies are not yet enabled.

> [!NOTE]
> `V1`–`V16` migrations and schema validation passed in H2 PostgreSQL compatibility mode (`mvn clean test` and `mvn spring-boot:test-run`). Native PostgreSQL 16/17 execution remains **partially blocked** locally because the `.env` Supabase project is unreachable (`ENOTFOUND`), local PostgreSQL test credentials are unset, and Docker is unavailable.

---

## 🧪 Testing & Verification

Latest verified execution on `main` (`31e5790`, **31 December 2026**):

| Component | Command | Result | Scope & Disclosures |
|---|---|---|---|
| **Backend (`server/`)** | `cd server && mvn clean test` | **392 passed, 0 failed, 0 errors, 1 skipped** (`02:11 min`) | `PostgresTestcontainersIntegrationTest` skipped (no Docker). 8 native PostgreSQL suites (`*PostgresTest`) aborted in `@BeforeAll` via `assumeTrue` when `NORTHSTAR_TEST_PG_URL` is unset. |
| **Voice Service (`voice-service/`)** | `node --test --test-concurrency=1 --experimental-test-coverage <offline>` | **100 passed, 0 failed, 0 skipped** (`94.28%` line cov) | Excludes 3 live-network/WebRTC suites (`real-webrtc-livekit.test.js`, `phase3c2-r1-live-audio-pipeline.test.js`, `phase4d4-r1-inbound-audio-recovery.test.js`). |
| **OCR Service (`ocr-service/`)** | `cd ocr-service && pytest -q` | **8 passed, 0 failed** (`61.01s`) | Verified on CPU with `PP-OCRv5` models. |
| **AI Service (`ai-service/`)** | `cd ai-service && pytest -q` | **5 passed, 0 failed** (`278.74s`) | Verified with `Qwen/Qwen3-VL-2B-Instruct` (`nf4_4bit`). |
| **Frontend (`src/`)** | `npm ci && npm run build` | **Build succeeded** (`2,403` modules, `38.14s`) | No automated frontend unit/E2E test suite configured; interactive Chrome DevTools verification blocked (`DevToolsActivePort` `ENOENT`). |
| **Live Stack E2E (`:8080` + `:3104`)** | Custom HTTP verification (`e2e_verify.py`) | **10/10 checks passed** | Verified auth, manual COD intake, customer graph, RTO V2, NBIE, auto-enrollment, idempotent resync, security (`401`/`404`), and fail-closed Voice Lab. |

---

## 🚦 Production Readiness & Known Limitations

| Category | Status | Details |
|---|---|---|
| **Verified** | Ready in Sandbox/Staging | Backend core, Order Management, Customer Intelligence Graph, RTO Engine V2, NBIE, AI Calling Agent (`SANDBOX`/`DRY_RUN`), `ocr-service`, `ai-service`, calling security guards. |
| **Partially Verified** | Needs Target Env Check | Native PostgreSQL `V1`–`V16` execution (verified on H2 PG mode only), frontend interactive UI (build + API verified; Chrome DevTools blocked), Shopify/WooCommerce adapters (unit-tested; live stores blocked). |
| **Mock-Backed** | Pre-Existing UI Gaps | `AnalyticsPage.jsx`, `FinancialIntelligencePage.jsx`, `NdrRecoveryPage.jsx`, `DashboardPage.jsx` (`capsuleSeries` & NDR/activity widgets), `SettingsPage.jsx` (local automation/privacy/notification prefs). |
| **Blocked / Missing** | External Dependencies | Live PSTN calling (`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_SIP_TRUNK_ID_VOBIZ`, `CALLING_SIP_CALLER_ID`, `SARVAM_API_KEY`, optional `OPENAI_API_KEY`, Vobiz DLT/KYC, LiveKit Egress storage), Meta WhatsApp Cloud API (`NOT IMPLEMENTED`), production PostgreSQL & secrets. |

---

## 🚀 Local Setup & Deployment

<details>
<summary><strong>Prerequisites, Installation & Run Commands</strong></summary>

### Prerequisites
- **Java:** JDK `17` or `21` + Maven (`3.9+` or `./mvnw`)
- **Node.js:** `24.x` (for `voice-service` and frontend)
- **Python:** `3.12+` (CUDA 12.6 GPU with `>=6 GB` VRAM recommended for `ai-service`)
- **Database:** PostgreSQL `16+` / Supabase (or `test` profile H2 for local evaluation)

### 1. Environment Configuration
```powershell
Copy-Item .env.example .env
# Populate JWT_SECRET (>= 32 chars), CALLING_WEBHOOK_SECRET (>= 32 chars),
# CALLING_EVIDENCE_SECRET (distinct, >= 32 chars), and PostgreSQL credentials.
```

### 2. Start Services Locally
```powershell
# Terminal 1 — OCR Microservice (:8091)
cd ocr-service; python -m venv .venv; .\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8091

# Terminal 2 — AI Microservice (:8092)
cd ai-service; python -m venv .venv; .\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8092

# Terminal 3 — Voice Service (:3104, DRY_RUN)
cd voice-service; npm ci; npm start

# Terminal 4 — Spring Boot Backend (:8080)
cd server; mvn spring-boot:run

# Terminal 5 — React Frontend (:5173)
npm ci; npm run dev
```

### 3. Production Hardening Notes
- Activate `SPRING_PROFILES_ACTIVE=prod` (enforces `CallingProdSecurityGuard`, disables Swagger, Voice Lab, PSTN Pilot, and Simulator, and defaults `CALLING_DISPATCH_MODE=DRY_RUN` and `CALLING_REVIEW_ONLY_MODE=true`).
- See [docker-compose.yml](docker-compose.yml) and [.github/workflows/calling-ci.yml](.github/workflows/calling-ci.yml) for containerized deployment and CI gates.

</details>

---

## 📚 Additional Documentation

- **[NORTHSTAR Complete Project Knowledge Base](docs/NORTHSTAR_COMPLETE_PROJECT_KNOWLEDGE_BASE.md)** — Comprehensive 18-chapter technical reference designed for Google Gemini Notebook, onboarding, and deep architectural review.
- **[Documentation Changelog](docs/NORTHSTAR_DOCUMENTATION_CHANGELOG.md)** — Summary of verified sources, documentation updates, and verification boundaries.
- **[Post-Merge Verification Reports](audit/final-system-verification/)** — Full regression, pipeline, security, database, and production readiness reports.

---

## 👥 Project Contributors

Based on verified repository commit history (`git shortlog -sn --no-merges HEAD`):
- **Manik Mehra** — Core NORTHSTAR / ORDEXA architecture, Unified Order Intake, OCR & Qwen3-VL AI pipelines, Customer Intelligence Graph, RTO Engine V2, NBIE, and system integration.
- **Kanav-prog** — NORTHSTAR AI Calling Agent (`feat/northstar-ai-calling-agent`), durable dispatch outbox, Sarvam/OpenAI/LiveKit voice runtime, Business Action Queue, and Voice Lab.
