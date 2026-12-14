# ORDEXA — Complete End-to-End Frontend-to-RTO Testing Guide

> **Scope & Accuracy Notice:** Every route, tab, button label, API endpoint, Python microservice contract, database table, and RTO risk formula in this document is derived directly from the inspected ORDEXA codebase. Where a feature runs in `SANDBOX` / `DRY_RUN` mode or uses a local frontend store (e.g., the top half of `RescueCentrePage.jsx`), it is explicitly marked as simulated/mocked rather than live.

---

## Quick Manual Execution Order (TL;DR)

1. **Start Services (Phase 1):** Start `ocr-service` (`:8091`), `ai-service` (`:8092`), Spring Boot `server` (`:8080`), and React/Vite frontend (`:5173`). Verify `/api/v1/health`, `ocr-service/ready`, and `ai-service/ready`.
2. **Authenticate (Phase 2.1):** Open `http://localhost:5173/login` (or `/register`), sign in, and select/verify your merchant workspace.
3. **Intake & OCR (Phase 2.2–2.5):** Go to **Order Intake** (`/app/intake`). Test **Manual Order Entry**, **CSV Batch Import**, and **WhatsApp Screenshots & Drafts** (upload screenshot → inspect OCR regions & confidence).
4. **Qwen AI Intelligence (Phase 3):** Inside the selected WhatsApp conversation on `/app/intake`, click **Analyze Conversation**, inspect reconstructed bubbles, intents, entities, contradictions, and warnings, then click **Approve & Sync to Order Draft**.
5. **Canonical Data Validation (Phase 4):** On the synced draft in `/app/intake`, inspect field provenance and status (`VALID` / `NEEDS_REVIEW` / `INCOMPLETE` / `INVALID`), click **Save & Validate Edits**, then **Approve & Create Order**.
6. **Customer Intelligence Graph (Phase 5):** Go to **Customer Graph** (`/app/graph`), select the customer, and inspect `Behavior`, `Segments`, `Products`, and the `Customer 360` modal.
7. **RTO Risk Engine (Phase 6):** Go to **Orders** (`/app/orders`), open the Order Detail Drawer, click **Re-assess Risk**, and verify the `0–100` score, `HIGH`/`MEDIUM`/`LOW` band, 4 pillars, reason codes, and `dataCoverage`. Run the 10 test scenarios.
8. **NBIE Rescue & AI Calling (Phase 7):** In the Order Detail Drawer click **Evaluate NBIE**, then go to **Interventions** (`/app/interventions`) to **Approve action** → **Execute intervention** → **Record outcome**. Test **AI Calling** (`/app/calling`) with **Sync Eligible COD Orders** and outcome simulation (`SANDBOX` / `DRY_RUN`), and verify persisted queues in **Rescue Centre** (`/app/rescue`).

---

## PHASE 1: Environment Setup

### 1.1 Services Architecture & Ports

| Service | Tech Stack | Port | Purpose | Required? |
|---|---|---:|---|---|
| **Supabase PostgreSQL** | Managed PostgreSQL + Flyway | `5432` / `6543` | Canonical DB (`ddl-auto: validate`, migrations `V1`–`V11`) | **Yes** |
| **OCR Microservice** | Python FastAPI (`ocr-service`) | `8091` | Image preprocessing + text/bounding-box extraction | **Yes** (for WhatsApp screenshots) |
| **Qwen AI Microservice** | Python FastAPI (`ai-service`, `Qwen/Qwen3-VL-2B-Instruct`) | `8092` | Conversation understanding, multi-intent & entity extraction | **Yes** (for AI analysis) |
| **Spring Boot Backend** | Java 21, Spring Boot 3.4.3 (`server`) | `8080` | REST APIs, JWT auth, tenant isolation, Intake/Validation/RTO/NBIE | **Yes** |
| **React Frontend** | React 18, Vite, Tailwind, Zustand | `5173` | Merchant UI (`vite.config.js` proxies `/api` → `http://127.0.0.1:8080`) | **Yes** |
| **Voice Service** | Node.js (`voice-service`) | `3001` | Telephony/LiveKit worker (`DRY_RUN` in local/sandbox) | Optional (only for voice-service webhook tests) |

### 1.2 Required Environment Variables & Database Configuration

Ensure a root `.env` (not committed to Git) or shell environment variables provide:

```env
# Database (Supabase PostgreSQL)
DB_URL=jdbc:postgresql://<supabase-host>:5432/postgres?sslmode=require
DB_USERNAME=<db-user>
DB_PASSWORD=<db-password>

# Spring Security / JWT (minimum 32 bytes)
JWT_SECRET=<your-private-32-plus-byte-secret>
SPRING_PROFILES_ACTIVE=local

# Python Microservice Bridges
ORDEXA_OCR_ENABLED=true
ORDEXA_OCR_BASE_URL=http://127.0.0.1:8091
ORDEXA_AI_ENABLED=true
ORDEXA_AI_BASE_URL=http://127.0.0.1:8092

# Calling Safety Guardrails (NEVER set live in test environments)
ORDEXA_CALLING_PROVIDER=SANDBOX
CALLING_DISPATCH_MODE=DRY_RUN
```

