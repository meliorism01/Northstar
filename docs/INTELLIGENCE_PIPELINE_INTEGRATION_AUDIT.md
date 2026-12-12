# ORDEXA — Intelligence Pipeline Integration Audit

## 1. Component Connectivity Matrix

| Component | Implemented | Connected | Runtime Verified |
|---|---|---|---|
| OCR (`ocr-service` + `com.ordexa.ocr`) | Yes | Yes | H2 MockMvc (`4/4`); live OCR microservice not started in final pass |
| Conversation Reconstruction (`ConversationReconstructionService`) | Yes | Yes | Verified in `AiIntelligenceIntegrationAndSecurityTest` & `EndToEndIntelligencePipelineTest` |
| Qwen (`ai-service` `Qwen/Qwen3-VL-2B-Instruct`) | Yes | Yes | Live GPU `pytest` (`5/5` passed on RTX 4050); Spring tests used mocked `QwenAiClient` |
| AI Output Validation (`AiOutputValidationService`) | Yes | Yes | Verified in `CanonicalValidationEngineIntegrationTest` (`2/2`) |
| Canonical Mapping (`OrderNormalizationService`, `OrderDraftService`) | Yes | Yes | Verified in `EndToEndIntelligencePipelineTest` |
| Canonical Validation (`CanonicalValidationOrchestrator`) | Yes | Yes | Verified in `CanonicalValidationEngineIntegrationTest` (`2/2`) |
| Customer Intelligence (`CustomerIntelligenceService`) | Yes | Yes | Verified via `CanonicalOrderIngestionService` + `CustomerBehaviouralEvent` |
| RTO Risk Engine (`RtoRiskScoringService` + `RtoRiskAssessmentService`) | Yes | Yes | Verified `HIGH`, `MEDIUM`, `LOW`, determinism & persistence |
| NBIE (`InterventionEngineService` + `WhatsAppRescueService` + `RescueAnalyticsService`) | Yes | Yes | Verified in `Phase4And5RtoNbieIntegrationTest` & `EndToEndIntelligencePipelineTest` |
| Frontend (`OrderIntakePage`, `OrdersPage`, `RescueCentrePage`) | Yes | Yes | `npm run build` passed (`10.86 s`); live browser QA not run without Supabase `.env` |
| Supabase (`V1`–`V11`) | Yes | Pending `.env` | H2 PostgreSQL compatibility verified; Docker Testcontainers `1` skipped |

## 2. Issues Discovered & Repaired During Audit

1. **Risk Band Threshold Mismatch:** `RtoRiskScoringService` used `HIGH >= 55`, `MEDIUM >= 25`, `LOW < 25`, whereas `MerchantRiskConfiguration` & `V11` defaulted to `29`/`59`. Aligned `MerchantRiskConfiguration` & `V11` to `low_band_max_score = 24` and `medium_band_max_score = 54`.
2. **Ingested Orders Missing Persistent `rto_risk_assessments` Row:** `CanonicalOrderIngestionService.assessRtoNonBlocking(...)` previously computed in-memory `RtoRiskAssessmentDto` without persisting to `rto_risk_assessments`. Wired `RtoRiskAssessmentService.assessAndPersist(...)` inside `assessRtoNonBlocking(...)`.
3. **Frontend `OrdersPage.jsx` Missing Live Backend Risk & NBIE Panel:** Connected `OrdersPage.jsx` Order Detail Drawer to `/api/v1/risk/orders/{id}`, `/history`, `/assess`, and `/api/v1/nbie/orders/{id}/recommend`.
