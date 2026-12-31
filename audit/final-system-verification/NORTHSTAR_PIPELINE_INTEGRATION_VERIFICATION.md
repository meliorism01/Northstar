# NORTHSTAR — Pipeline Integration Verification Report

**Verification Date:** 2026-12-31  
**Live Runtime Tested:** Spring Boot `:8080` (`test` profile, `CALLING_PROVIDER=VOICE_SERVICE`, `CALLING_DISPATCH_MODE=DRY_RUN`) + `voice-service` `:3104` (`DRY_RUN`) + Vite `:5173`

---

## 1. Live End-to-End API Execution Evidence (`e2e_verify.py`)

| Step | Action | Observed Result | Classification |
|---|---|---|---|
| 1 | Register & Login Merchant A & Merchant B | `POST /api/v1/auth/register` (`201`), `POST /api/v1/auth/login` (`200`) | **VERIFIED** |
| 2 | Manual COD Order Intake (`Rohan Verma`, `₹1,198`, Noida `201309`) | `POST /api/v1/intake/manual` (`201`), `orderStatus=CREATED`, `paymentMethod=COD`, `rtoAssessment.totalRiskScore=34` (`MEDIUM`) | **VERIFIED** |
| 3 | Customer Intelligence Graph | `GET /api/v1/intelligence/overview` (`200`, `totalCustomers=1`) | **VERIFIED** |
| 4 | Four-Pillar RTO Risk Assessment | `POST /api/v1/risk/orders/{orderId}/assess` (`200`, `riskScore=34`, `riskBand=MEDIUM`) | **VERIFIED** |
| 5 | NBIE Evaluation | `POST /api/v1/interventions/orders/{orderId}/evaluate` (`200`) | **VERIFIED** |
| 6 | Automatic Calling Enrollment | `GET /api/v1/calling/sessions` (`200`, `status=DISPATCHING`) | **VERIFIED** |
| 7 | Idempotent Re-Sync | `POST /api/v1/calling/sync-eligible-orders?dispatchImmediate=true` (`200`, `newlyEnrolledOnResync=0`) | **VERIFIED** |
| 8 | Calling Business Actions Summary | `GET /api/v1/calling/actions/summary` (`200`, all 9 KPI fields present) | **VERIFIED** |
| 9 | Security & Tenant Isolation | Unauth `/calling/sessions` -> `401`; Cross-tenant `/orders/{orderId}` -> `404`; Unsigned webhook -> `401` | **VERIFIED** |
| 10 | Voice Lab Fail-Closed Gateway Check | `GET /api/v1/dev/voice-lab/status` -> `200`; `/telephony-preflight` -> `503` (`voice-service` `VOICE_LAB_ENABLED=false` hides `/voice-lab/*`) | **VERIFIED** |

---

## 2. Simulated Business Scenarios (Automated Test Coverage)

- **Scenario 1 (Successful COD Confirmation):** **VERIFIED** via `CallingAgentIntegrationTest` + `CallingOutcomeAuthorizationTest` + `voice-service` `worker-e2e.test.js`.
- **Scenario 2 (Customer Cancels Order):** **VERIFIED** via `CallingIntentPolicyTest` (`181` cases) + `CallingDndCallbackAndBusinessActionUnitTest` (requires operator approval in `CallingBusinessActionService`, never auto-cancels on unverified/ambiguous speech).
- **Scenario 3 (Customer Does Not Answer / Retry Policy):** **VERIFIED** via `CallingDispatchPolicyTest` (`32` tests) + `CallingDispatchRegressionTest` (`6` tests).
- **Scenario 4 (Invalid / Ambiguous Response):** **VERIFIED** via `CallingIntentPolicyTest` + `voice-service` `phase4d2b-r1-safety-and-parity.test.js` (clarification/escalation, zero false confirmations).
- **Scenario 5 (Infrastructure Failure & Restart Recovery):** **VERIFIED** via `voice-service` `dispatch.test.js` & `restart.test.js` (SQLite WAL ledger prevents duplicate dials on restart) + `CallingDispatchRegressionTest` (rollback never calls provider).
- **Scenario 6 (Concurrent Orders & Race Conditions):** **VERIFIED** via `CallingDispatchRegressionTest` (CyclicBarrier concurrent dispatchers dial only once) + `CallingPostgresConcurrencyTest` (written & compiles; native PG run `BLOCKED` locally without PG creds).
