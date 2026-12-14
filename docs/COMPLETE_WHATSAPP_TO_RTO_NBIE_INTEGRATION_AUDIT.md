# NORTHSTAR / ORDEXA — Complete WhatsApp-to-RTO-NBIE Integration Audit & Live Verification Report

**Date:** 2026-12-13  
**Environment:** React 18 + Vite (`:5173`), Spring Boot 3.4.3 (`:8080`, `supabase` profile), PP-OCRv5 microservice (`:8091`), Qwen3-VL-2B-Instruct microservice (`:8092`, `nf4_4bit` on `NVIDIA GeForce RTX 4050 Laptop GPU`), Supabase Cloud PostgreSQL (`PostgreSQL 17.12`, Flyway `V1`–`V11` validated, `ddl-auto: validate`), Calling `SANDBOX` / `DRY_RUN`.

---

## 1. Existing Architecture & Integration Gaps Discovered

### What Was Already Working
- **Standalone OCR (`POST /api/v1/ocr/documents`):** `PP-OCRv5` microservice (`:8091`), `OcrProcessingService`, and the **Extract Text (OCR)** UI panel worked independently and were preserved unchanged.
- **Core Intelligence Services:** `ConversationReconstructionService`, `AiProcessingOrchestrator`, `DraftCanonicalValidationService`, `CanonicalOrderIngestionService`, `CustomerIntelligenceService`, `RtoRiskAssessmentService` (`RTO_ENGINE_V2`), and `InterventionEngineService` (`NBIE_RULESET_V1`) all existed as modular Spring services.

### Root Causes Explaining Why Browser Uploads Showed `DEV_STUB_NON_AI`, `Buyer Name Pending`, Six Missing Fields & `INCOMPLETE · 0%`

1. **SHA-256 `OcrDocument` Deduplication Disconnect (Primary Cause of `22:23:08` Browser Failure):**
   - `ocr_documents` enforces `CONSTRAINT uq_ocr_docs_merchant_sha UNIQUE (merchant_id, sha256_checksum)` (`V8__ocr_text_extraction_layer.sql`).
   - When a merchant uploaded the Ashwagandha screenshot via standalone **Extract Text (OCR)** first—or re-uploaded the same screenshot into a new WhatsApp conversation—`OcrProcessingService.extractForExistingScreenshot()` reused the existing `OcrDocument` (whose `screenshot_id` pointed to the prior upload or `null`).
   - `ConversationReconstructionService.reconstructFromConversationScreenshots()` queried **only** `findByScreenshotIdAndMerchantId(shot.getId(), merchantId)` without falling back to `findByMerchantIdAndSha256Checksum(merchantId, shot.getSha256Checksum())`.
   - Actual Spring Boot log evidence (`2026-12-13 22:23:08.243`):
     ```text
     WARN c.o.a.s.AiProcessingOrchestrator - [ordexa-ai] Auto-analysis skipped/failed for conversation 686bd373-3b14-45c5-afc2-700d738abd41: No OCR text regions or text export messages found for conversation 686bd373-3b14-45c5-afc2-700d738abd41
     ```
   - Because reconstruction returned `[]`, automatic Qwen analysis aborted and the draft remained on `DEV_STUB_NON_AI` with 6 missing fields.
   - Multiple `Buyer Name Pending` drafts accumulated because each earlier failed upload created a new conversation + draft row; existing records were preserved (none deleted).

2. **Java `HttpClient` HTTP/2 `h2c` Upgrade Rejected by Uvicorn (`422 Unprocessable Entity`):**
   - `HttpOcrClient` and `HttpQwenAiClient` omitted `.version(HttpClient.Version.HTTP_1_1)`, causing Java 17's `HttpClient` to send cleartext `Upgrade: h2c` headers that Uvicorn (`h11`) rejected (`WARNING: Unsupported upgrade request.`), returning `HTTP 422` and triggering `ORDEXA_OCR_UNAVAILABLE_FALLBACK`.

