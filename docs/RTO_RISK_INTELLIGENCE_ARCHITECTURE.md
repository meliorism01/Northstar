# ORDEXA — Phase 4 Advanced RTO Risk Intelligence Architecture

## 1. Core Design

The **Phase 4 Advanced RTO Risk Intelligence Engine** (`RTO_ENGINE_V2`) provides deterministic, explainable, merchant-configurable pre-dispatch RTO risk assessments backed by persistent assessment history, normalized courier outcome events, and sample-thresholded PIN-code intelligence.

## 2. Four-Pillar Risk Model

- **Pillar 1 — Customer Behaviour Intelligence:** Evaluates prior deliveries, cancellations, and **verified courier RTO / buyer refusal outcomes** (`ACTUAL_COURIER_RTO_HISTORY`) without confusing generic cancellations with RTO.
- **Pillar 2 — Order Characteristics Intelligence:** Evaluates COD vs prepaid, merchant-specific `highTicketCodThreshold` & `codConfirmThreshold` (`MerchantRiskConfiguration`), address completeness/landmark markers, and confirmation state.
- **Pillar 3 — Calling & Communication Intelligence:** Integrates AI Calling Agent `CallSession` outcomes while preserving strict boundaries (unanswered call ≠ refusal; cancellation intent ≠ executed cancellation).
- **Pillar 4 — Historical & PIN-Code Intelligence:** Evaluates historical confirmation conversion and merchant-scoped `PinCodePerformance`, enforcing `minHistoricalSampleSize` (`INSUFFICIENT_DATA` until minimum sample threshold is reached).

## 3. Courier Outcome Normalization & Persistence (`V11`)

- `CourierEventNormalizationService` maps external courier statuses into 17 `NormalizedCourierEvent` values with idempotent deduplication (`uq_courier_events_idemp`).
- `RtoRiskAssessmentService` persists immutable `rto_risk_assessments` snapshots (scores, pillar breakdown, reason codes, input snapshot, `engine_version`).
- `RtoCalibrationService` evaluates Precision, Recall, F1, FPR, FNR, and per-band RTO rates on completed `DELIVERED` vs `RTO` orders (`CALIBRATION_PENDING` when sample size is below threshold).

## 4. REST APIs (`/api/v1/risk/**`)

- `GET /api/v1/risk/orders/{orderId}`
- `POST /api/v1/risk/orders/{orderId}/assess`
- `GET /api/v1/risk/orders/{orderId}/history`
- `GET /api/v1/risk/analytics`
- `GET/PUT /api/v1/risk/configuration`
- `GET /api/v1/risk/calibration`
- `POST /api/v1/risk/courier-events` & `GET /api/v1/risk/courier-events/{orderId}`
- `GET /api/v1/risk/pincodes/{pinCode}`