> **Note:** Flyway runs automatically on Spring Boot startup (`spring.flyway.enabled=true`) up to `V11__phase4_rto_and_phase5_nbie_rescue.sql`, and Hibernate runs with `ddl-auto: validate`.

### 1.3 Startup Commands (Windows PowerShell)

Open four separate terminals in `c:\Users\MANIK MEHRA\ordexa`:

**Terminal 1 — OCR Microservice (`:8091`):**
```powershell
cd ocr-service
.\.venv\Scripts\Activate.ps1
uvicorn app.main:app --host 127.0.0.1 --port 8091
```

**Terminal 2 — Qwen AI Microservice (`:8092`):**
```powershell
cd ai-service
.\.venv\Scripts\Activate.ps1
uvicorn app.main:app --host 127.0.0.1 --port 8092
```
*(First startup loads `Qwen/Qwen3-VL-2B-Instruct` from `ai-service/models` using `auto` quantization — `nf4_4bit` on CUDA or CPU fallback.)*

**Terminal 3 — Spring Boot Backend (`:8080`):**
```powershell
cd server
mvn spring-boot:run
```

**Terminal 4 — React Vite Frontend (`:5173`):**
```powershell
npm run dev
```

### 1.4 Health & Connectivity Verification

Run these checks before touching the UI:

```powershell
# 1. Spring Boot health + Flyway/DB check
curl.exe -s http://127.0.0.1:8080/api/v1/health

# 2. OCR microservice health & readiness
curl.exe -s http://127.0.0.1:8091/health
curl.exe -s http://127.0.0.1:8091/ready

# 3. Qwen AI microservice health & readiness
curl.exe -s http://127.0.0.1:8092/health
curl.exe -s http://127.0.0.1:8092/ready

# 4. Frontend proxy connectivity (Vite -> Spring Boot)
curl.exe -s http://127.0.0.1:5173/api/v1/health
```

**Expected:**
- All `/health` and `/ready` endpoints return HTTP `200` with `status: "UP"` / `"ready": true`.
- `http://127.0.0.1:5173/api/v1/health` returns the same payload as `8080`, confirming the Vite `/api` proxy in `vite.config.js` is working.

---

## PHASE 2: Frontend Order Intake

### 2.1 Login & Workspace Selection

1. Open `http://localhost:5173/login` (or `/register` to create a new merchant workspace).
2. Enter valid credentials and click **Sign In** (`POST /api/v1/auth/login`).
3. If the account belongs to multiple merchants, select a workspace on `/workspaces` (`POST /api/v1/auth/select-workspace`).
4. **Verify:** JWT is stored by `apiClient.js`, and navigating to `/app/dashboard` loads merchant-scoped KPIs (`GET /api/v1/orders`).

### 2.2 Navigating to Order Intake

Click **Order Intake** in the sidebar to open `/app/intake` (`OrderIntakePage.jsx`).
You will see 4 workspace tabs:
- **Intake Overview & Sources** (`DASHBOARD`)
- **Manual Order Entry** (`MANUAL`)
- **CSV Batch Import** (`CSV`)
- **WhatsApp Screenshots & Drafts** (`WHATSAPP`)

### 2.3 Manual Order Entry

1. Switch to **Manual Order Entry**.
2. Choose **New Customer** or **Existing Customer**.
3. Fill in Customer Name, Phone, Email, Shipping Address, City, State, PIN Code, Landmark, Payment Method (`COD` or `PREPAID`), and Line Items (`+ Add item` for multiple items).
4. Submit via either:
   - **Save as Draft** (`POST /api/v1/intake/manual` with `createDirectly=false`) — creates an `OrderDraft` for review.
   - **Create Order Immediately** (`POST /api/v1/intake/manual` with `createDirectly=true`) — runs validation and creates a canonical `Order`.
5. **Verify:** Toast confirmation appears, and the new order/draft appears in **Intake Overview & Sources** or `/app/orders`.

### 2.4 CSV & Store-Based Order Intake

- **CSV Batch Import tab (`/app/intake`):**
  1. Click **Download sample CSV** if needed, then upload a `.csv` file (`POST /api/v1/intake/csv/upload`).
  2. Map CSV columns and click **Save Mapping & Preview** (`POST /api/v1/intake/csv/{jobId}/mapping` + `GET /api/v1/intake/csv/{jobId}/preview`).
  3. Click **Execute Import** (`POST /api/v1/intake/csv/{jobId}/process`).
  4. Inspect any row-level errors (`GET /api/v1/intake/csv/{jobId}/errors`).
- **Store Integrations (`/app/integrations`):**
  1. Navigate to `/app/integrations` (`IntegrationsPage.jsx`).
  2. Connect **Shopify** (`CUSTOM_APP` or `OAUTH` mode via `/api/v1/integrations/shopify/*`) or **WooCommerce** (`/api/v1/integrations/woocommerce/connect`), then click **Sync** (`POST /api/v1/integrations/{platform}/sync`).
  3. *(Note: Live Shopify/WooCommerce sync requires real external store credentials; without them, webhook payloads can still be tested against `/api/v1/integrations/shopify/webhooks/orders` or `/woocommerce/webhooks/orders`.)*

