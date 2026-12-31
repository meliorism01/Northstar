# AI Calling Agent — End-to-End Pipeline Verification

**Date:** 2026-12-31  
**Runtime Posture During Verification:** `CALLING_PROVIDER=SANDBOX`, `CALLING_DISPATCH_MODE=DRY_RUN`, `CALLING_TELEPHONY_ENABLED=false`

---

## 1. Verified Business Workflow Stages

| Stage | Implementation | Verification Evidence | Status |
|---|---|---|---|
| 1. Order Creation / Ingestion | `OrderService`, `CanonicalOrderIngestionService`, `WooCommerceOrderAdapter` | `CallingUnifiedEnrollmentIntegrationTest`, `UnifiedOrderIntakeIntegrationAndSecurityTest` | **VERIFIED** |
| 2. Customer Identification & Intelligence | `CustomerService`, `CustomerIntelligenceService` | `CustomerIntelligenceIntegrationTest`, `CallingAgentIntegrationTest` | **VERIFIED** |
| 3. Four-Pillar RTO Risk Assessment | `RtoRiskScoringService`, `RtoRiskAssessmentService` | `Phase4And5RtoNbieIntegrationTest` | **VERIFIED** |
| 4. Durable Calling Enrollment & Outbox | `CallingEnrollmentService`, `DispatchOutbox`, `DispatchCoordinator`, `DispatchWorker` | `CallingDispatchRegressionTest`, `CallingDispatchPolicyTest` | **VERIFIED** |
| 5. Voice Gateway Dispatch (SANDBOX / DRY_RUN) | `SandboxVoiceCallingProvider`, `HttpVoiceServiceCallingProvider`, `voice-service/src/server.js` | `VoiceDispatchContractTest`, `voice-service` `dispatch.test.js` & `restart.test.js` | **VERIFIED** |
| 6. Speech, Dialogue & Intent Classification | `dialogue-state.js`, `intent-recognizer.js`, `hybrid-routing-policy.js`, `spoken-reference.js` | `100/100` offline `voice-service` tests (including 1,080-scenario Benchmark V2) | **VERIFIED (OFFLINE)** |
| 7. Signed Webhook & Outcome Authorization | `CallingWebhookController`, `CallingOutcomeAuthorization`, `CallingIntentPolicy` | `CallingWebhookControllerTest`, `CallingOutcomeAuthorizationTest`, `CallingIntentPolicyTest` | **VERIFIED** |
| 8. Operator Business Action Queue & Post-Call RTO/NBIE | `CallingBusinessActionService`, `PostCallIntelligenceService`, `CallingIntelligencePage.jsx` | `CallingDndCallbackAndBusinessActionUnitTest`, `CallingAgentIntegrationTest` | **VERIFIED** |
| 9. Live PSTN / SIP / Sarvam / LiveKit Cloud Calls | `PstnPilotController`, `livekit-vobiz-preflight.mjs` | Offline preflight fails closed (`overallStatus=BLOCKED`, `callsPlaced=0`) | **BLOCKED (EXTERNAL CREDS/KYC)** |
