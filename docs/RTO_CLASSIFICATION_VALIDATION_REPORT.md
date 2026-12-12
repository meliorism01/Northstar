# ORDEXA — RTO Risk Classification Validation Report

## 1. Threshold & Determinism Verification

- **Configured Thresholds (`RtoRiskScoringService` & `MerchantRiskConfiguration`):**
  - `HIGH`: `55 – 100`
  - `MEDIUM`: `25 – 54`
  - `LOW`: `0 – 24`
- **Determinism:** `EndToEndIntelligencePipelineTest` verified identical inputs produce identical `totalRiskScore` and `riskBand` across repeated invocations.

## 2. Verified Classifications (`EndToEndIntelligencePipelineTest` & `Phase4And5RtoNbieIntegrationTest`)

- **HIGH Classification:** New high-ticket COD order (`INR 3200.00`) with incomplete short address (`Sec 62 201301`) and pending confirmation scored `>= 55` → `HIGH`, persisted to `rto_risk_assessments` (`RTO_ENGINE_V2`).
- **MEDIUM Classification:** First-time COD order (`INR 1500.00`) with complete landmarked address and pending confirmation scored `32` (`25–54`) → `MEDIUM`.
- **LOW Classification:** Returning loyal customer (`2` delivered orders, `0` cancellations) with prepaid payment and complete address scored `< 25` → `LOW`, and NBIE returned `NO_INTERVENTION`.
- **Unanswered Call Guard:** `CallSession` unanswered/null does not emit `REPEATED_COD_REFUSAL`.