### 2.5 WhatsApp Screenshot Upload & OCR Extraction

1. Switch to **WhatsApp Screenshots & Drafts** on `/app/intake`.
2. Enter an optional Conversation Label, select one or more WhatsApp chat screenshot images (`.png`/`.jpg`/`.webp`), and submit (`POST /api/v1/intake/whatsapp/screenshots`).
3. **Backend + Python OCR Flow:**
   - Spring Boot stores the image, creates an `OcrDocument` (`ocr_documents`) + `WhatsAppConversation` + `OrderDraft`, and calls `ocr-service` `POST http://127.0.0.1:8091/extract`.
   - `ocr-service` runs image preprocessing (validation, orientation, resizing, contrast/sharpening) and text detection/recognition, returning text regions with `boundingBox` (`x, y, width, height`), `confidence`, `sequence`, `overallConfidence`, and `requiresReview`.
4. **Inspecting OCR Output in UI:**
   - Select the document in the **OCR Extraction Inspector** (`GET /api/v1/ocr/documents/{documentId}/result`).
   - Verify extracted text lines, bounding boxes, per-line confidence, overall confidence, and `requiresReview` flag.
   - If OCR failed or `ocr-service` was down during upload, start `ocr-service` and click **Retry OCR** (`POST /api/v1/ocr/documents/{documentId}/retry`).

---

## PHASE 3: AI Conversation Intelligence

### 3.1 Triggering Qwen3-VL Analysis

1. In **WhatsApp Screenshots & Drafts** (`/app/intake`), select the conversation linked to your uploaded screenshot(s).
2. Click **Analyze Conversation** (or **Re-run Qwen3-VL Analysis** if already run).
3. **API & Microservice Flow:**
   - Frontend calls `POST /api/v1/ai/conversations/{conversationId}/analyze`.
   - Spring Boot (`ConversationReconstructionService` + `ConversationContextBuilder`) orders OCR regions into probable message bubbles (`UNKNOWN` speaker if visual alignment is ambiguous — never fabricated) and calls `ai-service` `POST http://127.0.0.1:8092/analyze`.
   - `ai-service` runs `Qwen/Qwen3-VL-2B-Instruct` and returns structured JSON containing intents, extracted entities, corrections, contradictions, evidence quotes, and confidence.
   - Spring Boot (`AiOutputValidationService` + `IntentLifecycleService`) validates schema/evidence and persists records into `ai_conversation_analyses`, `ai_conversation_messages`, and `ai_extracted_intents`.

### 3.2 Inspecting AI Results & Warnings

In the AI Intelligence panel, verify:
- **Reconstructed Conversation:** Ordered message bubbles with preserved OCR text, sequence, and speaker attribution (`CUSTOMER`, `SELLER`, or `UNKNOWN`).
- **Detected Intents (23 categories):** e.g., `ORDER_INTENT`, `PRODUCT_SELECTION`, `QUANTITY_UPDATE`, `VARIANT_UPDATE`, `ADDRESS_UPDATE`, `COD_ENQUIRY`, `ORDER_CONFIRMATION`, `CANCELLATION_INTENT`.
- **Intent Lifecycle Actions:** Each intent shows status (`DETECTED`, `MERCHANT_REVIEW_REQUIRED`, `VERIFIED`, `REJECTED`, `SUPERSEDED`). You can individually verify or reject an intent (`PATCH /api/v1/ai/intents/{intentId}`).
- **Extracted Entities & Evidence:** Customer name, phone, address, PIN code, products, quantities, payment preference, plus exact `evidence` text spans and `sourceMessageIds`.
- **Corrections & Contradictions:** Verify that quantity/address updates (e.g. `"2 shirts"` → `"Actually make it 3"`) show the latest proposed value (`3`) while preserving previous values in change history, and flag unresolved contradictions or cancellation requests in `reviewWarnings`.

### 3.3 Merchant Review & Approval

AI output **never** bypasses merchant review into trusted canonical orders automatically:
- Click **Mark Follow-up** (`FOLLOW_UP_MARKED`) if customer clarification is needed.
- Click **Reject AI Output** (`REJECTED`) if extraction is unusable.
- Click **Approve & Sync to Order Draft** (`POST /api/v1/ai/analyses/{analysisId}/review` with `decision=APPROVED, syncToDraft=true`) to map validated AI fields into the `OrderDraft`.

> **Live vs Mocked Distinction:** When `ORDEXA_AI_ENABLED=true` and `ai-service` is running on `:8092`, inference is **100% live** on `Qwen/Qwen3-VL-2B-Instruct`. Always verify `GET /api/v1/ai/health` and check `modelVersion` / latency in the analysis panel to confirm live inference rather than a fallback/error state.

---

## PHASE 4: Canonical Data Validation

