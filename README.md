<div align="center">

<br />

# ✦ NORTHSTAR ✦

### **Intelligent Commerce. Predictive Decisions. Autonomous Operations.**

*An AI-Powered Commerce Intelligence, Explainable RTO Prevention, and Autonomous Voice Verification Platform for Modern E-Commerce*

<br />

[![Java 17 | 21](https://img.shields.io/badge/Java-17%20%7C%2021_LTS-ED8B00?style=for-the-badge&logo=openjdk&logoColor=white)](server/pom.xml)
[![Spring Boot 3.4.3](https://img.shields.io/badge/Spring_Boot-3.4.3-6DB33F?style=for-the-badge&logo=springboot&logoColor=white)](server/pom.xml)
[![React 18.3](https://img.shields.io/badge/React-18.3.1-61DAFB?style=for-the-badge&logo=react&logoColor=black)](package.json)
[![Vite 6](https://img.shields.io/badge/Vite-6.0.5-646CFF?style=for-the-badge&logo=vite&logoColor=white)](vite.config.js)
[![PostgreSQL / Supabase](https://img.shields.io/badge/PostgreSQL-Supabase-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)](server/src/main/resources/db/migration)
[![Flyway V1-V16](https://img.shields.io/badge/Flyway-V1--V16-CC0200?style=for-the-badge&logo=flyway&logoColor=white)](server/src/main/resources/db/migration)
<br />
[![Qwen3-VL-2B](https://img.shields.io/badge/Vision_AI-Qwen3--VL--2B--Instruct_(NF4)-5C6BC0?style=for-the-badge)](ai-service/requirements.txt)
[![PP-OCRv5](https://img.shields.io/badge/Vision_OCR-PP--OCRv5-009688?style=for-the-badge)](ocr-service/requirements.txt)
[![Voice Gateway](https://img.shields.io/badge/Voice_AI-LiveKit_%2B_Sarvam_v4_%2B_OpenAI-7C3AED?style=for-the-badge)](voice-service/package.json)
[![Calling Mode](https://img.shields.io/badge/Calling_Default-SANDBOX_%2F_DRY__RUN-F59E0B?style=for-the-badge)](server/src/main/resources/application-prod.yml)

<br />

**Repository:** [github.com/meliorism01/Northstar](https://github.com/meliorism01/Northstar) &nbsp;•&nbsp;
**Branch:** `main` &nbsp;•&nbsp;
**Verified Commit:** [`31e5790`](https://github.com/meliorism01/Northstar/commit/31e57901c5e4ae906cc4bc68cc80b64b6b84fa9e) &nbsp;•&nbsp;
**Documentation Date:** 31 December 2026

<br />

[Problem & Solution](#-the-problem--northstars-solution) &nbsp;|&nbsp;
[Platform Features](#-complete-platform-features) &nbsp;|&nbsp;
[AI Calling Agent](#-northstar-ai-calling-agent) &nbsp;|&nbsp;
[Architecture & Diagrams](#-architecture--visual-blueprints) &nbsp;|&nbsp;
[End-to-End Workflows](#-end-to-end-business-workflows) &nbsp;|&nbsp;
[Testing](#-testing--verification) &nbsp;|&nbsp;
[Status](#-implementation-status) &nbsp;|&nbsp;
[Setup](#-installation--development-guide)

</div>

---

**NORTHSTAR** (formerly **ORDEXA**) is a multi-tenant SaaS commerce intelligence and Return-to-Origin (**RTO**) prevention platform built for Indian Direct-to-Consumer (**D2C**) brands, Cash-on-Delivery (**COD**) merchants, dropshippers, and social-commerce sellers. It unifies fragmented order channels—from Shopify and WooCommerce to unstructured Hindi/Hinglish WhatsApp chat screenshots—into a single deterministic pipeline powered by **Vision OCR (`PP-OCRv5`)**, **Multimodal Conversation AI (`Qwen/Qwen3-VL-2B-Instruct`)**, a **Customer Intelligence Graph**, an explainable **Four-Pillar RTO Risk Engine (`RTO_ENGINE_V2`)**, a policy-governed **Next-Best-Intervention Engine (`NBIE`)**, and an **Autonomous AI Calling Agent**.

> [!IMPORTANT]
> **Engineering & Verification Honesty:** NORTHSTAR's core backend (`392` passing Maven tests), `voice-service` offline workflows (`100` passing tests, `94.28%` line coverage), `ocr-service` (`8/8`), `ai-service` (`5/5`), and React 18 production build (`2,403` modules) are verified. Outbound telephony defaults to **`SANDBOX` / `DRY_RUN`** mode; **live PSTN calling**, **live Shopify/WooCommerce store sync**, **Meta WhatsApp Cloud API**, and **native PostgreSQL 16/17 migration execution on this host** remain blocked or unimplemented pending external credentials, telecom DLT/KYC, or infrastructure. Three frontend analytics/NDR pages remain mock-backed via `useOrdexaStore`.

---

## 📋 Table of Contents

1. [The Problem & NORTHSTAR's Solution](#-the-problem--northstars-solution)
2. [Complete Platform Features (13 Modules)](#-complete-platform-features)
3. [NORTHSTAR AI Calling Agent (Deep Dive)](#-northstar-ai-calling-agent)
4. [Architecture & Visual Blueprints (10 Mermaid Diagrams)](#-architecture--visual-blueprints)
5. [Tech Stack Showcase](#-tech-stack-showcase)
6. [End-to-End Business Workflows](#-end-to-end-business-workflows)
7. [Database & Backend Architecture](#-database--backend-architecture)
8. [Security & Reliability Engineering](#-security--reliability-engineering)
9. [Testing & Verification](#-testing--verification)
10. [Implementation Status](#-implementation-status)
11. [Installation & Development Guide](#-installation--development-guide)
12. [Project Structure](#-project-structure)
13. [Roadmap & Future Development](#-roadmap--future-development)
14. [Team & Contribution](#-team--contribution)

---

## 🎯 The Problem & NORTHSTAR's Solution

### The Problem: Why Indian D2C & COD Commerce Leaks Revenue

Indian e-commerce operates at high COD penetration, creating acute operational and financial friction:

| Challenge | Operational Reality | Financial & CX Consequence |
|---|---|---|
| **COD Fraud & Impulse Orders** | Buyers place COD orders without intent verification, or submit fake/unreachable phone numbers. | Two-way forward + reverse logistics loss (`RTO`), inventory lockup, and wasted packaging. |
| **High RTO Rates** | Unverified addresses (missing flat numbers, landmarks, or valid 6-digit PIN codes) fail last-mile delivery. | Rising courier Non-Delivery Reports (**NDR**) and margin erosion across high-volume SKUs. |
| **Fragmented Customer Information** | Order data sits siloed across Shopify, WooCommerce, CSV sheets, and informal WhatsApp screenshots. | Operations teams cannot tell a loyal repeat buyer apart from a serial courier refuser. |
| **Manual Verification Bottlenecks** | Support agents manually call buyers or read chat screenshots one by one before dispatch. | Slow dispatch SLAs, human errors, and unscalable call-center costs during festive spikes. |
| **Unsafe "Black-Box" Automation** | Naive auto-cancellers or ungrounded LLM percentages reject valid buyers. | Lost legitimate revenue and broken customer trust. |

### Our Solution: Explainable Intelligence + Human-Governed Automation

NORTHSTAR solves this through **one unified, multi-tenant modular-monolith pipeline** governed by a strict **AI Authority Boundary**:

1. **Normalize Everything:** Every order source (`Manual`, `CSV`, `WhatsApp Screenshot`, `Shopify`, `WooCommerce`) enters one canonical `OrderDraft` → `Order` pipeline.
2. **Separate Extraction from Authority:** `PP-OCRv5` and `Qwen/Qwen3-VL-2B-Instruct` extract text, conversation turns, and 23 customer intents—they **never** invent risk scores or bypass merchant review.
3. **Score Deterministically:** `RTO_ENGINE_V2` computes an explainable `0–100` score (`LOW`, `MEDIUM`, `HIGH`) across four transparent pillars using real customer delivery history, order signals, call outcomes, and PIN performance.
4. **Verify Autonomously & Safely:** High-risk/eligible COD orders enter the **AI Calling Agent** (`CallingEnrollmentService` → `DispatchOutbox` → `voice-service`) with zero-false-confirmation safety gates and an operator-reviewed **Business Action Queue**.
5. **Close the Intelligence Loop:** Every verified call outcome and courier event feeds back into `CustomerBehaviouralEvent`, `RTO_ENGINE_V2`, and `NBIE`.

---

## 🧩 Complete Platform Features

### 1. Order Management System (`com.ordexa.order`)
- **What it does:** Manages the canonical `Order`, `OrderItem`, `OrderAddress`, and `OrderStatusHistory` lifecycle across merchant workspaces.
- **Why it exists:** Provides a single source of truth with strict state transitions (`CREATED` → `CONFIRMED` / `CANCELLED` → `DELIVERED` / `RTO`) and optimistic locking (`Order.version`).
- **Key capabilities:** Decoupled `PaymentMethod` (`COD`, `PREPAID`, etc.), `PaymentStatus` (`PENDING`, `PAID`), and `FulfillmentStatus`; pessimistic write locks (`OrderRepository.lockByIdAndMerchantId`); full audit trail.
- **Interactions:** Publishes order creation/update/deletion events to `CallingEnrollmentService`, `CustomerIntelligenceService`, and `RtoRiskAssessmentService`.
- **Business value & status:** Eliminates order state drift and accidental double-updates. **Status: Verified.**

### 2. Unified Order Intake (`com.ordexa.intake`)
- **What it does:** Ingests orders from `MANUAL`, `CSV`, `WHATSAPP_SCREENSHOT`, `SHOPIFY`, and `WOOCOMMERCE` through a shared `OrderSourceAdapter` contract.
- **Why it exists:** Prevents building separate risk or calling pipelines per sales channel.
- **Key capabilities:** Reusable CSV mapping profiles; Phase 2 `CanonicalValidationEngine` with 7 deterministic validators (`Customer`, `Address`, `Product`, `Order`, `Payment`, `DuplicateDetection`, `CrossFieldConsistency`); field-level provenance (`OCR_EXTRACTED`, `QWEN_EXTRACTED`, `DETERMINISTICALLY_VALIDATED`, `MERCHANT_APPROVED`); draft review queue (`OrderDraft`).
- **Interactions:** Calls `ocr-service` and `ai-service` automatically on WhatsApp screenshot uploads; promotes approved drafts to `OrderService` / `CanonicalOrderIngestionService`.
- **Business value & status:** Cuts manual WhatsApp order entry time while enforcing data completeness. **Status: Verified** (Live Shopify/WooCommerce store sync **Blocked** without live store credentials).

### 3. Customer Intelligence Graph (`com.ordexa.customer.intelligence`)
- **What it does:** Builds merchant-scoped Customer 360 profiles, behavioural timelines, and product affinity graphs.
- **Why it exists:** A generic `CANCELLED` order is not the same as a courier doorstep refusal; merchants need true behavioural context.
- **Key capabilities:** Lifetime Value (**LTV**), repeat purchase rate, COD vs. Prepaid split, 7 deterministic behavioral segments (`NEW_CUSTOMER`, `REPEAT_CUSTOMER`, `HIGH_VALUE`, etc.), SKU co-purchase analytics, and interactive `CustomerGraphPage.jsx` (`/app/graph`).
- **Interactions:** Feeds Pillar 1 of `RTO_ENGINE_V2` and `InterventionInputAssembler` in NBIE; receives `CustomerBehaviouralEvent` updates from `PostCallIntelligenceService`.
- **Business value & status:** Surfaces serial RTO risks and VIP repeat buyers instantly. **Status: Verified.**

### 4. RTO Engine V2 (`com.ordexa.risk`)
- **What it does:** Computes a deterministic, explainable pre-dispatch RTO risk score (`0–100`) and risk band (`LOW 0–24`, `MEDIUM 25–54`, `HIGH 55–100`).
- **Why it exists:** Gives operations teams transparent reason codes and score deltas instead of opaque black-box probabilities.
- **Key capabilities:** Four-Pillar scoring (**Behavioural**, **Order Characteristics**, **Calling Outcome**, **Historical/PIN**), merchant-configurable thresholds (`MerchantRiskConfiguration`), sample-thresholded `PinCodePerformance`, immutable `RtoRiskAssessmentRecord` history, and idempotent `CourierEventNormalizationService`.
- **Interactions:** Triggered on order ingestion, post-call outcomes, and on-demand in `RescueCentrePage.jsx` (`/app/rescue`); feeds `NBIE`.
- **Business value & status:** Targets rescue interventions at genuinely risky orders without delaying safe shipments. **Status: Verified.**

### 5. AI Calling Agent (`com.ordexa.calling` + `voice-service/`)
- **What it does:** Automates multilingual COD order verification calls, captures structured buyer intent, routes sensitive actions through operator review, and feeds outcomes back into RTO & NBIE.
- **Business value & status:** Replaces manual COD confirmation calls with auditable, DND-compliant voice workflows. **Status: Verified in `SANDBOX` / `DRY_RUN`** (Live PSTN calling **Blocked**). *(See dedicated [AI Calling Agent](#-northstar-ai-calling-agent) section below.)*

### 6. WhatsApp Intelligence (`com.ordexa.intake`, `WhatsAppRescueService`)
- **What it does:** Automates end-to-end WhatsApp screenshot order extraction (`PP-OCRv5` → `ConversationReconstructionService` → `Qwen3-VL-2B` → `OrderDraft`) and provides multi-language (`en`/`hi`/`hinglish`) rescue message templates.
- **Interactions:** Links `OrderDraft` ↔ `OcrDocument` ↔ `AiConversationAnalysis` ↔ `Order`; respects `OptOutScope.ALL_CHANNELS` from the calling module.
- **Business value & status:** Converts unstructured chat commerce into validated orders. **Status: Verified (Screenshot Pipeline)** · Live Meta WhatsApp Cloud API **Not Implemented** (`sandbox_mode = true`).

### 7. NBIE — Northstar Business Intelligence Engine (`com.ordexa.intervention`)
- **What it does:** Recommends the lightest proportionate pre-dispatch intervention (`COD_CONFIRMATION`, `ADDRESS_CLARIFICATION`, `OPTIONAL_PARTIAL_ADVANCE`, `HUMAN_REVIEW`, `NO_INTERVENTION`) without ever auto-cancelling or auto-approving orders.
- **Key capabilities:** `InterventionInputAssembler`, `InterventionRuleEvaluator` (`NBIE_RULESET_V1`), `InterventionFeasibilityService` (consent, TRAI DND quiet hours, contact caps), `InterventionRankingService`, and `InterventionsPage.jsx` (`/app/interventions`) displaying full pillar scores, factor deltas, courier telemetry, and Qwen intents.
- **Business value & status:** Prevents over-intervention on low-risk orders while guiding operators on high-risk rescues. **Status: Verified.**

### 8. AI Intelligence Service (`ai-service/`, Port `8092`)
- **What it does:** Runs `Qwen/Qwen3-VL-2B-Instruct` as an independent Python FastAPI microservice for multimodal buyer-seller conversation understanding.
- **Key capabilities:** Persistent startup model loading (`nf4_4bit` via `bitsandbytes` on CUDA with `fp16` and `cpu_fp32` fallback), 23 customer intent categories, 8 lifecycle states, contradiction detection, and `AiOutputValidationService` guards preventing seller statements from masquerading as buyer confirmation.
- **Business value & status:** Accurately parses noisy Hindi/Hinglish/English order chats. **Status: Verified (`5/5` pytest).**

### 9. OCR Intelligence (`ocr-service/`, Port `8091`)
- **What it does:** Extracts text regions, bounding boxes, reading order, and confidence scores from WhatsApp screenshots using `PP-OCRv5` (`det` + `en`/`devanagari` `rec`).
- **Key capabilities:** MIME magic-byte & dimension validation (`100x80`–`4096px`, `<=8 MB`), OpenCV preprocessing (bilateral denoise, CLAHE, unsharp mask, Laplacian blur score), and non-destructive evidence preservation (`V8`).
- **Business value & status:** Delivers clean, position-aware transcripts for downstream Qwen analysis. **Status: Verified (`8/8` pytest).**

### 10. Financial Intelligence (`FinancialIntelligencePage.jsx`)
- **What it does:** Presents COD vs. Prepaid revenue exposure, RTO financial leakage, and settlement visibility.
- **Business value & status:** Designed for merchant unit-economics visibility. **Status: Mock-Backed** (`useOrdexaStore` local mock arrays; no backend financial ledger API yet).

### 11. NDR Recovery (`NdrRecoveryPage.jsx`)
- **What it does:** Surfaces Non-Delivery Report exception queues and reattempt workflows.
- **Business value & status:** Intended to rescue failed courier attempts. **Status: Mock-Backed** (`useOrdexaStore` local mock arrays; no backend NDR workflow API yet).

### 12. Analytics & Dashboard (`AnalyticsPage.jsx`, `DashboardPage.jsx`)
- **What it does:** Provides executive KPIs, order/risk trends, and operational activity feeds.
- **Implementation detail:** `DashboardPage.jsx` fetches live order/customer KPIs from `/api/v1/orders` and `/api/v1/customers`, while its `MirroredCapsuleChart` (`capsuleSeries`) and NDR/activity widgets read from `useOrdexaStore`. `AnalyticsPage.jsx` is **100% Mock-Backed** (`useOrdexaStore`).

### 13. Merchant Security & Management (`com.ordexa.auth`, `com.ordexa.merchant`, `com.ordexa.tenant`)
- **What it does:** Provides multi-tenant workspace isolation, RBAC (`OWNER`, `ADMIN`, `MANAGER`, `OPERATOR`, `VIEWER`), JWT + rotated `HttpOnly` refresh cookies, audit logging (`AuditLog`), and `SettingsPage.jsx` (live `workspaceApi` for workspace/members; local `useOrdexaStore` for automation/privacy/notification prefs).
- **Status: Verified (Auth, RBAC & Workspace APIs).**

---

## 📞 NORTHSTAR AI Calling Agent

The **AI Calling Agent** (`com.ordexa.calling.*` + `voice-service/`) is NORTHSTAR's automated COD verification and rescue subsystem. Every stage—from transactional enrollment to post-call RTO recalculation—is engineered for idempotency, safety, and auditability.

### 1. Calling Enrollment (`CallingEnrollmentService`)
- **Order & Customer Eligibility:** Enrolls `CREATED` `COD` orders with valid customer contact details and non-fulfilled status (`isEligibleForInitialVerification`).
- **Transactional Atomicity:** Invoked directly inside `OrderService` and `CanonicalOrderIngestionService` database transactions—never creating orphan orders or duplicate `CallSession` records.
- **Lifecycle Reconciliation & Backfill:** `reconcileOrderLifecycle(...)` cancels pending dispatches when orders are confirmed/cancelled externally; `revokeBeforeDelete(...)` cleans up before deletion; `POST /api/v1/calling/sync-eligible-orders` backfills idempotently.

### 2. Durable Dispatch Architecture (`DispatchOutbox`, `DispatchCoordinator`, `DispatchWorker`)
- **Transactional Outbox (`call_dispatches`, `V13`):** Every enrolled attempt writes an immutable outbox row (`READY`) in the same DB transaction.
- **Lease-Based Concurrency:** `DispatchCoordinator` and `DispatchWorker` claim due rows using `lease_token` (`READY` → `CLAIMED` → `IN_FLIGHT`), preventing duplicate dials across concurrent schedulers.
- **Retry & Crash Recovery:** Ambiguous/503 responses transition to `UNKNOWN` → `CHECKING` (up to 3 bounded checks) or `REVIEW` without blind redials; `CallingQueueScheduler` respects merchant quiet hours (`CallingDndPolicy`) and max attempts.

### 3. Voice Infrastructure (`voice-service`, Port `3104`)
- **Stateless Express Gateway (`src/server.js`):** Validates HMAC-SHA256 dispatch requests, enforces payload-digest immutability, and tracks per-attempt state in a single-host **SQLite WAL ledger** (`dispatch-ledger.js`).
- **LiveKit Worker (`src/livekit-worker.js`):** Runs `@livekit/agents` (`1.2.6`) with Silero VAD (`@livekit/agents-plugin-silero`), barge-in interruption fencing, and 16-turn session bounds.
- **Hybrid Speech & LLM Providers:**
  - **Sarvam AI (`SARVAM_ONLY` profile):** Sarvam Saaras v4 STT + Bulbul v4 TTS (`sarvam-adapters.js`), optimized for Indian English, Hindi, and Hinglish accents.
  - **OpenAI Hybrid (`openai-interpreter.js`, `hybrid-routing-policy.js`):** Optional Tier-2 LLM fallback (`gpt-4o-mini`) gated by PII redaction, circuit breakers, strict schema validation, and INR cost caps (`usage-cost.js`).

### 4. AI Conversation Intelligence & Zero-False-Confirmation Guards
- **Multilingual Understanding:** Evaluates English, Hindi, Hinglish, and Devanagari utterances (`intent-recognizer.js`, `dialogue-state.js`, `tts-normalizer.js`, `spoken-reference.js`).
- **Safety Invariants:** Pre-verification identity disclosure is blocked; conditional phrases (*"agar kal tak aaye toh"*), negated cancellations, third-party/quoted speech, and noisy/ambiguous transcripts **never** emit `CONFIRMED` or auto-cancel an order (`CallingIntentPolicy` verified across `181` Java tests and `1,080`-scenario Benchmark V2).

### 5. Outcome Authorization & Business Action Queue
- **Evidence-Backed Gate (`CallingOutcomeAuthorization`):** Rejects unsealed, stale, or mismatched-version proposals before mutating `Order` state.
- **Operator Business Action Queue (`CallingBusinessActionService`, `V14`):** Sensitive call outcomes stage durable `CallBusinessAction` items for human operators:
  - `schedule-callback` (within merchant timezone quiet hours)
  - `approve-cancellation` (with optimistic `Order.version` check)
  - `approve-address` (with 6-digit PIN validation & optimistic `Order.version` check)
  - `approve-opt-out` (`VOICE_ONLY` vs. `ALL_CHANNELS` DNC enforcement + `restore-contact-eligibility` audit trail)
  - `assign` & `resolve-escalation` / `reject`

### 6. Post-Call Intelligence (`PostCallIntelligenceService`)
- Persists verified call outcomes to `CustomerBehaviouralEvent`, refreshes `RtoRiskAssessmentService` (`RTO_ENGINE_V2`) with `callStatus`/`callOutcome` in `inputSnapshotJson`, and updates `InterventionRecommendationService` (`NBIE`).

### 7. Calling Security & Dashboards
- **Security:** `CallingProdSecurityGuard` (`@Profile("prod")` fail-closed secret/flag guard), `CallingWebhookRateLimitFilter` (`600 req/min` bounded window), HMAC-SHA256 raw-body verification (`CallingWebhookController`), and strict Jackson deserialization (`STRICT_DUPLICATE_DETECTION`, `FAIL_ON_UNKNOWN_PROPERTIES`, `FAIL_ON_NUMBERS_FOR_ENUMS`).
- **Merchant Console (`CallingIntelligencePage.jsx`, `/app/calling`):** Displays real backend call sessions, Business Action Queue KPIs, action review modals, and merchant calling configuration.
- **Developer Voice Lab (`VoiceLabPage.jsx`, `/dev/voice-lab`):** Strictly `@Profile("!prod")`, `ADMIN`-gated, and disabled in `prod`; supports offline deterministic turns, local WebRTC fake-provider testing, and read-only telephony preflight diagnostics.

### 8. Calling Database Migrations (`V12`–`V16`)
- **`V12__calling_dispatch_evidence.sql`:** Adds `live_order_version` + check constraint on `call_attempts`.
- **`V13__calling_dispatch_outbox.sql`:** Creates `call_dispatches` durable outbox with composite FK, lease/due check constraints, and indexes.
- **`V14__calling_business_actions.sql`:** Creates `call_business_actions` for durable operator review & action execution.
- **`V15__calling_opt_out_scope_and_timezone.sql`:** Adds `merchant_timezone`, `opt_out_scope` (`VOICE_ONLY` / `ALL_CHANNELS`), provisional opt-out index, and restoration audit columns.
- **`V16__calling_review_only_default.sql`:** Sets `auto_confirm_order_on_yes` default to `FALSE` for new merchant configurations.

> [!WARNING]
> **Calling Operational Modes:** `SANDBOX` and `DRY_RUN` modes are **verified** end-to-end. **Live PSTN calling (`LIVE`) remains blocked** until external credentials (`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_SIP_TRUNK_ID_VOBIZ`, `CALLING_SIP_CALLER_ID`, `SARVAM_API_KEY`), Vobiz DLT/KYC approval, and LiveKit Egress recording storage are provisioned.

---

## 🏗 Architecture & Visual Blueprints

### Diagram 1: Overall NORTHSTAR Architecture

```mermaid
flowchart LR
    U["Merchant / Operator"] --> FE["React 18 + Vite (:5173)"]
    FE -->|"HTTPS REST + JWT"| API["Spring Boot 3.4.3 (:8080)"]

    subgraph Core["Core Business Engines (Modular Monolith)"]
        ORD["Order Management & Intake"]
        CIG["Customer Intelligence Graph"]
        RTO["RTO Engine V2"]
        NBIE["NBIE Rescue Engine"]
        CALL["Calling Enrollment, Outbox & Actions"]
    end

    API --> ORD & CIG & RTO & NBIE & CALL
    ORD --> CIG --> RTO --> NBIE --> CALL

    subgraph AI["Independent AI & Voice Services"]
        OCR["ocr-service (:8091)\nPP-OCRv5"]
        QWN["ai-service (:8092)\nQwen3-VL-2B (NF4)"]
        VOC["voice-service (:3104)\nLiveKit + Sarvam"]
    end

    ORD -->|"Multipart HTTP"| OCR
    ORD -->|"JSON HTTP"| QWN
    CALL -->|"HMAC-SHA256"| VOC

    Core --> DB[("PostgreSQL / Supabase\nFlyway V1–V16")]
    VOC --> EXT["External Providers (Blocked)\nLiveKit Cloud · Vobiz SIP · Sarvam"]
```

### Diagram 2: Complete AI Calling Agent Architecture

```mermaid
flowchart TD
    OM["Order Management / Intake\n(CREATED COD Order)"] --> RTO["RTO Engine V2\nRisk Assessment"]
    RTO --> ENR["CallingEnrollmentService\n(Same DB Transaction)"]
    ENR --> OUT["DispatchOutbox\n(call_dispatches: READY)"]
    OUT --> WRK["DispatchCoordinator & DispatchWorker\n(Lease Claim + Idempotency)"]
    WRK -->|"Signed HTTP (DRY_RUN / LIVE)"| VS["voice-service (:3104)\nSQLite WAL Ledger + LiveKit Worker"]
    VS -->|"Sarvam v4 / OpenAI Hybrid"| CUST["Customer Conversation\n(EN / HI / Hinglish)"]
    CUST -->|"HMAC-SHA256 Webhook"| WH["CallingWebhookController\n+ CallingOutcomeAuthorization"]
    WH --> BAQ["CallingBusinessActionService\n(Operator Business Action Queue)"]
    BAQ --> PCI["PostCallIntelligenceService\n(CustomerBehaviouralEvent + RTO + NBIE)"]
```

### Diagram 3: COD Order Verification Sequence

```mermaid
sequenceDiagram
    actor M as Merchant
    participant FE as NORTHSTAR Frontend
    participant SB as Spring Boot (:8080)
    participant CIG as Customer Graph
    participant RTO as RTO Engine V2
    participant CALL as Calling Outbox
    participant VS as voice-service (:3104)
    actor C as Customer
    participant AUTH as Outcome Authorization

    M->>FE: Create / Approve COD Order
    FE->>SB: POST /api/v1/intake/manual (JWT)
    SB->>CIG: Match / Update Customer Profile
    SB->>RTO: Compute 4-Pillar Risk Score
    SB->>CALL: Enroll Session & Stage Dispatch (TX)
    SB-->>FE: 201 Created (Order + Risk + Session)
    CALL->>VS: HMAC-Signed Dispatch (DRY_RUN / LIVE)
    VS->>C: Multilingual COD Verification Dialogue
    C-->>VS: Spoken Confirmation / Cancel / Clarification
    VS-->>SB: POST /calling/webhooks/provider (HMAC-SHA256)
    SB->>AUTH: Verify Signature, Version & Evidence
    AUTH-->>SB: Apply Confirmation or Stage Action Queue
    SB->>RTO: Refresh Risk & NBIE via PostCallIntelligence
```

### Diagram 4: Customer Intelligence & RTO Feedback Loop

```mermaid
flowchart LR
    ORD["Canonical Order\n(COD / Prepaid, Value, PIN)"] --> CIG["Customer Intelligence Graph\n(LTV, Repeat Rate, 7 Segments)"]
    COUR["Courier Events\n(DELIVERED, NDR, REFUSED, RTO)"] --> CIG
    CALL["Verified Call Outcomes\n(CONFIRMED, CANCELLED, DNC)"] --> CIG
    CIG --> P1["Pillar 1: Behavioural"]
    ORD --> P2["Pillar 2: Order Characteristics"]
    CALL --> P3["Pillar 3: Calling Outcome"]
    COUR --> P4["Pillar 4: Historical & PIN"]
    P1 & P2 & P3 & P4 --> SCORE["RTO_ENGINE_V2\nLOW (0–24) · MEDIUM (25–54) · HIGH (55–100)"]
    SCORE --> NBIE["NBIE Advisory Recommendation"]
    NBIE -->|"Next Action"| CALL
```

### Diagram 5: Microservices & External Provider Architecture

```mermaid
flowchart TB
    SB["Spring Boot Monolith (:8080)\nJava 17/21 · Spring Boot 3.4.3"]
    AI["ai-service (:8092)\nFastAPI · Qwen3-VL-2B-Instruct (NF4)"]
    OCR["ocr-service (:8091)\nFastAPI · PP-OCRv5 + OpenCV"]
    VS["voice-service (:3104)\nNode.js 24 · Express + LiveKit Agents"]
    PG[("PostgreSQL 16/17\nSupabase Cloud / Local")]
    LK["LiveKit Cloud / SFU"]
    EXT["External APIs (Pending Creds)\nSarvam v4 · OpenAI · Vobiz SIP"]

    SB -->|"JDBC + Flyway V1–V16"| PG
    SB -->|"HTTP Multipart"| OCR
    SB -->|"HTTP JSON"| AI
    SB <-->|"HMAC-SHA256 HTTP"| VS
    VS <-->|"WebRTC / SIP"| LK
    LK <-->|"Media & Inference"| EXT
```

### Diagram 6: Database Architecture (Core Business Domains)

```mermaid
erDiagram
    MERCHANTS ||--o{ USERS : "memberships"
    MERCHANTS ||--o{ CUSTOMERS : "scopes"
    MERCHANTS ||--o{ ORDERS : "owns"
    CUSTOMERS ||--o{ ORDERS : "places"
    CUSTOMERS ||--o{ CUSTOMER_BEHAVIOURAL_EVENTS : "generates"
    ORDERS ||--o{ ORDER_ITEMS : "contains"
    ORDERS ||--o{ RTO_RISK_ASSESSMENTS : "evaluated_by"
    ORDERS ||--o{ INTERVENTION_RECOMMENDATIONS : "advised_by"
    ORDERS ||--o{ CALL_SESSIONS : "verified_by"
    CALL_SESSIONS ||--o{ CALL_ATTEMPTS : "executes"
    CALL_ATTEMPTS ||--o| CALL_DISPATCHES : "outbox_for"
    CALL_SESSIONS ||--o{ CALL_BUSINESS_ACTIONS : "stages"
    ORDER_DRAFTS ||--o| OCR_DOCUMENTS : "extracted_by"
    ORDER_DRAFTS ||--o| AI_CONVERSATION_ANALYSES : "understood_by"
```

### Diagram 7: Order Lifecycle

```mermaid
stateDiagram-v2
    [*] --> DRAFT: WhatsApp / CSV / Store Intake
    DRAFT --> CREATED: Canonical Validation + Merchant Approval
    [*] --> CREATED: Direct Manual / API Creation
    CREATED --> CONFIRMED: Verified (Operator / Authorized Call)
    CREATED --> CANCELLED: Buyer Cancel Approved / Timeout
    CONFIRMED --> DELIVERED: Courier Delivery Event
    CONFIRMED --> NDR_RECOVERY: Courier NDR Raised (Mock UI)
    NDR_RECOVERY --> DELIVERED: Reattempt Succeeded
    NDR_RECOVERY --> RTO: Doorstep Refusal / Undeliverable
```

### Diagram 8: Security Architecture

```mermaid
flowchart LR
    REQ["Incoming Request"] --> CORS["CorsConfig"]
    CORS --> RL1["AuthRateLimitFilter\n(60 req/min · 10k LRU)"]
    RL1 --> RL2["CallingWebhookRateLimitFilter\n(600 req/min · 10k LRU)"]
    RL2 --> JWT["JwtAuthenticationFilter\n(Bearer JWT + TenantContext)"]
    JWT --> RBAC["@PreAuthorize('@tenantAuth.hasMinimumRole(...)')\nVIEWER / OPERATOR / ADMIN / OWNER"]
    RL2 -->|"permitAll Webhooks"| HMAC["WebhookSignatureVerifier\n(HMAC-SHA256 + Timestamp + Strict JSON)"]
    RBAC & HMAC --> DB["Tenant-Scoped JPA Queries\n(merchantId isolation)"]
```

### Diagram 9: Deployment Architecture

```mermaid
flowchart TB
    subgraph ClientTier["Client Tier"]
        WEB["Browser -> Vite / Static Bundle (:5173)"]
    end
    subgraph AppTier["Application & Inference Tier"]
        BE["ordexa-server (:8080)\nSPRING_PROFILES_ACTIVE=prod"]
        VS["voice-service (:3104)\nDRY_RUN · VOICE_SERVICE_REPLICAS=1"]
        OS["ocr-service (:8091)\nCPU / GPU"]
        AS["ai-service (:8092)\nCUDA NF4 / CPU Fallback"]
    end
    subgraph DataTier["Persistence Tier"]
        PG[("PostgreSQL 16/17\nSupabase / Managed PG")]
        SQL[("SQLite WAL Volume\nvoice_ledger")]
    end

    WEB --> BE
    BE --> PG
    BE --> OS & AS & VS
    VS --> SQL
```

### Diagram 10: AI Calling State Machine (`CallSessionStatus` & `DispatchState`)

```mermaid
stateDiagram-v2
    [*] --> QUEUED: CallingEnrollmentService (outbox=READY)
    QUEUED --> DISPATCHING: DispatchWorker claims lease (CLAIMED -> IN_FLIGHT)
    DISPATCHING --> IN_PROGRESS: Provider accepted (ACCEPTED)
    DISPATCHING --> RETRY_SCHEDULED: Provider 503 / Retryable (UNKNOWN -> CHECKING)
    DISPATCHING --> ESCALATED: Exhausted checks / Ambiguous (REVIEW)
    IN_PROGRESS --> COMPLETED: Verified Outcome (CONFIRMED / Action Staged)
    IN_PROGRESS --> RETRY_SCHEDULED: Unanswered / Busy (within maxAttempts)
    IN_PROGRESS --> ESCALATED: Unclear / Dispute / Review Required
    IN_PROGRESS --> STOPPED: Customer DNC Opt-Out / Order Cancelled
    RETRY_SCHEDULED --> QUEUED: Due after DND/Backoff window
    DISPATCHING --> FAILED: Terminal Provider Rejection (REJECTED)
```

---

## 🛠 Tech Stack Showcase

| Layer | Technologies & Versions | Purpose |
|---|---|---|
| **Frontend** | React `18.3.1`, Vite `6.0.5`, React Router `6.28.0`, Zustand `5.0.2`, Tailwind CSS `3.4.17`, Recharts `2.15.0`, Framer Motion `11.15.0`, Lucide React `0.468.0`, `livekit-client` `2.15.1` | Multi-tenant merchant console, interactive Customer Graph, NBIE & Calling dashboards, dev Voice Lab |
| **Backend** | Java `17` / `21` LTS, Spring Boot `3.4.3`, Maven `3.9.x`, Spring Security, `jjwt` `0.12.6`, Spring Data JPA / Hibernate, Springdoc OpenAPI `2.8.5` | Modular monolith REST API (`18` controllers), business engines, durable outbox, RBAC |
| **Database** | PostgreSQL `16` / `17`, Supabase Cloud, Flyway (`V1`–`V16`), HikariCP, H2 (test PG compatibility mode) | `52` JPA entities, `46` repositories, `ddl-auto=validate` schema governance |
| **AI Service** | Python `3.12`, FastAPI `>=0.115.0`, `Qwen/Qwen3-VL-2B-Instruct`, PyTorch CUDA (`cu126`), Transformers `>=4.57.0`, BitsAndBytes `>=0.44.0` (`nf4_4bit`) | Multimodal EN/HI/Hinglish WhatsApp conversation understanding & 23-intent extraction |
| **OCR Service** | Python `3.12`, FastAPI `>=0.115.0`, PaddleOCR `>=3.8.0` (`PP-OCRv5`), OpenCV headless `>=4.10.0`, Pillow `>=10.4.0` | Screenshot preprocessing (CLAHE, bilateral denoise, blur scoring) & bounding-box extraction |
| **Voice Service** | Node.js `24`, Express, `@livekit/agents` `1.2.6`, `@livekit/agents-plugin-sarvam` `1.2.6`, `@livekit/agents-plugin-openai` `1.2.6`, `@livekit/agents-plugin-silero` `1.2.6`, `livekit-server-sdk` `2.15.1`, `zod` `3.25.76` | Stateless voice gateway, Sarvam v4 + OpenAI hybrid dialogue, SQLite WAL dispatch ledger |

---

## 🔄 End-to-End Business Workflows

### Primary Walkthrough: High-Risk COD Order

1. **Order Arrives:** A merchant receives or creates a `CREATED` `COD` order (`₹1,198`, Noida `201309`).
2. **Customer Identification:** `CustomerService` resolves the buyer within the merchant workspace (`merchantId` scoped).
3. **Customer Intelligence Retrieval:** `CustomerIntelligenceService` computes order count, LTV, and prior delivery/RTO history.
4. **RTO Risk Evaluation:** `RtoRiskScoringService` (`RTO_ENGINE_V2`) scores the 4 pillars (`0–100`) and assigns `LOW` / `MEDIUM` / `HIGH` with explainable reason codes (e.g., `NEW_CUSTOMER`, `CONFIRMATION_PENDING`).
5. **Calling Enrollment:** `CallingEnrollmentService` atomically creates `CallSession`, `CallAttempt`, and `call_dispatches` (`READY`) inside the order transaction.
6. **Durable Dispatch:** `DispatchWorker` claims a lease and sends an HMAC-SHA256 signed dispatch request to `voice-service` (`:3104`).
7. **Voice Conversation:** LiveKit worker greets the buyer, verifies identity, and runs EN/HI/Hinglish dialogue via Sarvam v4 (and optional OpenAI fallback).
8. **Intent Classification:** `intent-recognizer.js` & `dialogue-state.js` classify buyer intent while blocking ambiguous/conditional turns from false confirmation.
9. **Outcome Authorization:** `CallingWebhookController` verifies HMAC-SHA256; `CallingOutcomeAuthorization` validates evidence and `Order.version`.
10. **Business Action Execution:** Safe confirmations update session/order eligibility (respecting `review-only-mode`); cancellations, address updates, callbacks, and DNC opt-outs stage items in `CallingBusinessActionService`.
11. **Post-Call Intelligence:** `PostCallIntelligenceService` writes `CustomerBehaviouralEvent` and refreshes `RTO_ENGINE_V2`.
12. **NBIE Update:** `InterventionRecommendationService` updates recommended actions in `InterventionsPage.jsx` (`/app/interventions`).

### Edge & Failure Scenarios

| Scenario | System Behaviour |
|---|---|
| **Customer Confirms** | Unconditional post-verification `CONFIRMED` proposal is authorized; `CallingBusinessActionService` / workflow updates order confirmation (or queues review if `review-only-mode=true`). |
| **Customer Cancels** | Never auto-cancels from unverified speech; stages `CANCELLATION_REVIEW` in the Business Action Queue for operator `approve-cancellation`. |
| **Customer Does Not Answer** | Transitions to `RETRY_SCHEDULED` with bounded attempts and `CallingDndPolicy` quiet-hours respect; zero duplicate dials. |
| **Ambiguous / Noisy Response** | Requests clarification or escalates to human specialist (`ESCALATED` / `REQUIRES_HUMAN_REVIEW`); never assumes COD consent. |
| **Voice Provider Unavailable (`503`)** | Outbox enters `UNKNOWN` → `CHECKING` (up to 3 bounded checks) or `REVIEW` without blind redial; `voice-service` SQLite WAL ledger preserves idempotency across restarts. |
| **Webhook Failure / Tampering** | Invalid HMAC signature or strict-JSON violation returns `401`/`400` with zero DB mutation; valid retries are idempotent by `webhook_event_id`. |

---

## 🗄 Database & Backend Architecture

- **Backend Scale:** `346` main Java source files organized in a clean layered modular monolith: `18` `@RestController`s → `@Transactional` `@Service`s → `46` Spring Data JPA repositories → `52` JPA entities.
- **Major `/api/v1` API Groups:**
  - `/auth` & `/workspaces` — Registration, login, token refresh, RBAC workspace switching.
  - `/orders` & `/intake` — Order CRUD, manual/CSV/WhatsApp intake, draft validation & approval.
  - `/ocr` & `/ai` — Screenshot OCR extraction & Qwen3-VL conversation analysis.
  - `/intelligence` & `/customers` — Customer 360 profiles, behavioural events, co-purchase graph.
  - `/risk`, `/interventions` & `/nbie` — Four-Pillar RTO assessment, PIN performance, NBIE recommendations & rescue tracking.
  - `/calling` & `/calling/webhooks` — Sessions, sync, configuration, Business Action Queue, signed provider callbacks.
  - `/integrations` — Shopify & WooCommerce store connections and webhooks.
  - `/dev/voice-lab` & `/dev/pstn-pilot` — `@Profile("!prod")` `ADMIN`-only developer testing endpoints.
- **Flyway Migrations (`V1`–`V16`):** `V1`–`V11` establish core commerce, Customer Intelligence (`V4`), core calling (`V5`), NBIE (`V6`), Unified Intake (`V7`), OCR (`V8`), Qwen AI (`V9`), Canonical Validation (`V10`), and RTO V2 / NBIE Rescue (`V11`). `V12`–`V16` add calling dispatch evidence (`V12`), `call_dispatches` outbox (`V13`), `call_business_actions` (`V14`), `opt_out_scope` & `merchant_timezone` (`V15`), and `auto_confirm_order_on_yes=FALSE` default (`V16`).

---

## 🛡 Security & Reliability Engineering

| Mechanism | Implementation | Protection Provided |
|---|---|---|
| **Stateless JWT & Refresh Cookies** | `JJWT 0.12.6`, BCrypt-10, SHA-256 rotated `HttpOnly` cookies | Protects API sessions and password storage |
| **Tenant Isolation & RBAC** | `TenantContextHolder`, `merchantId` JPA scoping, `@PreAuthorize` | Prevents cross-merchant data leakage |
| **Webhook Signature Verification** | `WebhookSignatureVerifier`, `CallingWebhookController` | HMAC-SHA256 over raw body + timestamp + strict Jackson deserialization |
| **Bounded Rate Limiting** | `AuthRateLimitFilter` (`60/min`), `CallingWebhookRateLimitFilter` (`600/min`) | Protects auth & `permitAll` webhooks with `10,000`-key bounded eviction |
| **Fail-Closed Prod Guard** | `CallingProdSecurityGuard` (`@Profile("prod")`) | Refuses startup with placeholder secrets or enabled dev flags |
| **Idempotency & Outbox** | `call_dispatches` lease tokens, `webhook_event_id`, `Order.version` | Prevents duplicate calls, replay mutations, and lost updates |
| **DND & Opt-Out Compliance** | `CallingDndPolicy`, `OptOutScope` (`VOICE_ONLY` / `ALL_CHANNELS`) | Enforces merchant-timezone quiet hours and cross-channel DNC |

---

## 🧪 Testing & Verification

All automated suites were executed after the calling-agent merge on `main` (`31e5790`, **31 December 2026**):

| Component | Command | Result | Scope & Honest Disclosures |
|---|---|---|---|
| **Spring Boot Backend** | `cd server && mvn clean test` | **392 passed, 0 failed, 0 errors, 1 skipped** | `PostgresTestcontainersIntegrationTest` skipped (Docker unavailable). 8 native PG suites aborted in `@BeforeAll` (`NORTHSTAR_TEST_PG_URL` unset). |
| **Voice Service** | `node --test --test-concurrency=1 --experimental-test-coverage <offline>` | **100 passed, 0 failed, 0 skipped (`94.28%` line cov)** | Excludes 3 live-network/WebRTC suites (`real-webrtc-livekit.test.js`, `phase3c2-r1-live-audio-pipeline.test.js`, `phase4d4-r1-inbound-audio-recovery.test.js`). |
| **OCR Service** | `cd ocr-service && pytest -q` | **8 passed, 0 failed** | Executed on CPU with `PP-OCRv5` models (`61.01s`). |
| **AI Service** | `cd ai-service && pytest -q` | **5 passed, 0 failed** | Executed with `Qwen/Qwen3-VL-2B-Instruct` `nf4_4bit` (`278.74s`). |
| **Frontend Build** | `npm ci && npm run build` | **Build successful (`2,403` modules, `38.14s`)** | No frontend unit/E2E suite configured; interactive Chrome DevTools blocked (`DevToolsActivePort` `ENOENT`). |
| **Live Stack E2E** | `e2e_verify.py` (`:8080` + `:3104`) | **10/10 HTTP checks passed** | Verified auth, COD intake, customer graph, RTO V2, NBIE, calling enrollment, idempotent sync, security (`401`/`404`), and fail-closed Voice Lab. |

---

## 📊 Implementation Status

| Feature | Status | Verification / Notes |
|---|---|---|
| **Backend Core** | **Verified** | `392` passing tests + live `:8080` API verification |
| **Customer Intelligence** | **Verified** | Customer 360, 7 segments, co-purchase graph live-connected |
| **RTO Engine V2** | **Verified** | 4-pillar deterministic scoring + reason codes verified |
| **NBIE** | **Verified** | Rules, consent/DND, rescue UI (`InterventionsPage.jsx`) verified |
| **AI Calling Agent** | **Verified in `DRY_RUN`** | Enrollment, outbox, dialogue, Business Action Queue, security verified |
| **AI Service (`Qwen3-VL-2B`)** | **Verified** | `5/5` pytest passing (`nf4_4bit`) |
| **OCR Service (`PP-OCRv5`)** | **Verified** | `8/8` pytest passing |
| **Live PSTN Calling** | **Blocked** | Pending `LIVEKIT_*`, `LIVEKIT_SIP_TRUNK_ID_VOBIZ`, `CALLING_SIP_CALLER_ID`, `SARVAM_API_KEY`, Vobiz DLT/KYC, Egress storage |
| **Native PostgreSQL Verification** | **Partial** | `V1`–`V16` verified on H2 PG mode; live PG/Docker unavailable locally |
| **Analytics Frontend** | **Mock-Backed** | `AnalyticsPage.jsx` uses `useOrdexaStore` mock arrays |
| **Financial Intelligence Frontend** | **Mock-Backed** | `FinancialIntelligencePage.jsx` uses `useOrdexaStore` mock arrays |
| **NDR Recovery Frontend** | **Mock-Backed** | `NdrRecoveryPage.jsx` uses `useOrdexaStore` mock arrays |
| **Live Shopify / WooCommerce** | **Blocked** | Adapters unit-tested; live store credentials unavailable |
| **Meta WhatsApp Cloud API** | **Not Implemented** | `WhatsAppRescueService` operates in local sandbox mode |

---

## 🚀 Installation & Development Guide

### Prerequisites
- **Java:** JDK `17` or `21` LTS & Maven `3.9+`
- **Node.js:** `24.x` & `npm`
- **Python:** `3.12+` (NVIDIA CUDA 12.6 GPU with `>=6 GB` VRAM recommended for 4-bit `ai-service`)
- **Database:** PostgreSQL `16+` / Supabase (or `test` profile H2 for local evaluation)

### 1. Clone & Configure Environment
```powershell
git clone https://github.com/meliorism01/Northstar.git
cd Northstar
Copy-Item .env.example .env
# Populate JWT_SECRET (>= 32 chars), CALLING_WEBHOOK_SECRET (>= 32 chars),
# CALLING_EVIDENCE_SECRET (distinct, >= 32 chars), and PostgreSQL credentials.
```

### 2. Start All Services Locally
```powershell
# 1. OCR Microservice (port 8091)
cd ocr-service
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8091

# 2. AI Microservice (port 8092)
cd ai-service
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8092

# 3. Voice Service (port 3104, DRY_RUN default)
cd voice-service
npm ci
npm start

# 4. Spring Boot Backend (port 8080)
cd server
mvn spring-boot:run

# 5. React Frontend (port 5173)
npm ci
npm run dev
```

### 3. Run Automated Test Suites
```powershell
cd server; mvn clean test
cd voice-service; npm test
cd ocr-service; .\.venv\Scripts\python.exe -m pytest -q
cd ai-service; .\.venv\Scripts\python.exe -m pytest -q
npm run build
```

---

## 📁 Project Structure

<details>
<summary><strong>Click to expand NORTHSTAR repository architecture</strong></summary>

```text
Northstar/
├── server/                                # Spring Boot 3.4.3 modular monolith (port 8080)
│   ├── src/main/java/com/ordexa/
│   │   ├── ai/                            # Qwen3-VL client, conversation reconstruction & validation
│   │   ├── auth/ & tenant/ & membership/  # JWT, RBAC, rate limiting, merchant isolation
│   │   ├── calling/                       # Enrollment, DispatchOutbox, BusinessActionService, VoiceLab, PstnPilot
│   │   ├── customer/                      # Customer profiles & Customer Intelligence Graph
│   │   ├── intake/ & integration/         # Unified adapters (Manual, CSV, WhatsApp, Shopify, WooCommerce)
│   │   ├── intervention/                  # NBIE rule engine, consent/DND feasibility & WhatsApp sandbox
│   │   ├── ocr/                           # OCR integration & document persistence
│   │   ├── order/                         # Canonical order lifecycle & optimistic locking
│   │   └── risk/                          # RTO_ENGINE_V2 four-pillar scoring & PIN calibration
│   └── src/main/resources/db/migration/   # Flyway migrations V1–V16
├── voice-service/                         # Node.js 24 voice gateway & LiveKit/Sarvam worker (port 3104)
├── ocr-service/                           # Python FastAPI PP-OCRv5 microservice (port 8091)
├── ai-service/                            # Python FastAPI Qwen3-VL-2B-Instruct microservice (port 8092)
├── src/                                   # React 18 + Vite 6 merchant console (port 5173)
├── deploy/telephony/                      # LiveKit SIP & Vobiz trunk deployment templates
├── audit/                                 # Pre-merge, calling-agent & post-merge verification reports
├── docs/                                  # Knowledge Base, runbooks & documentation changelog
└── .github/workflows/calling-ci.yml       # Offline CI pipeline (Node 24, Java 21 + PG 16, Vite + Secret Scan)
```

</details>

---

## 🗺 Roadmap & Future Development

1. **Native PostgreSQL 16/17 CI & RLS Verification:** Execute the 8 native `*PostgresTest` suites against PostgreSQL 16/17 and enable PostgreSQL Row-Level Security policies.
2. **Replace Mock-Backed Frontend Modules:** Wire `AnalyticsPage.jsx`, `FinancialIntelligencePage.jsx`, `NdrRecoveryPage.jsx`, `DashboardPage.jsx` (`capsuleSeries`), and `SettingsPage.jsx` local preferences to backend APIs.
3. **Live PSTN Calling Activation:** Provision LiveKit Cloud, Vobiz DLT/KYC & SIP trunk, `SARVAM_API_KEY`, and LiveKit Egress recording storage, followed by supervised pilot verification.
4. **Live Channel Activations:** Implement Meta WhatsApp Cloud API client and verify live Shopify/WooCommerce merchant synchronization.
5. **Production Infrastructure Hardening:** Migrate per-JVM rate limiters to distributed Redis, migrate `voice-service` SQLite ledger for multi-replica scaling, and add automated frontend E2E tests.

---

## 👥 Team & Contribution

Based on verified repository commit history (`git shortlog -sn --no-merges HEAD`) — see [CONTRIBUTORS.md](CONTRIBUTORS.md) for full details:

- **Manik Mehra (`meliorism01`)** — Project development and integration (Core NORTHSTAR / ORDEXA architecture, Unified Order Intake, `PP-OCRv5` & `Qwen3-VL-2B` pipelines, Customer Intelligence Graph, `RTO_ENGINE_V2`, `NBIE`, and system integration).
- **Kanav Sharma (`Kanav-prog`)** — AI Calling Agent architecture and development (`feat/northstar-ai-calling-agent`, `47` commits: durable dispatch outbox, Sarvam/OpenAI/LiveKit voice runtime, outcome authorization, Business Action Queue, security hardening, and Voice Lab).

### Contributing
1. Fork [meliorism01/Northstar](https://github.com/meliorism01/Northstar) and create a feature branch from `main`.
2. Keep `CALLING_PROVIDER=SANDBOX` and `CALLING_DISPATCH_MODE=DRY_RUN` in all automated tests; never commit `.env`, API keys, or model weights.
3. Run `cd server && mvn clean test`, `cd voice-service && npm test`, and `npm run build` before opening a pull request.

---

<div align="center">

**NORTHSTAR** · *Navigate Commerce with Clarity* · [Complete Project Knowledge Base](docs/NORTHSTAR_COMPLETE_PROJECT_KNOWLEDGE_BASE.md) · [Documentation Changelog](docs/NORTHSTAR_DOCUMENTATION_CHANGELOG.md)

</div>
