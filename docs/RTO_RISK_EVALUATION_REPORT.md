# ORDEXA — RTO Risk Evaluation Report

## 1. Methodology & Safeguards

- Deterministic 4-pillar scoring (`RtoRiskScoringService` + `RtoRiskAssessmentService`, `RTO_ENGINE_V2`).
- Missing data is never coerced into high risk; insufficient PIN history reports `INSUFFICIENT_DATA`; generic cancellations are distinguished from courier-verified `RTO_DELIVERED` / `CUSTOMER_REFUSED`.

## 2. Historical Calibration Status

- `RtoCalibrationService` implements temporal separation on completed `DELIVERED` vs `RTO` orders with pre-dispatch assessments, computing Precision, Recall, F1, FPR, FNR, and per-band RTO rates.
- **Current Status:** `CALIBRATION_PENDING` in test/sandbox environments until sufficient historical completed `DELIVERED`/`RTO` orders are accumulated in production. No predictive accuracy is fabricated.