Once AI output is synced to an `OrderDraft` (or a draft is created via Manual/CSV intake):

1. Open the draft in `/app/intake` (`GET /api/v1/intake/whatsapp/drafts/{id}`).
2. **Verify Field-Level Provenance:** Each field (`customerName`, `phone`, `shippingAddress`, `pinCode`, `paymentMethod`, `items`, `totalAmount`) tracks its provenance (`AI_EXTRACTED`, `OCR`, `MANUAL`, `MERCHANT_EDITED`) in `field_provenances`.
3. **Trigger Validation:** Edit any missing/incorrect field and click **Save & Validate Edits** (`PATCH /api/v1/intake/whatsapp/drafts/{id}` + `POST /api/v1/intake/drafts/{draftId}/validate`).
4. **Inspect Validation Statuses (`validation_results`):**
   - `VALID`: All required canonical fields (phone format, 6-digit Indian PIN, address specificity, items, total) pass deterministic checks.
   - `INCOMPLETE`: Required fields (e.g. PIN code or street address) are missing.
   - `INVALID`: Format/consistency failure (e.g. invalid phone/PIN or negative/mismatched total).
   - `NEEDS_REVIEW`: Duplicate customer/order candidate detected, low-confidence OCR/AI field, or conflicting AI intent (`CANCELLATION_INTENT`, unresolved contradiction).
5. **Merchant Resolution:**
   - Click **Request Clarification** (`POST /api/v1/intake/whatsapp/drafts/{id}/clarification`) if buyer input is needed.
   - Click **Reject Draft** (`POST /api/v1/intake/whatsapp/drafts/{id}/reject`) to discard.
   - Click **Approve & Create Order** (`POST /api/v1/intake/whatsapp/drafts/{id}/approve`) to promote the draft into canonical `customers`, `orders`, and `order_items` tables.

---

## PHASE 5: Customer Intelligence Graph

1. Navigate to **Customer Graph** (`/app/graph`, `CustomerGraphPage.jsx`).
2. **Overview KPIs:** Verify top cards load from `GET /api/v1/intelligence/overview` (`Total Customers`, `New Customers`, `Repeat Customers`, `High-Value Customers`, `Average Customer LTV`, `Repeat Purchase Rate`, `Cancellation Rate`).
3. **Directory & Selection:** Search or paginate the left customer directory (`GET /api/v1/intelligence/customers`) and click a customer.
4. **Constellation Graph & Detail Tabs:**
   - Switch layers: `Full Constellation`, `Orders & Products`, `Segments Crown` (`GET /api/v1/intelligence/customers/{customerId}/graph`).
   - Inspect right-hand tabs: `Behavior`, `Segments`, `Products`, `Node Info`.
   - Open the **Customer 360** modal to inspect `Purchase & Payment Summary`, `Segment Explanations`, `Product Preferences`, and `Purchase Timeline` (`GET /api/v1/intelligence/customers/{customerId}/timeline`).
5. **Verify Tenant Isolation:** Log in as a second merchant in another browser/incognito session and confirm `GET /api/v1/intelligence/customers` and `/customers/{id}` never return customers from Merchant A (enforced via `merchantId` from JWT principal).

---

## PHASE 6: RTO Risk Engine

### 6.1 Exact Backend Scoring Model (`RTO_ENGINE_V2`)

`RtoRiskAssessmentService` combines `RtoRiskScoringService` (4 pillars) with Phase 4 merchant thresholds, courier RTO history, and PIN-code intelligence:

- **Final Score:** Clamped integer `0–100`:
  $$\text{finalScore} = \text{clamp}\big(0,\ 100,\ \text{behavioural} + \text{order} + \text{callingOutcome} + \text{historical}\big)$$
- **Default Risk Band Thresholds** (`MerchantRiskConfiguration`):
  - **LOW:** `0 – 24` (`lowBandMaxScore = 24`)
  - **MEDIUM:** `25 – 54` (`mediumBandMaxScore = 54`)
  - **HIGH:** `55 – 100` (`> mediumBandMaxScore`)
- **Configurable Merchant Thresholds:**
  - `highTicketCodThreshold` default: `INR 2,500.00`
  - `codConfirmThreshold` default: `INR 1,000.00`
  - `minHistoricalSampleSize` default: `5` (if `customerOrders.size() < 5`, `dataCoverage = "LIMITED_HISTORY"`, else `"SUFFICIENT"`)

#### Exact Pillar Point Deltas & Reason Codes