3. **Initial Upload Did Not Invoke Qwen / Canonical Validation / Post-Approval NBIE:**
   - `OrderIntakeController.uploadWhatsAppScreenshots()` previously returned right after `WhatsAppScreenshotIntakeService` staged the `DEV_STUB_NON_AI` draft.
   - `OrderIntakeController.approveDraft()` created the canonical order and persisted the Four-Pillar RTO assessment, but did not trigger `InterventionEngineService.evaluateForActiveMerchant(...)` to persist an NBIE recommendation.

4. **Qwen Prompt Hallucination, `VARCHAR(32)` Overflow & JSON Token Truncation:**
   - `ai-service/app/prompt_builder.py` contained hardcoded example address values (`"Sector 62"`, `"near Metro"`, `"Noida"`, `"UP"`, `"201301"`), causing Qwen3-VL to copy `"near Metro"` as a hallucinated landmark and omit `houseNumber`/`building`/`unitPrice`.
   - `AiInferenceService.markCompleted()` wrote 44-char `"cuda:0 (NVIDIA GeForce RTX 4050 Laptop GPU)"` into `device_used VARCHAR(32)` (`SQLState 22001`), marking completed AI analyses as `FAILED`.
   - Pretty-printed JSON occasionally truncated at `max_new_tokens=640`, and Qwen emitted dict items in `modifications` where Pydantic expected `List[str]`.

5. **Frontend Provenance Key & Draft Card Mismatches (`OrderIntakePage.jsx`):**
   - `OrderIntakePage.jsx` looked up dotted keys (`customer.fullName`, `customer.phone`, `payment.paymentMode`, `items`) in `fieldProvenance` and hardcoded `'MANUAL'` when `d.stubProvider === false`, and did not auto-open the populated draft + AI analysis + validation panels immediately after upload.

---

## 2. Files Modified

