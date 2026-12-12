# ORDEXA

**Intelligent Order Management. Explainable RTO Intelligence. Automated Rescue.**

![Java 17/21](https://img.shields.io/badge/Java-17%20%7C%2021-ED8B00?style=flat-square&logo=openjdk&logoColor=white)
![Spring Boot 3.4.3](https://img.shields.io/badge/Spring_Boot-3.4.3-6DB33F?style=flat-square&logo=springboot&logoColor=white)
![React 18.3](https://img.shields.io/badge/React-18.3-61DAFB?style=flat-square&logo=react&logoColor=black)
![PostgreSQL / Supabase](https://img.shields.io/badge/PostgreSQL_16-Supabase-3ECF8E?style=flat-square&logo=supabase&logoColor=white)
![Qwen3-VL-2B](https://img.shields.io/badge/AI-Qwen3--VL--2B--Instruct-5C6BC0?style=flat-square)
![Flyway V1-V11](https://img.shields.io/badge/Flyway-V1--V11_Validated-CC0200?style=flat-square)

ORDEXA is a multi-tenant e-commerce order intelligence and Return-to-Origin (RTO) prevention platform built for Indian D2C brands, Cash-on-Delivery (COD) merchants, dropshippers, and WhatsApp/social-commerce sellers. It unifies fragmented order intake channels—including unstructured WhatsApp chat screenshots, CSV batches, manual entries, Shopify, and WooCommerce—into a deterministic validation pipeline, a Customer Intelligence Graph, an explainable Four-Pillar RTO Risk Engine (`LOW` / `MEDIUM` / `HIGH`), and a policy-governed Next-Best-Intervention Engine (NBIE).

> **Verification & Operational Status:** Core backend modules (`88` automated Spring Boot tests), React 18 frontend build, local OCR microservice, and local `Qwen/Qwen3-VL-2B-Instruct` 4-bit GPU inference (`5/5` `pytest` suite on NVIDIA RTX 4050) are implemented and verified. Outbound telephony, WhatsApp Business messaging, and external courier webhooks operate in **SANDBOX / DRY_RUN** mode by default until live production credentials and DLT/KYC approvals are provisioned.

---

## Table of Contents

1. [Problem Statement & Architectural Philosophy](#1-problem-statement--architectural-philosophy)
2. [Core Capabilities & Implementation Matrix](#2-core-capabilities--implementation-matrix)
3. [Verified Technology Stack & AI Models](#3-verified-technology-stack--ai-models)
4. [System Architecture](#4-system-architecture)
5. [End-to-End Intelligence Pipeline](#5-end-to-end-intelligence-pipeline)
6. [Deep-Dive Engineering Layers](#6-deep-dive-engineering-layers)
7. [Repository Structure](#7-repository-structure)
8. [Local Setup & Installation](#8-local-setup--installation)
9. [Environment Variables Reference](#9-environment-variables-reference)
10. [REST API Surface (`/api/v1`)](#10-rest-api-surface-apiv1)
11. [Testing & Verification](#11-testing--verification)
12. [Security, Privacy & Multi-Tenant Isolation](#12-security-privacy--multi-tenant-isolation)
13. [Development Roadmap](#13-development-roadmap)

---

## 1. Problem Statement & Architectural Philosophy

Indian D2C and social-commerce merchants suffer severe margin erosion from avoidable COD Return-to-Origin (RTO) failures driven by:
- **Fragmented Order Channels:** Orders arrive across Shopify, WooCommerce, spreadsheets, and informal Hinglish/Hindi WhatsApp chat screenshots.
- **Incomplete Indian Addresses:** Missing landmarks, flat numbers, or unverified 6-digit PIN codes cause last-mile courier exceptions.
- **Unconfirmed COD Intent:** Impulse COD orders and unanswered verification attempts create pre-dispatch uncertainty.
- **Opaque "Black-Box" Scoring:** Arbitrary AI risk percentages or aggressive order auto-cancellations destroy legitimate revenue.

**ORDEXA's Engineering Principles:**
1. **Single Canonical Pipeline:** Every channel normalizes into one canonical candidate schema before persistence.
2. **Strict AI Authority Boundary:** Vision-Language AI (`Qwen3-VL-2B-Instruct`) extracts conversational intents, chronological modifications, and entities—it **never** assigns RTO risk scores, overwrites verified customer records, or bypasses merchant review.
3. **Deterministic Risk vs. Proportionate Rescue:** The Four-Pillar RTO Engine measures and explains risk (`0–100`), while NBIE recommends the lightest proportionate pre-dispatch intervention (`COD_CONFIRMATION`, `ADDRESS_CLARIFICATION`, `OPTIONAL_PARTIAL_ADVANCE`, `HUMAN_REVIEW`, or `NO_INTERVENTION`).

---

## 2. Core Capabilities & Implementation Matrix

| Capability | Status | Implementation Details |
|---|---|---|
| **Multi-Tenant Auth & RBAC** | Implemented & Verified | BCrypt-10 passwords, workspace-scoped JWTs (`JJWT 0.12.6`), rotated SHA-256 `HttpOnly` refresh cookies, 5 roles (`OWNER`, `ADMIN`, `MANAGER`, `OPERATOR`, `VIEWER`). |
| **Unified Order Intake** | Implemented & Verified | Shared `OrderSourceAdapter` contract across Manual, CSV (reusable mapping profiles), WhatsApp Screenshots, Shopify OAuth/GraphQL/HMAC webhooks, and WooCommerce REST v3. |
| **Vision OCR Microservice** | Implemented & Verified | Independent Python FastAPI microservice (`ocr-service`, port `8091`) with CLAHE/denoise/sharpen preprocessing, bounding boxes, reading order, and confidence flags. |
| **Qwen3-VL Conversation Intelligence** | Implemented & Verified | Independent Python FastAPI microservice (`ai-service`, port `8092`) running `Qwen/Qwen3-VL-2B-Instruct` (`nf4_4bit` / `fp16` / `cpu_fp32`), 23 intent categories, 8 lifecycle states, and contradiction tracking. |
| **Phase 2 Canonical Data Validation** | Implemented & Verified | 7 deterministic domain validators (`Customer`, `Address`, `Product`, `Order`, `Payment`, `DuplicateDetection`, `CrossFieldConsistency`), field-level provenance, and correction audit history (`V10`). |
| **Customer Intelligence Graph** | Implemented & Verified | Merchant-scoped Customer 360 profiles, 7 deterministic behavioral segments, SKU co-purchase analytics, and interactive `CUSTOMER`–`ORDER`–`PRODUCT`–`SEGMENT` graph (`V4`). |
| **Phase 4 Advanced RTO Risk Engine** | Implemented & Verified | Deterministic 4-pillar scoring (`RTO_ENGINE_V2`), `LOW (0–24)` / `MEDIUM (25–54)` / `HIGH (55–100)`, persistent assessment history, normalized courier outcomes, PIN sample thresholds, and calibration (`V11`). |
| **Phase 5 NBIE Rescue Engine** | Implemented & Verified | Deterministic rule evaluation (`NBIE_RULESET_V1`), consent & TRAI DND enforcement, multi-language WhatsApp rescue (`en`/`hi`/`hinglish` in sandbox), and closed-loop attribution (`V6`, `V11`). |
| **AI Calling Agent & Voice Gateway** | Sandbox / Activation Pending | Spring Boot calling scheduler (`V5`) + Node.js LiveKit/Sarvam worker (`voice-service`, port `3104`); defaults to `SANDBOX` & `DRY_RUN` pending live SIP/DLT activation. |
| **Marketplace Connectors (Amazon/Flipkart)** | Planned Adapter Stub | `FutureMarketplaceAdapter` contract registered; live marketplace API sync deferred. |

---

## 3. Verified Technology Stack & AI Models

### Frontend (`/src`)
- **Framework & Build:** React `18.3.1`, Vite `6.0+`, React Router `6.28.0` (route-level `React.lazy` code splitting + vendor chunking)
- **State & Styling:** Zustand `5.0.2`, Tailwind CSS `3.4.17`, Framer Motion `11.15.0`, Recharts `2.15.0`, Lucide React `0.468.0`

### Backend (`/server`)
- **Core Runtime:** Java `17` / `21` LTS, Spring Boot `3.4.3`, Maven Wrapper (`3.9.9`)
- **Security & Data:** Spring Security (stateless JWT + method RBAC), `io.jsonwebtoken:jjwt` `0.12.6`, Spring Data JPA / Hibernate (`ddl-auto=validate`), HikariCP, Flyway (`V1`–`V11`), PostgreSQL JDBC
- **API & Testing:** Springdoc OpenAPI `2.8.5`, JUnit 5, Spring MockMvc, H2 (PostgreSQL mode), Testcontainers `1.20.5`

### Database & Object Storage
- **Primary Database:** PostgreSQL `16` / Supabase PostgreSQL (`flyway_schema_history` managed)
- **Private Screenshot Storage:** `SupabaseAndLocalPrivateStorageService` supporting private Supabase Storage buckets or merchant-isolated local storage streamed via short-lived HMAC-signed URLs (never public URLs)

### AI, OCR & Voice Models

| Service | Model / Engine | Purpose | Runtime & Config | License |
|---|---|---|---|---|
| `ai-service` (Python 3.12, FastAPI, port `8092`) | `Qwen/Qwen3-VL-2B-Instruct` | Multi-turn EN/HI/Hinglish buyer-seller conversation understanding, 23-intent classification, quantity/address modification resolution, schema-constrained JSON | PyTorch `2.6+` (`cu126`), Transformers `>=4.57`, BitsAndBytes `nf4_4bit` (~`1.73 GB` peak VRAM on RTX 4050 6GB) with `fp16` & `cpu_fp32` fallback | Apache-2.0 (`ai-service/THIRD_PARTY_LICENSES.md`) |
| `ocr-service` (Python 3.12, FastAPI, port `8091`) | `PP-OCRv5_mobile_det` / `PP-OCRv5_server_det` + `en_PP-OCRv5_mobile_rec` & `devanagari_PP-OCRv5_mobile_rec` | Text detection, bounding-box extraction, and English/Hindi/Devanagari recognition on chat screenshots | OpenCV headless preprocessing (CLAHE, bilateral denoise, unsharp mask, Laplacian blur score), persistent worker pool | Apache-2.0 (`ocr-service/THIRD_PARTY_LICENSES.md`) |
| `voice-service` (Node.js, port `3104`) | LiveKit Agents `1.2.6` + Sarvam AI TTS / Silero VAD / OpenAI `gpt-4o-mini` | Automated multilingual COD confirmation & address clarification voice sessions | Stateless worker; guarded by `CALLING_PROVIDER=SANDBOX` & `CALLING_DISPATCH_MODE=DRY_RUN` | MIT / Third-party notices (`voice-service/LICENSE.third-party.txt`) |

---

## 4. System Architecture

```mermaid
flowchart TD
    subgraph Client["Merchant Console (React 18 + Vite)"]
        UI["Routes: Dashboard, Order Intake, Orders, Customer Graph, Interventions, Rescue Centre, Calling"]
    end

    subgraph Backend["ORDEXA Modular Monolith (Spring Boot 3.4.3 · Port 8080)"]
        SEC["SecurityFilterChain · JWT + Refresh Cookie + Rate Limit + TenantContext"]
        INTAKE["Unified Order Intake · Adapters + Normalization + Draft Staging"]
        OCR_INT["OCR Integration · OcrProcessingService"]
        AI_INT["AI Integration · ConversationReconstruction + ContextBuilder + AiOutputValidation"]
        CANON_VAL["Phase 2 Canonical Validation Engine · 7 Domain Validators + Provenance"]
        INGEST["CanonicalOrderIngestionService"]
        CIG["Customer Intelligence Graph · 7 Behavioral Segments + RFM"]
        RTO["Phase 4 Four-Pillar RTO Engine · Assessment History + Calibration + Courier/PIN"]
        NBIE["Phase 5 NBIE Rescue Engine · Rules + Policy + WhatsApp + Rescue Analytics"]
        CALL["AI Calling Module · Scheduler + TRAI DND Policy"]
    end

    subgraph Microservices["Independent Inference & Voice Services"]
        OCR_SVC["ocr-service (FastAPI · Port 8091)\nPP-OCRv5 Det + EN/Devanagari Rec"]
        AI_SVC["ai-service (FastAPI · Port 8092)\nQwen/Qwen3-VL-2B-Instruct (NF4 4-bit)"]
        VOICE_SVC["voice-service (Node.js · Port 3104)\nLiveKit + Sarvam AI (DRY_RUN)"]
    end

    subgraph Data["Persistence & Private Storage"]
        PG[("Supabase / PostgreSQL 16\nFlyway Migrations V1–V11")]
        OBJ[("Private Screenshot Storage\nHMAC-Signed Access")]
    end

    UI -->|"HTTPS REST + Bearer JWT"| SEC
    SEC --> INTAKE & OCR_INT & AI_INT & CANON_VAL & CIG & RTO & NBIE & CALL
    INTAKE --> OBJ
    OCR_INT -->|"Multipart HTTP"| OCR_SVC
    AI_INT -->|"JSON HTTP"| AI_SVC
    CALL -->|"HMAC Signed HTTP (SANDBOX/DRY_RUN)"| VOICE_SVC
    AI_INT --> CANON_VAL
    INTAKE --> CANON_VAL
    CANON_VAL -->|"Merchant Approval"| INGEST
    INGEST --> CIG & RTO
    RTO --> NBIE
    NBIE --> CALL
    INGEST & CIG & RTO & NBIE & CANON_VAL & AI_INT & OCR_INT --> PG
```

---

## 5. End-to-End Intelligence Pipeline

```mermaid
flowchart TD
    SRC["Order Sources\n(WhatsApp Screenshots, CSV, Manual, Shopify, WooCommerce)"] --> INTAKE["Unified Order Intake Layer"]
    INTAKE -->|"Screenshots"| OCR["OCR Extraction (ocr-service)\nText Regions + Bounding Boxes + Confidence"]
    OCR --> RECON["Conversation Reconstruction\nChronological Timeline + Speaker Attribution"]
    RECON --> QWEN["Qwen3-VL-2B-Instruct (ai-service)\n23 Intents + Modifications + Contradictions JSON"]
    QWEN --> AIVAL["AiOutputValidationService\nEnum, Confidence, Message Ownership & Seller-Claim Guards"]
    AIVAL --> MAP["Canonical Order Draft Mapping"]
    INTAKE -->|"Structured Channels"| MAP
    MAP --> CVAL["Phase 2 Canonical Data Validation Engine\nCustomer · Address · Product · Order · Payment · Dedup · Consistency"]
    CVAL -->|"Merchant Review & Approval"| CANON["Canonical Customer & Order Persistence"]
    CANON --> GRAPH["Customer Intelligence Graph\nBehavioral Events & 7 Segments"]
    CANON --> P4["Four-Pillar RTO Risk Engine (RTO_ENGINE_V2)\nBehaviour · Order · Calling · Historical/PIN"]
    GRAPH --> P4
    P4 --> BAND["Deterministic Risk Classification\nLOW (0–24) · MEDIUM (25–54) · HIGH (55–100)"]
    BAND --> NBIE["NBIE Intelligent Rescue Engine\nReason-Matched Intervention + Consent/DND Check"]
    NBIE --> EXEC["Sandbox Execution\nWhatsApp (EN/HI/Hinglish) & AI Voice Call"]
    EXEC --> COURIER["Normalized Courier Outcomes\n(DELIVERED, NDR_RAISED, CUSTOMER_REFUSED, RTO_DELIVERED)"]
    COURIER --> CLOSED["Closed-Loop Rescue Attribution & PIN Calibration"]
```

---

## 6. Deep-Dive Engineering Layers

### 6.1 OCR Text Extraction (`ocr-service` & `com.ordexa.ocr`)
- Validates MIME magic bytes, image dimensions (`100x80` to `4096px`), and file size (`<= 8 MB`).
- Applies non-destructive OpenCV preprocessing (upscaling small mobile captures, bilateral denoising, CLAHE contrast enhancement, unsharp masking, and Laplacian variance blur scoring) without overwriting original evidence.
- Preserves spatial bounding boxes, reading sequence, language hints, and `requiresReview` flags in `ocr_documents` (`V8`).

### 6.2 Qwen3-VL Conversation Intelligence (`ai-service` & `com.ordexa.ai`)
- `ConversationReconstructionService` orders OCR regions into buyer/seller turns (marking uncertain visual alignment as `UNKNOWN` rather than fabricating speaker identity).
- `ConversationContextBuilder` assembles strictly merchant-scoped customer history, active orders, and policies.
- `PersistentQwenAiEngine` loads `Qwen/Qwen3-VL-2B-Instruct` once at startup (`nf4_4bit` via `bitsandbytes` on CUDA, `use_kernels=False` for Windows compatibility).
- `AiOutputValidationService` independently classifies responses into `ACCEPTED`, `ACCEPTED_WITH_WARNINGS`, `NEEDS_REVIEW`, `REJECTED`, or `FAILED`—preventing seller statements from becoming `CUSTOMER_CONFIRMED` and blocking self-verified `ADDRESS_UPDATE` or `CANCELLATION_INTENT` mutations (`V9`).

### 6.3 Phase 2 Canonical Data Validation (`com.ordexa.intake.validation`)
- Separates extraction confidence from deterministic format validity (`DETERMINISTICALLY_VALIDATED`), external postal lookup (`EXTERNALLY_VERIFIED` via extensible `PincodeLookupProvider`), and human review (`MERCHANT_APPROVED`).
- Keeps payment preference, payment method, and settlement status separate (`COD_ENQUIRY` never becomes `PAID`).
- Persists `canonical_validation_records` and `draft_field_correction_history` (`V10`).

### 6.4 Phase 4 Four-Pillar RTO Risk Engine (`com.ordexa.risk`)
- **Pillar 1 (Customer Behaviour):** Prior deliveries, cancellations, and verified courier RTO/refusal events (`ACTUAL_COURIER_RTO_HISTORY`)—generic cancellations are never conflated with RTO.
- **Pillar 2 (Order Characteristics):** COD vs. prepaid, merchant-configurable `highTicketCodThreshold` & `codConfirmThreshold`, and address landmark completeness.
- **Pillar 3 (Calling & Communication):** AI voice call confirmation, denial, or cancellation request (unanswered calls are never treated as buyer refusal).
- **Pillar 4 (Historical & PIN Intelligence):** Historical voice confirmation reliability and sample-thresholded `PinCodePerformance` (`INSUFFICIENT_DATA` until `minHistoricalSampleSize` is met).
- Produces deterministic `0–100` scores (`LOW: 0–24`, `MEDIUM: 25–54`, `HIGH: 55–100`) stored immutably in `rto_risk_assessments` (`V11`).

### 6.5 Phase 5 NBIE Intelligent Rescue Engine (`com.ordexa.intervention`)
- Maps risk reason codes to bounded pre-dispatch actions (`COD_CONFIRMATION`, `ADDRESS_CLARIFICATION`, `OPTIONAL_PARTIAL_ADVANCE`, `HUMAN_REVIEW`, `NO_INTERVENTION`). NBIE never approves, declines, or cancels an order directly.
- Enforces `InterventionCustomerConsent` (`GRANTED` required; `UNKNOWN` is not permission), TRAI DND windows, contact caps, and cooldowns.
- Supports English, Hindi, and Hinglish WhatsApp rescue templates (`WhatsAppRescueService`, sandbox mode) and tracks closed-loop `RescueEffectivenessRecord` outcomes with qualified non-causal attribution disclaimers.

---

## 7. Repository Structure

```text
ordexa/
├── ai-service/                      # Python FastAPI Qwen3-VL-2B-Instruct microservice (port 8092)
│   ├── app/                         # config.py, engine.py, main.py, prompt_builder.py, schemas.py
│   ├── scripts/                     # download_model.py, benchmark_qwen.py, evaluate_qwen.py
│   ├── tests/                       # test_ai_service.py, eval_dataset.py (100 synthetic cases)
│   ├── Dockerfile                   # Non-root container image (weights mounted externally)
│   ├── requirements.txt             # Transformers, Accelerate, BitsAndBytes, FastAPI, Pytest
│   └── THIRD_PARTY_LICENSES.md      # Apache-2.0 model & dependency notices
├── ocr-service/                     # Python FastAPI PP-OCRv5 Vision OCR microservice (port 8091)
│   ├── app/                         # config.py, engine.py, main.py, preprocessing.py, schemas.py
│   ├── scripts/                     # Model bootstrap & benchmark utilities
│   ├── tests/                       # test_ocr_service.py
│   ├── Dockerfile                   # Container build for OCR service
│   ├── requirements.txt             # PaddleOCR, OpenCV-headless, Pillow, FastAPI
│   └── THIRD_PARTY_LICENSES.md      # Apache-2.0 notices
├── voice-service/                   # Node.js stateless AI voice gateway (port 3104, DRY_RUN default)
│   ├── profiles/                    # northstar-cod-verify agent profile
│   └── src/                         # server.js, livekit-worker.js, DND/HMAC helpers
├── server/                          # Spring Boot 3.4.3 modular monolith backend (port 8080)
│   ├── src/main/java/com/ordexa/    # ai, auth, calling, common, config, customer, health,
│   │                                # intake, integration, intervention, membership, merchant,
│   │                                # ocr, order, risk, store, tenant, user
│   ├── src/main/resources/          # application*.yml & Flyway migrations V1..V11
│   ├── src/test/java/com/ordexa/    # 88 unit, security, & end-to-end MockMvc/Testcontainers tests
│   ├── Dockerfile                   # Multi-stage Java 21 container build
│   └── pom.xml                      # Maven manifest
├── src/                             # React 18 + Vite 6 + Tailwind CSS merchant console (port 5173)
│   ├── components/                  # Shared UI primitives, auth guards, communication sandbox
│   ├── layouts/                     # AppShell.jsx
│   ├── pages/                       # Lazy-loaded route modules (Intake, Orders, Rescue, Graph, etc.)
│   ├── services/api/                # apiClient.js, intakeApi.js, ocrApi.js, aiApi.js, riskNbieApi.js
│   └── store/                       # useAuthStore.js, useOrdexaStore.js
├── docs/                            # Architecture, evaluation, audit, and test reports
├── docker-compose.yml               # Local PostgreSQL 16 + backend container orchestration
├── .env.example                     # Sanitized environment configuration template
├── package.json                     # Frontend dependencies & build scripts
└── vite.config.js                   # Dev proxy (/api -> 8080) & Rollup vendor chunking
```

---

## 8. Local Setup & Installation

### Prerequisites
- **Java:** JDK `17` or `21` LTS
- **Node.js:** `20+` and `npm`
- **Python:** `3.12+` (NVIDIA CUDA 12.6 GPU with `>= 6 GB` VRAM recommended for 4-bit `ai-service`; CPU fallback supported)
- **Database:** PostgreSQL `16+` or a Supabase PostgreSQL project

### 1. Environment Configuration
```powershell
Copy-Item .env.example .env
# Populate JWT_SECRET (>= 32 chars) and your PostgreSQL or Supabase credentials in .env
```

### 2. OCR Microservice (`port 8091`)
```powershell
cd ocr-service
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8091
```

### 3. Qwen3-VL AI Microservice (`port 8092`)
```powershell
cd ai-service
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
# Optional for NVIDIA CUDA GPUs on Windows:
.\.venv\Scripts\python.exe -m pip install --force-reinstall --no-deps torch torchvision --index-url https://download.pytorch.org/whl/cu126

# Download Qwen/Qwen3-VL-2B-Instruct weights (~3.97 GB) into git-ignored ./models
$env:HF_HUB_DISABLE_XET = "1"
.\.venv\Scripts\python.exe scripts\download_model.py

.\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8092
```

### 4. Spring Boot Backend (`port 8080`)
```powershell
cd server
.\mvnw.cmd spring-boot:run
```

### 5. React Frontend (`port 5173`)
```powershell
npm install
npm run dev
```

### Health-Check Verification
- Backend JDBC Health: `GET http://127.0.0.1:8080/api/v1/health`
- OCR Service Health: `GET http://127.0.0.1:8091/health`
- Qwen AI Service Health: `GET http://127.0.0.1:8092/health`

---

## 9. Environment Variables Reference

| Group | Variable | Required | Example / Default | Purpose |
|---|---|---|---|---|
| **Database** | `SPRING_PROFILES_ACTIVE` | Yes | `local` / `supabase` | Active Spring profile |
| **Database** | `SPRING_DATASOURCE_URL` | Optional | `jdbc:postgresql://...` | Explicit JDBC URL override |
| **Database** | `SUPABASE_DB_HOST` / `SUPABASE_DB_PASSWORD` | When `supabase` | `aws-0-region.pooler.supabase.com` | Supabase Session Pooler host & secret |
| **Security** | `JWT_SECRET` | Yes (Prod) | `<min-32-char-secret>` | HMAC-SHA256 JWT signing key |
| **Security** | `CORS_ALLOWED_ORIGINS` | Yes | `http://localhost:5173` | Permitted browser origins |
| **Storage** | `INTAKE_STORAGE_MODE` | No | `PRIVATE_LOCAL` / `SUPABASE` | Screenshot object storage backend |
| **Integrations** | `INTEGRATION_ENCRYPTION_SECRET` | Yes (Prod) | `<aes-256-master-secret>` | Encrypts store OAuth/API credentials |
| **OCR** | `ORDEXA_OCR_BASE_URL` | No | `http://127.0.0.1:8091` | OCR microservice base URL |
| **OCR** | `ORDEXA_OCR_MODEL_PROFILE` | No | `mobile_v5` | `mobile_v5` / `server_v5` |
| **AI (Qwen)** | `ORDEXA_AI_BASE_URL` | No | `http://127.0.0.1:8092` | Qwen AI microservice base URL |
| **AI (Qwen)** | `ORDEXA_AI_QUANTIZATION_MODE` | No | `auto` | `auto` / `nf4_4bit` / `fp16` / `bf16` / `cpu_fp32` |
| **AI (Qwen)** | `ORDEXA_AI_MAX_NEW_TOKENS` | No | `640` | Token budget for structured JSON generation |
| **Calling** | `CALLING_PROVIDER` | No | `SANDBOX` | Keep `SANDBOX` to prevent live PSTN calls |
| **Voice** | `CALLING_DISPATCH_MODE` | No | `DRY_RUN` | Keep `DRY_RUN` in development |

See [`.env.example`](.env.example) for the complete list.

---

## 10. REST API Surface (`/api/v1`)

| Domain | Controller | Key Endpoints |
|---|---|---|
| **Health** | `HealthController` | `GET /api/v1/health`, `GET /api/v1/health/envelope` |
| **Auth & Workspaces** | `AuthController`, `UserController`, `MerchantWorkspaceController` | `POST /api/v1/auth/register`, `/login`, `/refresh`, `/logout`, `/select-workspace`, `GET /api/v1/users/me`, `GET/POST /api/v1/merchants/{id}/members` |
| **Unified Intake** | `OrderIntakeController` | `GET /api/v1/intake/overview`, `POST /api/v1/intake/manual`, `POST /api/v1/intake/csv/upload`, `POST /api/v1/intake/whatsapp/screenshots` |
| **Canonical Validation** | `OrderIntakeController` | `POST /api/v1/intake/drafts/{draftId}/validate`, `GET .../validation`, `PATCH .../fields`, `POST .../approve`, `POST .../reject`, `POST .../clarification`, `GET .../history` |
| **Store Integrations** | `StoreIntegrationsController` | Shopify OAuth/callback/sync/HMAC webhooks & WooCommerce connection/webhooks under `/api/v1/integrations/**` |
| **Vision OCR** | `OcrDocumentController` | `POST /api/v1/ocr/documents`, `GET /api/v1/ocr/documents/{id}`, `GET .../result`, `POST .../retry`, `GET /api/v1/ocr/health` |
| **Qwen AI Intelligence** | `AiIntelligenceController` | `POST /api/v1/ai/conversations/{id}/analyze`, `GET .../analysis`, `GET .../intents`, `PATCH /api/v1/ai/intents/{id}`, `POST /api/v1/ai/analyses/{id}/review`, `GET /api/v1/ai/health` |
| **Orders & Customers** | `OrderController`, `CustomerController` | `GET/POST /api/v1/orders`, `PATCH /api/v1/orders/{id}`, `POST .../status`, `GET /api/v1/customers`, `GET /api/v1/customers/{id}/orders` |
| **Customer Intelligence** | `CustomerIntelligenceController` | `GET /api/v1/intelligence/overview`, `/graph`, `/customers/{id}`, `/segments`, `/products`, `/products/co-purchases` |
| **RTO Risk Engine** | `RtoRiskController` | `GET /api/v1/risk/orders/{orderId}`, `POST .../assess`, `GET .../history`, `GET /api/v1/risk/analytics`, `GET/PUT .../configuration`, `GET .../calibration`, `POST .../courier-events`, `GET .../pincodes/{pinCode}` |
| **NBIE Rescue Engine** | `InterventionController`, `NbieRescueController` | `POST /api/v1/nbie/orders/{orderId}/recommend`, `GET /api/v1/nbie/interventions`, `POST .../approve`, `POST .../reject`, `POST .../execute`, `POST /api/v1/nbie/whatsapp/send`, `POST .../outcomes/{orderId}`, `GET .../analytics`, `GET/PUT .../policies` |
| **AI Calling** | `CallingController`, `CallingWebhookController` | `GET /api/v1/calling/overview`, `/sessions`, `POST /api/v1/calling/sync-cod-orders`, `POST /api/v1/calling/webhooks/provider` |

---

## 11. Testing & Verification

```powershell
# 1. Spring Boot Backend Unit, Security & End-to-End Pipeline Suite (88 tests)
cd server
.\mvnw.cmd test -B

# 2. Frontend Production Bundle Verification
npm run build

# 3. OCR Microservice Test Suite
cd ocr-service
.\.venv\Scripts\python.exe -m pytest tests/test_ocr_service.py -v

# 4. Qwen3-VL AI Microservice Unit & Live GPU Evaluation Suite
cd ai-service
$env:ORDEXA_AI_LOCAL_FILES_ONLY = "true"
.\.venv\Scripts\python.exe -m pytest tests/test_ai_service.py -v
```

- **Docker Note:** `PostgresTestcontainersIntegrationTest` requires a running Docker daemon and is automatically skipped when Docker is absent.
- **GPU Note:** `test_live_qwen3_vl_evaluation_dataset` runs automatically when `Qwen/Qwen3-VL-2B-Instruct` weights are present in `ai-service/models/`.

---

## 12. Security, Privacy & Multi-Tenant Isolation

- **Zero Cross-Tenant Leakage:** Every entity, repository query, AI context assembly, storage path, and REST controller derives `merchantId` strictly from the authenticated `TenantContext` JWT—never from client-supplied payloads.
- **Hardened HTTP & Session Security:** Short-lived in-memory access tokens, rotated SHA-256 hashed `HttpOnly` refresh cookies with replay revocation, auth endpoint rate limiting (`AuthRateLimitFilter`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and `Permissions-Policy`.
- **Private Evidence Handling:** Customer chat screenshots are never exposed via public bucket URLs; viewing requires short-lived HMAC-signed streaming tokens. Model weights, `.venv` directories, and `.env` secrets are excluded from Git.
- **Communication Compliance:** Outbound interventions enforce explicit customer consent (`GRANTED`), TRAI DND hours, per-order/24h contact caps, and `SANDBOX` / `DRY_RUN` defaults.

---

## 13. Development Roadmap

- **Implemented:** Multi-Tenant Auth & RBAC (`V1`–`V2`), Orders & Customers (`V3`), Customer Intelligence Graph (`V4`), AI Calling Backend & Dashboard (`V5`), NBIE Core (`V6`), Unified Order Intake Foundation (`V7`), Vision OCR Microservice (`V8`), Qwen3-VL AI Intelligence Layer (`V9`), Phase 2 Canonical Data Validation Engine (`V10`), Phase 4 Advanced RTO Risk Engine & Phase 5 NBIE Rescue Workflows (`V11`).
- **In Progress / Production Activation Pending:** Live SIP trunk & DLT/KYC activation for `voice-service`, live Meta WhatsApp Business Cloud API credentials, live courier webhook credentials (Delhivery/Shiprocket), and live Supabase production cutover verification.
- **Planned:** External postal `PincodeLookupProvider` integration, Amazon/Flipkart marketplace adapters, and a separate post-NBIE Final Order Decision Engine.