| Pillar | Condition | Reason Code | Points |
|---|---|---|---:|
| **BEHAVIOURAL** | Prior cancelled orders `>= 2` | `REPEATED_COD_REFUSAL` | `+45` |
| **BEHAVIOURAL** | Prior cancelled orders `== 1` | `PRIOR_DELIVERY_EXCEPTION` | `+24` |
| **BEHAVIOURAL** | `totalOrders <= 1` AND `deliveredCount == 0` AND `COD` | `NEW_CUSTOMER` | `+12` |
| **BEHAVIOURAL** | `deliveredCount >= 2` AND `cancelledCount == 0` | `VERIFIED_RETURNING_BUYER` | `-25` |
| **BEHAVIOURAL** | Verified courier RTO/refusal events on prior orders | `ACTUAL_COURIER_RTO_HISTORY` | `+15 × count` (cap `+25`) |
| **ORDER** | Address `< 16` chars OR lacks detail markers (`near`, `flat`, `house`, `sector`, `road`, `street`, `nagar`, `block`, or len `>= 28`) | `ADDRESS_INCOMPLETE` | `+30` |
| **ORDER** | `COD` AND not call-confirmed AND `CREATED` AND `totalAmount >= 1000` | `CONFIRMATION_PENDING` | `+22` |
| **ORDER** | `COD` AND `totalAmount >= 2500` | `HIGH_VALUE_ORDER` | `+28` |
| **ORDER** | `COD` AND `cfg.highTicketCodThreshold <= totalAmount < 2500` | `MERCHANT_HIGH_TICKET_COD` | `+12` |
| **ORDER** | `PREPAID` order | `PREPAID_ORDER_DISCOUNT` | `-30` |
| **CALLING_OUTCOME** | Call outcome `CONFIRMED` | `CALL_CONFIRMED_INTENT` | `-18` |
| **CALLING_OUTCOME** | Call outcome `REJECTED` | `CALL_DENIED_ORDER` | `+55` |
| **CALLING_OUTCOME** | Call outcome `CANCELLATION_REQUESTED` | `CALL_CANCELLATION_INTENT` | `+40` |
| **CALLING_OUTCOME** | Call outcome `INVALID_NUMBER` | `CALL_INVALID_PHONE_NUMBER` | `+35` |
| **CALLING_OUTCOME** | Call outcome `HUMAN_ESCALATION` or `UNCERTAIN` | `CALL_REQUIRES_HUMAN_FOLLOWUP` | `+12` |
| **CALLING_OUTCOME** | `NO_ANSWER` / `BUSY` with exhausted attempts | `REPEATED_UNANSWERED_CALLS` | `+15` |
| **CALLING_OUTCOME** | `NO_ANSWER` / `BUSY` (retries left) or `CALL_FAILED` | `*_NEUTRAL` | `0` |
| **HISTORICAL_PIN** | PIN has `SUFFICIENT` coverage AND `rtoRate >= 0.30` | `HIGH_RTO_PINCODE` | `+15` |

### 6.2 Triggering & Inspecting Risk in Frontend

1. Navigate to **Orders** (`/app/orders`, `OrdersPage.jsx`) and click any order row to open the **Order Detail Drawer**.
2. Locate **Backend RTO Risk Assessment (`RTO_ENGINE_V2`)**.
3. Click **Re-assess Risk** (`POST /api/v1/risk/orders/{orderId}/assess`).
4. Verify: Score (`0–100`), Band (`HIGH` / `MEDIUM` / `LOW`), Pillar breakdown, Reason codes, `dataCoverage` (`LIMITED_HISTORY` vs `SUFFICIENT`), and Assessment History (`GET /api/v1/risk/orders/{orderId}/history`).

### 6.3 Ten Realistic End-to-End Test Scenarios