| File | Purpose |
|---|---|
| [ConversationReconstructionService.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/ai/service/ConversationReconstructionService.java) | Added SHA-256 fallback (`findByMerchantIdAndSha256Checksum`) when looking up `OcrDocument` for a conversation screenshot. |
| [HttpOcrClient.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/ocr/client/HttpOcrClient.java) & [HttpQwenAiClient.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/ai/client/HttpQwenAiClient.java) | Forced `HttpClient.Version.HTTP_1_1` to prevent `h2c` upgrade rejections on Uvicorn. |
| [AiInferenceService.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/ai/service/AiInferenceService.java) | Truncated `modelId` (`128`), `quantizationMode` (`32`), and `deviceUsed` (`32`) before persisting to `ai_conversation_analyses`. |
| [OcrStructuredFieldExtractor.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/ai/service/OcrStructuredFieldExtractor.java) | New deterministic extractor reconciling explicit address parts (`Flat`/`Tower`/`Sector`/city/state/PIN), phone, payment mode, Indian Rupee (`₹`) OCR-artifact arithmetic (`quantity × unitPrice == total`), and transcript-based landmark verification. |
| [AiProcessingOrchestrator.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/ai/service/AiProcessingOrchestrator.java) | Added `analyzeAndAutoPopulateDraft(...)`, merged Qwen3-VL + deterministic OCR fields into `OrderDraft`, populated canonical dotted & flat `fieldProvenance` (`QWEN_EXTRACTED` / `OCR_AND_QWEN_EXTRACTED`, `stub: false`), cleared `stubProvider` / `stubExtraction`, and invoked `DraftCanonicalValidationService.validateDraft(...)`. |
| [OrderIntakeController.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/intake/controller/OrderIntakeController.java) | Invoked `analyzeAndAutoPopulateDraft(...)` automatically on `POST /whatsapp/screenshots` and non-blocking `InterventionEngineService.evaluateForActiveMerchant(...)` on draft approval (recommendation only; zero auto-execution). |
| [OrderDraft.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/intake/entity/OrderDraft.java), [AiDtos.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/ai/dto/AiDtos.java), [AiProperties.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/ai/config/AiProperties.java) | Added `setStubProvider` / `setExtractionProviderInfo`, `unitPrice` on `ExtractedOrderItemDto` (with backward-compatible 8-arg constructor), and `150s` AI request timeout. |
| [schemas.py](file:///c:/Users/MANIK%20MEHRA/ordexa/ai-service/app/schemas.py), [prompt_builder.py](file:///c:/Users/MANIK%20MEHRA/ordexa/ai-service/app/prompt_builder.py), [config.py](file:///c:/Users/MANIK%20MEHRA/ordexa/ai-service/app/config.py) | Added `unitPrice`, removed hardcoded prompt address examples, switched to compact single-line JSON (`max_new_tokens=1024`), added `List[str]` normalization and truncated-JSON bracket balancing. |
| [Primitives.jsx](file:///c:/Users/MANIK%20MEHRA/ordexa/src/components/ui/Primitives.jsx), [OrderIntakePage.jsx](file:///c:/Users/MANIK%20MEHRA/ordexa/src/pages/OrderIntakePage.jsx), [intakeApi.js](file:///c:/Users/MANIK%20MEHRA/ordexa/src/services/api/intakeApi.js) | Exported `Badge` component, fixed draft card provider badge, updated `ProvenanceBadge`, added Financials Summary strip (`Subtotal`, `Discount`, `Shipping`, `Total Payable`, `Payment`), auto-opened populated draft on upload, and raised upload timeout to `180s`. |

---

## 3. Live Verification Evidence (API, Database Persistence & Record ID Mapping)

### A. Standalone OCR Followed by Same-Screenshot WhatsApp Auto-Intake (Reproducing & Passing SHA-256 Collision)

- **Merchant ID:** `4bc67291-9a9f-45cf-84be-c37bf962279b`
- **Step 1 — Standalone OCR (`POST /api/v1/ocr/documents`):**
  - HTTP `201` in `16.13s`
  - `ocrDocumentId`: `9ea2caec-9285-43df-b3a6-610f278f9661`
  - `processingStatus`: `COMPLETED`, `blockCount`: `11`, `overallConfidence`: `0.9524`
- **Step 2 — Same Ashwagandha Screenshot Uploaded via WhatsApp Intake (`POST /api/v1/intake/whatsapp/screenshots`):**
  - HTTP `201` in `100.77s` (zero manual `/analyze` or `/review` calls)
  - `conversationId`: `f86b0fc5-dc6f-427d-9830-8bd2bc757c5a`
  - `screenshotId`: `ebb6f58d-2e86-4f62-a9ae-d9cab1658f56`
  - `draftId`: `3382943e-e890-4342-aa3c-e0132abf599f`
  - `aiAnalysisId`: `eec7f1fa-968e-40ce-bbc0-48884469def3` (`Qwen/Qwen3-VL-2B-Instruct`, `nf4_4bit`, `cuda:0`)
  - **Populated Canonical Draft Fields:**
    - `draftStatus`: `REVIEW_REQUIRED`, `stubProvider`: `false`, `extractionProviderInfo`: `PP-OCRv5 + Qwen3-VL (Qwen/Qwen3-VL-2B-Instruct)`
    - **Customer:** `Rahul Sharma` · `9876501234`
    - **Product:** `Vedaglo Ayurveda's Ashwagandha Capsules` · Size: `60 capsules` · Quantity: `2` · Unit price: `599.00` · Line total: `1198.00`
    - **Financials:** Subtotal `1198.00`, Discount `0.00`, Shipping `0.00`, Total `1198.00`, Currency `INR`
    - **Payment:** `COD` · `paymentStatus: PENDING`
    - **Shipping:** `houseFlatNumber: Flat 302`, `addressLine1: Flat 302, Tower B, Sector 62`, `locality: Sector 62`, `city: Noida`, `state: Uttar Pradesh`, `pincode: 201309`, `landmark: null`
    - **Provenance:** `QWEN_EXTRACTED` / `OCR_AND_QWEN_EXTRACTED` (`stub: false`, confidences `0.88`–`0.90`)
- **Step 3 — Persistence After Logout + Re-Login (`GET /drafts/{id}`, `/analysis`, `/validation`):**
  - `draftStubProvider: false`, `draftCustomerName: Rahul Sharma`
  - `aiStatus: COMPLETED`, `aiIntents`: `['ORDER_INTENT', 'QUANTITY_UPDATE', 'PRICE_ENQUIRY', 'COD_ENQUIRY', 'ADDRESS_UPDATE', 'PAYMENT_PREFERENCE']`
  - `validationStatus: NEEDS_REVIEW`, `validationCompleteness: 95`

### B. Downstream Regression Scenarios (Customer Intelligence → Four-Pillar RTO → NBIE)

**Merchant ID:** `62e9a2d1-ae9f-4ebf-81b1-b02f3a3b932f`

| Scenario | Record IDs | Customer Intelligence | Four-Pillar RTO (`RTO_ENGINE_V2`) | NBIE Recommendation (`NBIE_RULESET_V1`) |
|---|---|---|---|---|
| **1. First-Time Customer (Ashwagandha COD ₹1,198)** | Draft `078d1bd5-cc73-46c3-aea8-59fc51aca506` → Order `ORD-82800` (`262bde9b-cd7c-4616-921f-b2b4a8b2020b`), Customer `6cb942d3-84e1-4eb0-8074-c6da229c28d1` | `NEW_CUSTOMER`, `totalOrders=1`, `totalSpend=1198.0`, `totalUnits=2` | **Score: `34` · Band: `MEDIUM`** (`NEW_CUSTOMER +12`, `CONFIRMATION_PENDING +22`, `LIMITED_HISTORY`) | `HUMAN_REVIEW` (`MEDIUM`, `ACTION_APPROVAL_PENDING`, rule `NBIE-REVIEW-003`; outbound suppressed by `CONSENT_UNKNOWN_NOT_PERMITTED` & DND quiet hours) |
| **2. Repeat Customer (2 prior `DELIVERED`, 3rd COD ₹1,200)** | Order `ORD-94695` (`b74ba45c-04f1-459f-b8e7-632b6f42e710`), Customer `6cb942d3-84e1-4eb0-8074-c6da229c28d1` | `totalOrders=3`, `deliveredOrders=2`, `cancelledOrders=0` | **Score: `0` · Band: `LOW`** (`VERIFIED_RETURNING_BUYER -25`, `CONFIRMATION_PENDING +22`, clamped to `0`) | `HUMAN_REVIEW` (`MEDIUM`, `ACTION_APPROVAL_PENDING`, `approvalRequired=true`, zero auto-execution) |
| **3. Historical Courier RTO Customer (`1 CANCELLED` + `DELHIVERY RTO_DELIVERED`, new COD ₹2,800)** | Prior `075935b8-9c5d-43b1-91ec-f3ce4b88200b` → New Order `ORD-29378` (`520df6a3-87eb-4ade-b4a1-f92a0ed1d309`), Customer `916fca00-c635-4d6f-8d4e-203692c044a6` | `totalOrders=2`, verified courier event `RTO_DELIVERED` | **Score: `100` · Band: `HIGH`** (`PRIOR_DELIVERY_EXCEPTION +24`, `NEW_CUSTOMER +12`, `ACTUAL_COURIER_RTO_HISTORY +15`, `CONFIRMATION_PENDING +22`, `HIGH_VALUE_ORDER +28`, clamped to `100`) | `HUMAN_REVIEW` (`HIGH`, `ACTION_APPROVAL_PENDING`, rule `NBIE-REVIEW-002`, `HIGH_RTO_RISK_BAND`, zero auto-execution) |

---

## 4. Stage-by-Stage Status Classification

| Pipeline Stage | Status | Notes |
|---|---|---|
| **Standalone OCR Inspection (`Extract Text (OCR)`)** | `IMPLEMENTED AND LIVE-VERIFIED` | Preserved independently (`POST /api/v1/ocr/documents` -> `HTTP 201`, `11` regions, `0.9524` confidence). |
| **Automatic WhatsApp Screenshot OCR + SHA-256 Deduplication** | `IMPLEMENTED AND LIVE-VERIFIED` | Verified uploading identical screenshot after standalone OCR without losing OCR text regions. |
| **Automatic Conversation Reconstruction & Qwen3-VL Inference** | `IMPLEMENTED AND LIVE-VERIFIED` | Live GPU inference (`Qwen/Qwen3-VL-2B-Instruct`, `nf4_4bit`) triggered automatically on upload (`HTTP 201`, `COMPLETED`, 6 intents). |
| **OCR + Qwen Structured Reconciliation & Draft Persistence** | `IMPLEMENTED AND LIVE-VERIFIED` | All Ashwagandha customer, product, financial (`₹599` / `₹1,198`), payment (`COD` / `PENDING`), and address (`Flat 302, Tower B, Sector 62, Noida, UP 201309`) fields persisted in Supabase and verified after re-login. |
| **Deterministic Canonical Data Validation** | `IMPLEMENTED AND LIVE-VERIFIED` | Persisted automatically (`NEEDS_REVIEW`, `completenessScore: 95`) with field provenance (`QWEN_EXTRACTED` / `OCR_AND_QWEN_EXTRACTED`). |
| **Merchant Approval → Canonical Order & Customer Intelligence** | `IMPLEMENTED AND LIVE-VERIFIED` | Draft stays `REVIEW_REQUIRED` until explicit approval; approval creates `Order`, `OrderItem`, `OrderAddress`, and updates Customer Intelligence profile/segments/timeline. |
| **Four-Pillar RTO Risk Engine (`RTO_ENGINE_V2`)** | `IMPLEMENTED AND LIVE-VERIFIED` | Persisted automatically on approval; verified `LOW` (`0`), `MEDIUM` (`34`), and `HIGH` (`100`) with exact reason codes without altering formulas or thresholds. |
| **NBIE Next Best Intervention (`NBIE_RULESET_V1`)** | `IMPLEMENTED AND LIVE-VERIFIED` | Persisted automatically on approval (`ACTION_APPROVAL_PENDING`), respecting consent & DND quiet hours (`SANDBOX` / `DRY_RUN`, zero automatic calls/messages). |
| **Frontend Build & UI Integration (`OrderIntakePage.jsx`)** | `IMPLEMENTED AND LIVE-VERIFIED` (Build) / `BLOCKED` (Automated Browser Click) | `npm run build` passed (`2401` modules, `11.15s`). Automated Chrome DevTools browser verification is **BLOCKED** because `DevToolsActivePort` is not enabled in local Chrome (`chrome://inspect/#remote-debugging`). |

---

## 5. Remaining Blockers & Operational Notes

1. **Automated Browser Inspection (`BLOCKED`):** Chrome remote debugging (`DevToolsActivePort`) is disabled on the host machine, so live DOM click-through via Chrome DevTools MCP could not run. Manual browser verification at **http://localhost:5173/app/intake** is immediately ready against the running services (`:5173`, `:8080`, `:8091`, `:8092`).
2. **Existing Historical `DEV_STUB_NON_AI` Drafts:** Previously failed drafts created prior to this fix remain in Supabase untouched (per the data-preservation requirement). Opening any existing WhatsApp draft and clicking **Analyze Conversation** → **Approve & Sync to Order Draft** (or uploading a new screenshot) will now populate it via the SHA-256 fallback and Qwen3-VL.
3. **Qwen Inference Latency:** Live `Qwen/Qwen3-VL-2B-Instruct` inference on the RTX 4050 takes ~75–100s end-to-end on upload; backend timeout (`150s`) and frontend upload timeout (`180s`) are configured to accommodate this without premature timeouts.
