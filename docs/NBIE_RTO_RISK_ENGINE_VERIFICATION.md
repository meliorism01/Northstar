# NORTHSTAR / ORDEXA — NBIE & AI RTO Rescue End-to-End Verification Report

**Date:** 2026-12-14  
**Stack Verified:** React 18 + Vite (`:5173`), Spring Boot 3.4.3 (`:8080`, `supabase` profile), PP-OCRv5 (`:8091`), Qwen3-VL-2B-Instruct (`:8092`, `nf4_4bit` on `cuda:0`), Supabase Cloud PostgreSQL (`PostgreSQL 17.12`, Flyway `V1`–`V11`, `ddl-auto: validate`), Calling `SANDBOX` / `DRY_RUN`.

---

## 1. Complete Execution-Flow Diagram

```mermaid
flowchart TD
    A["WhatsApp Screenshot Upload<br/>POST /api/v1/intake/whatsapp/screenshots"] --> B["PP-OCRv5 Microservice (:8091)<br/>Text Regions + Bounding Boxes + SHA-256 Deduplication"]
    B --> C["ConversationReconstructionService<br/>Ordered Bubbles + Deterministic OCR Pre-Population"]
    C --> D["Qwen3-VL-2B-Instruct (:8092, GPU nf4_4bit)<br/>Multi-Intent + Entity + Contradiction Extraction"]
    D --> E["AiProcessingOrchestrator<br/>OCR + Qwen Reconciliation -> OrderDraft (REVIEW_REQUIRED)"]
    E --> F["DraftCanonicalValidationService<br/>Deterministic Field Validation & Provenance"]
    F --> G["Merchant Review & Explicit Approval<br/>POST /api/v1/intake/whatsapp/drafts/{id}/approve"]
    G --> H["CanonicalOrderIngestionService<br/>Persists Order, OrderItem, OrderAddress & Customer"]
    H --> I["Customer Intelligence Graph<br/>Order History, Spend, Segments & Behavioural Events"]
    H --> J["Four-Pillar RTO Risk Engine (RTO_ENGINE_V2)<br/>RtoRiskAssessmentService -> rto_risk_assessments"]
    I --> J
    J --> K["Final Deterministic Classification<br/>0-24 LOW · 25-54 MEDIUM · 55-100 HIGH"]
    K --> L["NBIE Engine (InterventionEngineService)<br/>Rules + Feasibility + Consent/DND + Ranking"]
    D -. "AI_EXTRACTED Intents & Evidence" .-> L
    J -. "rtoRiskFactors + Courier Telemetry" .-> L
    L --> M["Persisted Intervention Recommendation<br/>ACTION_APPROVAL_PENDING (Never Auto-Executed)"]
    M --> N["NBIE Page (/app/interventions)<br/>& AI RTO Rescue Page (/app/rescue)"]
```

> **Strict Separation of Responsibility:** Qwen3-VL extracts conversation intents and contextual signals (`AI_EXTRACTED`). It **never** calculates RTO scores or assigns `HIGH`/`MEDIUM`/`LOW`. The deterministic backend Four-Pillar RTO Engine (`RTO_ENGINE_V2`) computes and persists all scores and classifications.

---

## 2. Backend-to-Frontend API Mapping

| Frontend Page / Control | API Client Method | Backend Endpoint | Persistence Tables |
|---|---|---|---|
| **AI RTO Rescue (`/app/rescue`) — Live Queue** | `fetchRiskAssessments()` | `GET /api/v1/risk/assessments` | `rto_risk_assessments`, `orders`, `customers`, `courier_events`, `ai_conversation_analyses`, `ai_detected_intents` |
| **AI RTO Rescue — KPIs & Calibration** | `fetchRiskAnalytics()`, `fetchRiskCalibration()` | `GET /api/v1/risk/analytics`, `GET /api/v1/risk/calibration` | `rto_risk_assessments`, `courier_events`, `pin_code_performances` |
| **AI RTO Rescue — Re-assess Risk** | `reassessOrderRisk(orderId)` | `POST /api/v1/risk/orders/{orderId}/assess` | `rto_risk_assessments` |
| **AI RTO Rescue — Evaluate NBIE** | `recommendNbieForOrder(orderId, true)` | `POST /api/v1/nbie/orders/{orderId}/recommend` | `intervention_recommendations`, `intervention_recommendation_items` |
| **NBIE Page (`/app/interventions`) — Queue & Detail Drawer** | `fetchInterventionQueue()`, `fetchInterventionRecommendationDetail()` | `GET /api/v1/interventions/queue`, `GET /api/v1/interventions/recommendations/{id}` | `intervention_recommendations`, `intervention_recommendation_items`, `intervention_approvals`, `intervention_executions`, `intervention_outcomes` |
| **NBIE Page — Evaluate Order** | `evaluateOrderIntervention(orderId)` | `POST /api/v1/interventions/orders/{orderId}/evaluate` | `rto_risk_assessments`, `intervention_recommendations` |
| **NBIE / Rescue — Approve / Reject / Execute** | `approveNbieIntervention()`, `executeNbieIntervention()` | `POST /api/v1/nbie/interventions/{id}/approve`, `/execute` | `intervention_approvals`, `intervention_executions` (`SANDBOX` / `DRY_RUN`) |