| # | Scenario | Input Data | Frontend Actions | Expected Processing & Score Math | Expected Band | DB & Log Verification |
|---:|---|---|---|---|---|---|
| **1** | **New customer, high-value COD** | New customer, `COD`, `INR 3,200`, full address (`House 14, Sector 62, Noida 201301`) | Create via `/app/intake` → Approve → `/app/orders` → **Re-assess Risk** | `NEW_CUSTOMER (+12)` + `CONFIRMATION_PENDING (+22)` + `HIGH_VALUE_ORDER (+28)` = **`62`**; `LIMITED_HISTORY` | **`HIGH`** (`>= 55`) | `rto_risk_assessments`: `risk_score=62`, `risk_band='HIGH'`, `data_coverage='LIMITED_HISTORY'` |
| **2** | **Repeat customer, successful deliveries** | Existing customer with `>= 2` `DELIVERED` orders, `0` cancellations, `COD`, `INR 850`, full address | Create order → `/app/orders` → **Re-assess Risk** | `VERIFIED_RETURNING_BUYER (-25)` + `0` order penalties → clamped to **`0`** | **`LOW`** (`<= 24`) | `rto_risk_assessments`: `risk_score=0`, `risk_band='LOW'`, reason `VERIFIED_RETURNING_BUYER` |
| **3** | **Customer with previous RTO history** | Customer with `1` prior `CANCELLED` order + `1` courier `RTO_DELIVERED` event, `COD`, `INR 1,200`, full address | Ingest courier event (`POST /api/v1/risk/courier-events`) on prior order → create new order → **Re-assess Risk** | `PRIOR_DELIVERY_EXCEPTION (+24)` + `ACTUAL_COURIER_RTO_HISTORY (+15)` + `CONFIRMATION_PENDING (+22)` = **`61`** | **`HIGH`** (`>= 55`) | `courier_events` has `RTO_DELIVERED`; `rto_risk_assessments` includes `ACTUAL_COURIER_RTO_HISTORY` |
| **4** | **Incomplete address** | New customer, `COD`, `INR 600`, address `"Delhi"` (5 chars, no landmark) | Create order → `/app/orders` → **Re-assess Risk** | `NEW_CUSTOMER (+12)` + `ADDRESS_INCOMPLETE (+30)` = **`42`** (if `>= 1000` COD, `+22` → `64` `HIGH`) | **`MEDIUM`** (`42`) | `rto_risk_assessments`: `reason` contains `ADDRESS_INCOMPLETE (+30)` |
| **5** | **Unconfirmed COD order** | Returning customer (1 prior delivered, so neither `NEW_CUSTOMER` nor `VERIFIED_RETURNING_BUYER`), `COD`, `INR 1,500`, full address, no confirmed call | Create order → `/app/orders` → **Re-assess Risk** | `CONFIRMATION_PENDING (+22)` + optional `MERCHANT_HIGH_TICKET_COD (+12)` if merchant threshold lowered | **`LOW`** (`22`) or **`MEDIUM`** (`34`) | `rto_risk_assessments`: `CONFIRMATION_PENDING (+22)` present |
| **6** | **Customer correcting quantity (WhatsApp)** | Screenshot: `"2 black shirts"` then `"Actually make it 3"` (`INR 900` each = `2,700` COD) | Upload screenshot → **Analyze Conversation** → verify `qty=3` in AI panel → **Approve & Sync** → **Approve & Create Order** → **Re-assess Risk** | Qwen extracts `qty=3`, `total=2700`; `NEW_CUSTOMER (+12)` + `CONFIRMATION_PENDING (+22)` + `HIGH_VALUE_ORDER (+28)` = **`62`** | **`HIGH`** (`>= 55`) | `ai_extracted_intents` has `QUANTITY_UPDATE`; `order_items.quantity = 3`; `orders.total_amount = 2700` |
| **7** | **Customer requesting cancellation** | Screenshot or AI Call with `"Cancel my order"` (`CANCELLATION_REQUESTED`) | On `/app/intake` AI flags `CANCELLATION_INTENT` (`NEEDS_REVIEW`). Or on `/app/calling` click **Simulate Cancellation** → **Re-assess Risk** on order | Calling outcome `CALL_CANCELLATION_INTENT (+40)` + `NEW_CUSTOMER (+12)` + `CONFIRMATION_PENDING (+22)` = **`74`** | **`HIGH`** (`>= 55`) | `call_sessions.final_outcome='CANCELLATION_REQUESTED'`; `rto_risk_assessments` has `CALL_CANCELLATION_INTENT` |
| **8** | **Low-confidence OCR extraction** | Blurry/cropped WhatsApp screenshot (`overallConfidence < threshold`) | Upload screenshot → inspect **OCR Extraction Inspector** (`requiresReview = true`) | Draft flagged `NEEDS_REVIEW` in canonical validation; merchant must manually verify/edit before order creation | Blocked until reviewed | `ocr_documents.requires_review = true`; `order_drafts.status = 'NEEDS_REVIEW'` |
| **9** | **Customer with insufficient historical data** | Brand-new customer (`1` order, `< minHistoricalSampleSize` of `5`), `PREPAID`, `INR 1,500`, full address | Create order → `/app/orders` → **Re-assess Risk** | `PREPAID_ORDER_DISCOUNT (-30)` → clamped to **`0`**; `dataCoverage = "LIMITED_HISTORY"` | **`LOW`** (`0`) | `rto_risk_assessments`: `data_coverage='LIMITED_HISTORY'`, `risk_score=0` |
| **10** | **Order with actual courier delivery/RTO events** | Prior order with `DELIVERED` vs `RTO_INITIATED`/`CUSTOMER_REFUSED` courier events on same PIN (`>= 30%` PIN RTO across `>= minSample` orders) | `POST /api/v1/risk/courier-events` → **Re-assess Risk** on new order for same customer/PIN | `ACTUAL_COURIER_RTO_HISTORY (+15..25)` and/or `HIGH_RTO_PINCODE (+15)` added dynamically | **`MEDIUM`** or **`HIGH`** | `courier_events` & `pin_code_performances` updated; `rto_risk_assessments` logs `HIGH_RTO_PINCODE` |

---

## PHASE 7: NBIE Rescue Engine & AI Calling

### 7.1 NBIE Evaluation & Approval Workflow

> **Authority Boundary:** NBIE recommends interventions only (`COD_CONFIRMATION`, `ADDRESS_CLARIFICATION`, `HUMAN_REVIEW`, `OPTIONAL_PARTIAL_ADVANCE`, `NO_INTERVENTION`). It never auto-approves or cancels orders.

