# NORTHSTAR — AI Calling Agent Complete Test Report

**Verification Date:** 2026-12-31  
**Branch & Commit:** `main` (`31e57901c5e4ae906cc4bc68cc80b64b6b84fa9e`)

---

## 1. Component-by-Component Verification

| Component | Classification | Evidence |
|---|---|---|
| **A. Calling Enrollment** (`CallingEnrollmentService`) | **VERIFIED** | `CallingUnifiedEnrollmentIntegrationTest` (`2/2` pass), `CallingAgentIntegrationTest` (`39/39` pass), and live API `POST /api/v1/intake/manual` + `POST /api/v1/calling/sync-eligible-orders` (`newlyEnrolledOnResync=0`). |
| **B. Dispatch & Outbox** (`DispatchOutbox`, `DispatchCoordinator`, `DispatchWorker`) | **VERIFIED (H2 + Node Ledger)** / **PARTIALLY VERIFIED (Native PG)** | `CallingDispatchPolicyTest` (`32/32` pass), `CallingDispatchRegressionTest` (`6/6` pass), `voice-service` `dispatch.test.js` & `restart.test.js` pass. Native PG `CallingDispatchPostgresTest` skipped (`NORTHSTAR_TEST_PG_URL` unset). |
| **C. Voice Service** (`voice-service/`) | **VERIFIED (Offline/DRY_RUN)** / **BLOCKED (Live Providers)** | `100/100` offline Node.js tests pass (`94.28%` line coverage, `87.42%` branch coverage); `livekit-vobiz-preflight.mjs --offline` fails closed (`BLOCKED`, `callsPlaced=0`). Live Sarvam/OpenAI/LiveKit Cloud/Vobiz SIP calls are `BLOCKED` (no live credentials/KYC). |
| **D. AI Conversation Intelligence** (`intent-recognizer.js`, `dialogue-state.js`, `hybrid-routing-policy.js`, `spoken-reference.js`) | **VERIFIED (Offline)** | `CallingIntentPolicyTest` (`181/181` pass), `CallingPhase4CHybridPolicyTest` (`3/3` pass), `voice-service` Benchmark V2 (1,080 multilingual EN/HI/Hinglish scenarios) & adversarial safety tests pass. |
| **E. Outcome Authorization & Business Actions** (`CallingOutcomeAuthorization`, `CallingBusinessActionService`) | **VERIFIED** | `CallingOutcomeAuthorizationTest` (`6/6` pass), `CallingDndCallbackAndBusinessActionUnitTest` (`4/4` pass), live `GET /api/v1/calling/actions/summary` (`200`). |
| **F. Calling Security** (`CallingProdSecurityGuard`, `CallingWebhookRateLimitFilter`, `CallingWebhookController`) | **VERIFIED** | `CallingPhase4EHardeningTest` (`5/5` pass), `CallingWebhookControllerTest` (`3/3` pass), live unauth (`401`), cross-tenant (`404`), unsigned webhook (`401`), and hidden Voice Lab gateway (`503` when `VOICE_LAB_ENABLED=false`). |
| **G. Post-Call Intelligence** (`PostCallIntelligenceService`) | **VERIFIED (H2/Unit)** | `CallingAgentIntegrationTest` (`39/39` pass) & `Phase4And5RtoNbieIntegrationTest` (`1/1` pass). |