---

## 3. Database Persistence Verification

- **RTO Assessments (`rto_risk_assessments`):** Every order approval and re-assessment inserts an immutable timestamped row storing `risk_score`, `risk_band`, `behavioural_score`, `order_score`, `calling_score`, `historical_score`, `data_coverage`, `engine_version` (`RTO_ENGINE_V2`), `reason_codes_json`, and `input_snapshot_json`, strictly scoped by `merchant_id`.
- **NBIE Recommendations (`intervention_recommendations` & `intervention_recommendation_items`):** Stores `rto_score`, `rto_band`, `rto_reason_codes`, `evidence_snapshot` (JSONB including `rtoPillarScores`, `rtoRiskFactors`, `courierOutcomes`, `qwenIntelligence`, `unknownDataWarnings`, `staleDataWarnings`, `droppedCandidates`), `status`, and `evaluation_status`.
- **Refresh Consistency:** Reloading `/app/rescue` or `/app/interventions` queries PostgreSQL directly via `/api/v1/risk/assessments` and `/api/v1/interventions/queue`; zero client-side score recalculation occurs.

---

## 4. Actual Risk-Scoring Formula & Thresholds (`RTO_ENGINE_V2`)

From [RtoRiskScoringService.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/risk/RtoRiskScoringService.java) and [RtoRiskAssessmentService.java](file:///c:/Users/MANIK%20MEHRA/ordexa/server/src/main/java/com/ordexa/risk/service/RtoRiskAssessmentService.java):

$$\text{riskScore} = \max\Big(0,\ \min\big(100,\ \text{behavioural} + \text{order} + \text{callingOutcome} + \text{historicalPin}\big)\Big)$$

- **Default Band Thresholds (`MerchantRiskConfiguration`):**
  - **`LOW`:** `0 – 24` (`lowBandMaxScore = 24`)
  - **`MEDIUM`:** `25 – 54` (`mediumBandMaxScore = 54`)
  - **`HIGH`:** `55 – 100` (`> mediumBandMaxScore`)
- **Data Coverage Indicator:** `SUFFICIENT` if `customerOrders.size() >= minHistoricalSampleSize` (default `5`), otherwise `LIMITED_HISTORY`. Missing history never forces `HIGH` risk.

---

## 5. Individual Risk-Factor Contributions

| Pillar | Reason Code | Points | Polarity | Trigger Condition |
|---|---|---:|---|---|
| **BEHAVIOURAL** | `REPEATED_COD_REFUSAL` | `+45` | Risk-Increasing | Prior cancelled orders `>= 2` |
| **BEHAVIOURAL** | `PRIOR_DELIVERY_EXCEPTION` | `+24` | Risk-Increasing | Prior cancelled orders `== 1` |
| **BEHAVIOURAL** | `NEW_CUSTOMER` | `+12` | Risk-Increasing | `totalOrders <= 1`, `deliveredCount == 0`, `COD` |
| **BEHAVIOURAL** | `VERIFIED_RETURNING_BUYER` | `-25` | Risk-Reducing | `deliveredCount >= 2` and `cancelledCount == 0` |
| **BEHAVIOURAL** | `ACTUAL_COURIER_RTO_HISTORY` | `+15 × n` (cap `+25`) | Risk-Increasing | Prior orders with verified courier RTO / buyer refusal |
| **ORDER** | `ADDRESS_INCOMPLETE` | `+30` | Risk-Increasing | Address `< 16` chars or lacks street/flat/sector/landmark marker |
| **ORDER** | `CONFIRMATION_PENDING` | `+22` | Risk-Increasing | Unconfirmed `COD` order in `CREATED` status with `totalAmount >= 1000` |
| **ORDER** | `HIGH_VALUE_ORDER` | `+28` | Risk-Increasing | `COD` order with `totalAmount >= 2500` |
| **ORDER** | `MERCHANT_HIGH_TICKET_COD` | `+12` | Risk-Increasing | `COD` order `>= merchantThreshold` and `< 2500` |
| **ORDER** | `PREPAID_ORDER_DISCOUNT` | `-30` | Risk-Reducing | Non-COD (`PREPAID`) payment method |
| **CALLING_OUTCOME** | `CALL_CONFIRMED_INTENT` | `-18` | Risk-Reducing | Active call session outcome `CONFIRMED` |
| **CALLING_OUTCOME** | `CALL_DENIED_ORDER` | `+55` | Risk-Increasing | Active call session outcome `REJECTED` |
| **CALLING_OUTCOME** | `CALL_CANCELLATION_INTENT` | `+40` | Risk-Increasing | Active call session outcome `CANCELLATION_REQUESTED` |
| **CALLING_OUTCOME** | `CALL_INVALID_PHONE_NUMBER` | `+35` | Risk-Increasing | Active call session outcome `INVALID_NUMBER` |
| **CALLING_OUTCOME** | `REPEATED_UNANSWERED_CALLS` | `+15` | Risk-Increasing | `NO_ANSWER`/`BUSY` with exhausted attempts |
| **CALLING_OUTCOME** | `CALL_REQUIRES_HUMAN_FOLLOWUP` | `+12` | Risk-Increasing | `HUMAN_ESCALATION` or `UNCERTAIN` |
| **HISTORICAL_PIN** | `HIGH_RTO_PINCODE` | `+15` | Risk-Increasing | PIN has `SUFFICIENT` sample and `rtoRate >= 30%` |

---

## 6. Live Test Results (All 6 Required Scenarios)

Executed against the live stack via Vite proxy (`http://localhost:5173/api/v1`, Merchant `1f4b03e7-91ca-4664-9757-29ff597b9126`):

| # | Scenario | Order # | Qwen Intents (`AI_EXTRACTED`) | Backend RTO Score & Band | Pillar Breakdown (`B / O / C / H`) | Exact Reason Codes & Deltas | NBIE Recommendation & Status |
|---:|---|---|---|---|---|---|---|
| **1** | **First-time COD customer (Full WhatsApp Ashwagandha Screenshot)** | `WA-41434` (`6abe4fea-...`) | `ORDER_INTENT`, `QUANTITY_UPDATE`, `PRICE_ENQUIRY`, `COD_ENQUIRY`, `ADDRESS_UPDATE`, `PAYMENT_PREFERENCE` | **`34` · `MEDIUM`** | `+12 / +22 / 0 / 0` | `NEW_CUSTOMER (+12)`, `CONFIRMATION_PENDING (+22)` | `HUMAN_REVIEW` (`ACTION_APPROVAL_PENDING`, NBIE snapshot score `34`, `hasQwenIntelligence=true`) |
| **2** | **Returning customer (2 `DELIVERED` orders, 3rd COD ₹1,200)** | `ORD-95718` (`d36c10f4-...`) | N/A (manual) | **`0` · `LOW`** | `-25 / +22 / 0 / 0` | `VERIFIED_RETURNING_BUYER (-25)`, `CONFIRMATION_PENDING (+22)` | `HUMAN_REVIEW` (`ACTION_APPROVAL_PENDING`, NBIE snapshot score `0`) |
| **3** | **Customer with historical courier RTO (`1 CANCELLED` + `DELHIVERY RTO_DELIVERED`, COD ₹2,800)** | `ORD-70296` (`3a286f85-...`) | N/A (manual) | **`100` · `HIGH`** | `+51 / +50 / 0 / 0` | `PRIOR_DELIVERY_EXCEPTION (+24)`, `NEW_CUSTOMER (+12)`, `ACTUAL_COURIER_RTO_HISTORY (+15)`, `CONFIRMATION_PENDING (+22)`, `HIGH_VALUE_ORDER (+28)` | `HUMAN_REVIEW` (`ACTION_APPROVAL_PENDING`, NBIE snapshot score `100`, `verifiedRtoCount=1`) |
| **4** | **High-value COD order with pending confirmation (₹3,200)** | `ORD-31566` (`2ff31d87-...`) | N/A (manual) | **`62` · `HIGH`** | `+12 / +50 / 0 / 0` | `NEW_CUSTOMER (+12)`, `CONFIRMATION_PENDING (+22)`, `HIGH_VALUE_ORDER (+28)` | `HUMAN_REVIEW` (`ACTION_APPROVAL_PENDING`, NBIE snapshot score `62`) |
| **5** | **Order with incomplete address (`"Delhi"`, COD ₹600)** | `ORD-40763` (`1810f708-...`) | N/A (manual) | **`42` · `MEDIUM`** | `+12 / +30 / 0 / 0` | `NEW_CUSTOMER (+12)`, `ADDRESS_INCOMPLETE (+30)` | `HUMAN_REVIEW` (`ACTION_APPROVAL_PENDING`, NBIE snapshot score `42`) |
| **6** | **Insufficient historical data (New `PREPAID` customer, ₹1,500)** | `ORD-18736` (`...`) | N/A (manual) | **`0` · `LOW`** (`LIMITED_HISTORY`) | `0 / -30 / 0 / 0` | `PREPAID_ORDER_DISCOUNT (-30)` (clamped to `0`) | NBIE persisted (`LIMITED_HISTORY` flagged, not treated as high risk) |

---

## 7. Hardcoded, Mocked, or Disconnected Components Identified & Fixed

1. **`RescueCentrePage.jsx` (Previously `FRONTEND-ONLY / MOCKED`):**
   - **Defect Found:** Top KPI cards, order queue, and `CommunicationSandbox` previously read mock/local orders from `useOrdexaStore` and local `scoringEngine.js`, completely bypassing the backend RTO engine.
   - **Fix Implemented:** Replaced the entire AI RTO Rescue page with live persisted data from `GET /api/v1/risk/assessments`, `GET /api/v1/risk/analytics`, `GET /api/v1/risk/calibration`, and `GET /api/v1/nbie/interventions`, displaying exact backend scores, 4 pillars, positive/negative reason-code deltas, courier telemetry, linked Qwen intents, and one-click `Re-assess Risk` / `Evaluate NBIE Rescue`.
2. **`InterventionInputAssembler.java` (Previously Used Legacy V1 Scorer):**
   - **Defect Found:** NBIE previously called `RtoRiskScoringService` (V1) instead of `RtoRiskAssessmentService` (`RTO_ENGINE_V2`), omitting `ACTUAL_COURIER_RTO_HISTORY`, `MERCHANT_HIGH_TICKET_COD`, and `HIGH_RTO_PINCODE`, and leaving `verifiedRtoCount: null`.
   - **Fix Implemented:** Wired `RtoRiskAssessmentService` into `InterventionInputAssembler` so NBIE and AI RTO Rescue always share identical `RTO_ENGINE_V2` scores and classifications.
3. **`InterventionEngineService.java` & `InterventionsPage.jsx` (Missing Factor Deltas, Courier Telemetry & Qwen Intents):**
   - **Defect Found:** NBIE detail drawer only displayed flat reason-code strings without `+`/`-` score deltas, courier RTO/NDR counts, or Qwen intents.
   - **Fix Implemented:** Enriched `evidenceSnapshot` with `rtoRiskFactors` (`DETERMINISTIC_RTO_ENGINE`), `courierOutcomes` (`COURIER_TELEMETRY`), and `qwenIntelligence` (`AI_EXTRACTED`), and rendered all three cleanly in `InterventionsPage.jsx`.

---

## 8. Component Status Classification

| Component | Status | Verification Evidence |
|---|---|---|
| **WhatsApp OCR + Qwen3-VL + Canonical Validation Pipeline** | `IMPLEMENTED AND LIVE-VERIFIED` | Scenario 1 (`WA-41434`) extracted 6 Qwen intents and persisted validated canonical order. |
| **Customer Intelligence Graph** | `IMPLEMENTED AND LIVE-VERIFIED` | Tracks order count, spend, segments (`NEW_CUSTOMER`), and product preferences per merchant. |
| **Four-Pillar RTO Risk Engine (`RTO_ENGINE_V2`)** | `IMPLEMENTED AND LIVE-VERIFIED` | All 6 live scenarios scored deterministically (`0`, `34`, `42`, `62`, `100`) and persisted in `rto_risk_assessments`. |
| **Backend `GET /api/v1/risk/assessments` Endpoint** | `IMPLEMENTED AND LIVE-VERIFIED` | Returned `HTTP 200` with all 8 persisted merchant-scoped assessments, courier counts, and linked Qwen intents. |
| **NBIE Engine (`InterventionEngineService` + `RTO_ENGINE_V2` + Qwen + Courier Telemetry)** | `IMPLEMENTED AND LIVE-VERIFIED` | NBIE snapshot scores matched RTO engine 100% across all 6 scenarios (`34`, `0`, `100`, `62`, `42`, `0`), with `rtoRiskFactors`, `courierOutcomes`, and `qwenIntelligence` persisted. |
| **NBIE Page (`InterventionsPage.jsx`) & AI RTO Rescue Page (`RescueCentrePage.jsx`)** | `IMPLEMENTED AND LIVE-VERIFIED` (Build & Live API) / `BLOCKED` (Automated Chrome Click) | `npm run build` passed (`2400` modules, `12.81s`); zero mock `useOrdexaStore` orders remain in `RescueCentrePage.jsx`. Automated Chrome DevTools DOM click-through remains `BLOCKED` only because local Chrome remote debugging (`DevToolsActivePort`) is disabled. |
| **AI Calling & WhatsApp Rescue Outbound Execution** | `FRONTEND-ONLY / MOCKED` (`SANDBOX` / `DRY_RUN`) | Intentionally kept in `SANDBOX` / `DRY_RUN` mode; zero live PSTN calls or Meta WhatsApp messages sent. |
