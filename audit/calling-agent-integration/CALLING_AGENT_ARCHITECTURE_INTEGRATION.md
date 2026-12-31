# AI Calling Agent — Architecture Integration Report

**Date:** 2026-12-31  
**Scope:** Integrated NORTHSTAR Modular Monolith + Voice Gateway Architecture

---

## 1. End-to-End Integrated Architecture

```mermaid
flowchart LR
    UI["React 18 + Vite (:5173)<br/>CallingIntelligencePage · VoiceLabPage (/dev/voice-lab)"] -->|"JWT + Workspace RBAC"| SB["Spring Boot 3.4.3 (:8080)<br/>com.ordexa.calling.*"]
    SB -->|"Transactional Outbox (call_dispatches)"| DB["PostgreSQL / Supabase<br/>Flyway V1–V16"]
    SB -->|"HMAC-SHA256 Signed HTTP (SANDBOX / DRY_RUN)"| VS["voice-service (:3104)<br/>Express + SQLite Ledger"]
    VS -->|"LiveKit WebRTC / SIP"| LK["LiveKit Agents Worker<br/>Sarvam v4 + Silero VAD + Optional OpenAI"]
    VS -->|"HMAC-SHA256 Callbacks<br/>/api/v1/calling/webhooks/provider & /context"| SB
    SB -->|"PostCallIntelligenceService"| RTO["RTO_ENGINE_V2 + NBIE + Customer Graph"]
```

---

## 2. Backend Module Integration

1. **Order Intake & Lifecycle Synchronization:**
   - `OrderService` and `CanonicalOrderIngestionService` invoke `CallingEnrollmentService.enrollCanonicalOrder(...)` inside the order transaction, writing atomically to `call_sessions`, `call_attempts`, and `call_dispatches` (durable outbox).
   - `OrderService` calls `reconcileOrderLifecycle(...)` on status/payment updates and `revokeBeforeDelete(...)` before order deletion.
2. **Durable Outbox & Dispatch (`V12`–`V13`):**
   - `DispatchOutbox` + `DispatchCoordinator` + `DispatchWorker` guarantee lease-based idempotent claiming (`READY` -> `CLAIMED` -> `IN_FLIGHT` -> `ACCEPTED`/`UNKNOWN`/`CHECKING`/`REVIEW`), preventing duplicate dials across concurrent schedulers.
3. **Outcome Authorization & Business Actions (`V14`–`V16`):**
   - `CallingOutcomeAuthorization` and `CallingIntentPolicy` prevent unverified or untrusted voice callbacks from mutating canonical `Order` state without evidence.
   - `CallingBusinessActionService` manages operator-approved workflows: callback scheduling, cancellation approval, address update approval, Do-Not-Call opt-out (`VOICE_ONLY` vs `ALL_CHANNELS`), and human escalation assignment/resolution.
4. **RTO & NBIE Feedback Loop:**
   - `PostCallIntelligenceService` feeds verified call outcomes into `RtoRiskAssessmentService` (`RTO_ENGINE_V2`), `InterventionRecommendationService` (NBIE), and `CustomerBehaviouralEvent`.
5. **Isolated Developer Modules (`@Profile("!prod")`):**
   - `VoiceLabController` (`/api/v1/dev/voice-lab/*`) and `PstnPilotController` (`/api/v1/dev/pstn-pilot/*`) are disabled in `prod` and require `ADMIN` role + explicit feature flags.

---

## 3. Database Integration (`V12`–`V16`)

| Migration | Purpose |
|---|---|
| `V12__calling_dispatch_evidence.sql` | Adds `live_order_version` + check constraint on `call_attempts` |
| `V13__calling_dispatch_outbox.sql` | Adds `call_dispatches` durable outbox table with lease/due constraints & indexes |
| `V14__calling_business_actions.sql` | Adds `call_business_actions` table for durable operator review & action workflows |
| `V15__calling_opt_out_scope_and_timezone.sql` | Adds `merchant_timezone`, `opt_out_scope` (`VOICE_ONLY`/`ALL_CHANNELS`), provisional opt-out index, restoration audit fields |
| `V16__calling_review_only_default.sql` | Sets `auto_confirm_order_on_yes` default to `FALSE` for newly created merchant configurations |

---

## 4. Frontend Integration

- `CallingIntelligencePage.jsx` + `callingApi.js`: Integrates Business Action Queue KPIs, filterable action list, callback scheduler, cancellation/address/opt-out approval, escalation resolution, and contact eligibility restoration.
- `VoiceLabPage.jsx` (`/dev/voice-lab`, `ADMIN` minimum role) + `voiceLabApi.js`: Provides WebRTC/offline testing UI using `livekit-client` (`vendor-livekit` chunk).