1. In `/app/orders` Order Detail Drawer, click **Evaluate NBIE** (`POST /api/v1/nbie/orders/{orderId}/recommend`), OR go to **Interventions** (`/app/interventions`) and click **Evaluate Order** (`POST /api/v1/interventions/orders/{orderId}/evaluate`).
2. In **Interventions** (`/app/interventions`, `InterventionsPage.jsx`):
   - Browse queue tabs: `Active Queue`, `Awaiting Action Approval`, `Awaiting Execution / Outcome`, `Recently Completed`, `All History`.
   - Click a row to open the detail drawer (`Evidence Snapshot`, `Approvals`, `Executions`, `Outcomes`, `Audit`).
   - Click **Approve action** (`POST /api/v1/interventions/items/{itemId}/approve` or `/api/v1/nbie/interventions/{id}/approve`).
   - Click **Execute intervention** (`POST /api/v1/interventions/items/{itemId}/execute` or `/api/v1/nbie/interventions/{id}/execute`).
   - Click **Record outcome** (`POST /api/v1/interventions/items/{itemId}/outcomes` or `/api/v1/nbie/outcomes/{orderId}`) and choose an outcome (e.g., `CUSTOMER_CONFIRMED_INTENT`, `ADDRESS_DETAILS_PROVIDED`, `NO_ANSWER_INCONCLUSIVE`).

### 7.2 WhatsApp Rescue (`sandbox_mode = true`)

- `WhatsAppRescueService` persists outbound rescue prompts in `whatsapp_rescue_messages` with `sandbox_mode = true` (no live Meta WhatsApp Cloud API transmission).
- Test via `POST /api/v1/nbie/whatsapp/send` and simulate a buyer reply via `POST /api/v1/nbie/whatsapp/{messageId}/respond`.

### 7.3 AI Calling Agent (`SANDBOX` / `DRY_RUN`)

1. Navigate to **Calling Intelligence** (`/app/calling`, `CallingIntelligencePage.jsx`).
2. Click **Sync Eligible COD Orders** (`POST /api/v1/calling/sync-eligible-orders`).
3. Click any session row to open the session drawer (`Transcript`, `Attempts`, `Timeline` tabs).
4. **Simulated Outcome Controls** (no real PSTN call is placed when `ORDEXA_CALLING_PROVIDER=SANDBOX` and `CALLING_DISPATCH_MODE=DRY_RUN`):
   - **Simulate Confirmed** → updates `call_sessions.final_outcome = 'CONFIRMED'` (`CALL_CONFIRMED_INTENT -18` on next RTO re-assessment).
   - **Simulate Rejected** → `REJECTED` (`+55`).
   - **Simulate No Answer** → `NO_ANSWER` (`0` while retries remain; `+15` when `attemptCount >= maxAttempts`).
   - **Simulate Cancellation** → `CANCELLATION_REQUESTED` (`+40`).
   - **Simulate Escalation** → `HUMAN_ESCALATION` (`+12`).
   - Also test **Retry**, **Escalate**, and **Stop Calls** buttons (`/retry`, `/escalate`, `/stop`).

### 7.4 Rescue Centre (`/app/rescue`) — Important Distinction

- **Top Section (`useOrdexaStore` + `CommunicationSandbox`):** **MOCKED / SIMULATED** local client-side Zustand state for UI demonstration (`Approve`, `Manifest`, `Override`, `Hold`). Does **not** persist to PostgreSQL.
- **Bottom Section (`Live Backend RTO Risk & NBIE Rescue Queue`):** **LIVE** backend integration (`Refresh Live Queue`) fetching `/api/v1/risk/analytics`, `/api/v1/risk/calibration`, `/api/v1/nbie/interventions`, and `/api/v1/nbie/analytics`.

---

## PHASE 8: Final Verification Report

| Feature | Status | Frontend Route / Page | Button / Action | Backend API Endpoint | Python Service | Database Table / Entity | Expected Result | How to Verify Success |
|---|---|---|---|---|---|---|---|---|
| **Auth & Workspace Isolation** | `IMPLEMENTED AND LIVE-VERIFIED` | `/login`, `/register`, `/workspaces` | `Sign In`, `Create Workspace` | `POST /api/v1/auth/login`, `/register`, `/select-workspace` | None | `users`, `merchants`, `merchant_memberships` | JWT issued scoped to active `merchant_id` | HTTP `200` + `/api/v1/users/me` matches selected merchant |
| **Manual & CSV Order Intake** | `IMPLEMENTED AND LIVE-VERIFIED` | `/app/intake` (`Manual Order Entry`, `CSV Batch Import`) | `Save as Draft`, `Create Order Immediately`, `Execute Import` | `POST /api/v1/intake/manual`, `/csv/upload`, `/csv/{jobId}/process` | None | `intake_jobs`, `order_drafts`, `orders`, `order_items` | Orders/drafts created and scoped to merchant | Row appears in `/app/orders` and `orders` table |
| **Shopify & WooCommerce Connectors** | `PARTIALLY IMPLEMENTED` *(needs live store keys)* | `/app/integrations` | `Connect`, `Sync`, `Disconnect` | `/api/v1/integrations/shopify/*`, `/woocommerce/*` | None | `store_connections` | Stores connected; sync imports orders when credentials valid | `GET /api/v1/integrations/shopify/stores` returns connection |
| **WhatsApp Screenshot Upload & OCR** | `IMPLEMENTED BUT NOT LIVE-VERIFIED` *(requires `:8091` running)* | `/app/intake` (`WhatsApp Screenshots & Drafts`) | Upload screenshot, `Retry OCR` | `POST /api/v1/intake/whatsapp/screenshots`, `POST /api/v1/ocr/documents/{id}/retry` | `ocr-service` (`:8091/extract`) | `ocr_documents`, `whatsapp_conversations`, `order_drafts` | Bounding boxes, text, confidence, `requiresReview` saved | OCR Extraction Inspector displays extracted lines & confidence |
| **Qwen3-VL Conversation Intelligence** | `IMPLEMENTED BUT NOT LIVE-VERIFIED` *(requires `:8092` running)* | `/app/intake` (`WhatsApp Screenshots & Drafts`) | `Analyze Conversation`, `Approve & Sync to Order Draft` | `POST /api/v1/ai/conversations/{id}/analyze`, `POST /api/v1/ai/analyses/{id}/review` | `ai-service` (`:8092/analyze`) | `ai_conversation_analyses`, `ai_conversation_messages`, `ai_extracted_intents` | Intents, entities, contradictions, evidence returned & synced | AI panel renders intents/evidence; draft fields populate on sync |
| **Canonical Data Validation** | `IMPLEMENTED AND LIVE-VERIFIED` | `/app/intake` | `Save & Validate Edits`, `Approve & Create Order` | `POST /api/v1/intake/drafts/{id}/validate`, `/approve`, `/reject` | None | `order_drafts`, `validation_results`, `field_provenances` | Status set (`VALID`/`INCOMPLETE`/`INVALID`/`NEEDS_REVIEW`); approval creates order | Order appears in `/app/orders` with provenance preserved |
| **Customer Intelligence Graph** | `IMPLEMENTED AND LIVE-VERIFIED` | `/app/graph` | Select customer, `Customer 360`, layer toggles | `GET /api/v1/intelligence/overview`, `/customers/{id}/graph`, `/timeline` | None | `customers`, `customer_intelligence_profiles`, `customer_segments` | Graph, segments, LTV, and timeline render per merchant | KPIs and Constellation Graph match customer's DB orders |
| **RTO Risk Engine (`RTO_ENGINE_V2`)** | `IMPLEMENTED AND LIVE-VERIFIED` | `/app/orders` (Drawer), `/app/rescue` (Bottom Live Queue) | `Re-assess Risk`, `Refresh Live Queue` | `POST /api/v1/risk/orders/{id}/assess`, `GET /api/v1/risk/orders/{id}/history`, `POST /api/v1/risk/courier-events` | None | `rto_risk_assessments`, `merchant_risk_configurations`, `courier_events`, `pin_code_performances` | Deterministic `0–100` score, `HIGH`/`MEDIUM`/`LOW`, 4 pillars & reasons | Score matches formula in Phase 6.1 and persists in history |
| **NBIE Rescue Engine** | `IMPLEMENTED AND LIVE-VERIFIED` | `/app/interventions`, `/app/orders` (Drawer) | `Evaluate Order`, `Approve action`, `Execute intervention`, `Record outcome` | `POST /api/v1/interventions/orders/{id}/evaluate`, `/items/{id}/approve`, `/execute`, `/outcomes`, `/api/v1/nbie/*` | None | `intervention_recommendations`, `intervention_items`, `intervention_approvals`, `intervention_executions`, `intervention_outcomes` | Typed recommendation, policy/consent check, audit trail, outcome logged | Status transitions through approval → execution → outcome |
| **WhatsApp Rescue Messaging** | `MOCKED / SIMULATED` (`sandbox_mode=true`) | `/app/interventions`, `/app/rescue` | Trigger/respond via NBIE API | `POST /api/v1/nbie/whatsapp/send`, `POST /api/v1/nbie/whatsapp/{id}/respond` | None | `whatsapp_rescue_messages` | Outbound message & simulated customer reply stored locally | Row in `whatsapp_rescue_messages` with `sandbox_mode=true` |
| **AI Calling Agent** | `MOCKED / SIMULATED` (`SANDBOX` / `DRY_RUN`) | `/app/calling` | `Sync Eligible COD Orders`, `Simulate Confirmed`/`Rejected`/etc., `Retry`, `Escalate` | `POST /api/v1/calling/sync-eligible-orders`, `/sessions/{id}/simulate-outcome` | None (`voice-service` optional `DRY_RUN`) | `call_sessions`, `call_attempts` | Call session created & simulated outcome updates RTO score | No real PSTN call placed; session outcome reflects on RTO re-assess |
| **Rescue Centre Top Queue & Sandbox** | `MOCKED / SIMULATED` (`useOrdexaStore`) | `/app/rescue` (Top Grid) | `Approve`, `Manifest`, `Override`, `CommunicationSandbox` | None (local Zustand store only) | None | None | Interactive UI demo without backend persistence | State updates in browser; resets on page reload |
