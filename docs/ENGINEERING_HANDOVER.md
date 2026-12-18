# NORTHSTAR — Engineering Handover

**Date:** 18 December 2026 (Asia/Kolkata)  
**Active Branch:** `feat/calling-conversational-intelligence`  
**Latest Verified Phase 3A Code Checkpoint:** `92d498a5a85a0fcbc5abd04246159107db2351cc`  
**Phase 2D Verified Baseline:** `455fa878945122251cdc21f935b673f8975d80d5` (handover `644f8e7`, `feat/calling-unified-cod-enrollment`)  
**Phase 2C Verified Baseline:** `46b9fc6769655b3b6d92148320525e4ade7344ad` (handover `ae8e165f88bde26bdb9bc1328bc73c998be3d480`, `feat/calling-durable-dispatch-v2`)  
**Preserved Phase 2C Draft Branch:** `953d6ee` (`feat/calling-durable-dispatch`, preserved untouched)  
**Phase 2B Verified Baseline:** `ea5049ba74adea7d45da856f662d23a4dbb0123c` (handover `1bb87ac`, `feat/calling-outcome-authorization`)  
**Phase 2A Baseline:** `eb1bcfe53445dbb672dfa4e96b10b30af74949f5` (`feat/calling-simulator-isolation`)  
**Original Main Baseline:** `5a48e833b04094fb0670a67d16a531a16f2e8df9` (`main`)

---

## 1. Current Architecture

- **Authoritative Core (`server/`):** Java 21, Spring Boot 3.4.3, Spring Security (stateless workspace JWT + RBAC), Hibernate 6.6 (`ddl-auto=validate`), Flyway (`V1`–`V13`), PostgreSQL 18.7. Spring Boot is the sole business decision-maker for canonical order ingestion, unified COD calling enrollment (`CallingEnrollmentService`), durable dispatch outbox state (`call_dispatches`), post-verification order context (`POST /api/v1/calling/webhooks/context`), Phase 2B/3A outcome authorization (`CallingOutcomeAuthorization` + `CallingIntentPolicy`), deterministic 4-pillar RTO scoring, and NBIE rescue recommendations.
- **Conversational Voice Subsystem (`voice-service/`):**
  - Node 24 HTTP dispatch & status gateway (`src/server.js`, port `3104`, currently `DRY_RUN` with `liveCallsEnabled: false`) backed by a durable local SQLite WAL ledger (`src/lib/dispatch-ledger.js`, `synchronous=FULL`) scoped by `(account, tenant, request_key)` and `UNIQUE (account, attempt)`.
  - Explicit 13-state dialogue engine (`src/lib/dialogue-state.js`), Tier-1 deterministic English/Hindi/Hinglish/Devanagari contextual fast-path + selective Tier-2 LLM fallback (`src/lib/intent-recognizer.js`), correlated monotonic performance telemetry (`src/lib/telemetry.js`), verification agent profile (`profiles/northstar-cod-verify/agent.js`), and LiveKit worker runtime (`src/livekit-worker.js`).
  - Zero customer/order PII in LiveKit job metadata: only after recipient verification (`buyer full name + undisclosed order reference >= 6 chars`) does the worker retrieve sanitized order context via dual-signed `POST /api/v1/calling/webhooks/context` to answer customer questions and request explicit COD confirmation.
- **Unified COD Enrollment & Durable Dispatch (`CallingEnrollmentService`, `DispatchOutbox`, `DispatchCoordinator`, `DispatchWorker`):**
  - Atomic in-transaction enrollment across all 10 canonical order ingestion entrypoints into `call_sessions` and 9-state `call_dispatches` (`V13__calling_dispatch_outbox.sql`, `checksum = -2107061353`) with 30s PostgreSQL leases, `lease_token` fencing, and bounded `STATUS` reconciliation.
- **Frontend (`src/`):** React 18.3, Vite 6.4, Tailwind CSS, Zustand (`http://127.0.0.1:5173`, proxying `/api` to `http://127.0.0.1:8080`).
- **Intelligence Microservices:**
  - `ocr-service` (port `8091`): FastAPI + PaddleOCR CPU (`PP-OCRv5` EN + Devanagari) — running and verified locally.
  - `ai-service` (port `8092`): FastAPI + `Qwen/Qwen3-VL-2B-Instruct` — outside the voice loop; offline on this workstation due to CPU FP32 RAM limits.

---

## 2. Completed Milestones

| Milestone | Status | Verified Evidence |
|---|---|---|
| **Phase 0 — Local Environment** | Complete | Isolated PostgreSQL 18.7 (`:5433`, `northstar_phase0` & `ordexa_test_db`), Spring Boot (`:8080`), Vite (`:5173`), CPU OCR (`:8091`), `DRY_RUN` Voice Gateway (`:3104`). Untracked report preserved at `docs/LOCAL_DEVELOPMENT_BASELINE_REPORT.md`. |
| **Phase 1 — Technical Audit** | Complete | 13 audit reports preserved untracked under `docs/audit/`. |
| **Phase 2A — Simulator Isolation** | Complete (`eb1bcfe`) | Read-only `CallingSimulatorService` (`39/39` branches, 100%), zero external dispatch, zero canonical mutations, Node `/v1/calls/simulate-callback` retired (`404`). |
| **Phase 2B — Outcome Authorization** | Complete (`ea5049b`) | `CallingOutcomeAuthorization` + `CallingIntentPolicy`, `150/150` multilingual synthetic TSV rows, recipient verification, negation/conditional blocks, human-review gates. |
| **Phase 2C — Durable Calling Dispatch** | Complete (`46b9fc6`) | 9-state `call_dispatches` outbox (`V13` checksum `-2107061353`), `94.29%` branch / `100%` line coverage across dispatch/claim/recovery classes, Node 24 SQLite WAL ledger (`100%` ledger coverage). |
| **Phase 2D — Unified COD Enrollment** | Complete (`455fa87`) | `CallingEnrollmentService` (`96.88%` branch / `100.00%` line), all 10 canonical order intake entrypoints unified atomically, `WooCommerceOrderAdapter` `processing`/`on-hold`/`date_paid_gmt` fixed. |
| **Phase 3A — Conversational Intelligence & Voice Dialogue Engine** | Complete (`92d498a5a85a0fcbc5abd04246159107db2351cc`) | `393/393` executed Java tests (`1` Docker skip; `22/22` native PostgreSQL `:5433` tests including cross-process Node worker <-> Spring Boot <-> PostgreSQL E2E), `175/175` multilingual synthetic TSV cases (`150` Phase 2B + `25` multi-turn Phase 3A), `34/34` Node 24 tests (`dialogue-state.js` `96.88%`, `agent.js` `93.26%`, `telemetry.js` `92.00%`, `intent-recognizer.js` `91.74%`), `CallingOutcomeAuthorization` `99.49%` branch / `100%` line, `CallingIntentPolicy` `92.67%` branch / `100%` line, Vite build, and Edge smoke + Calling UI checks passing. |

---

## 3. Remaining Blockers & Operational Constraints

1. **Downstream Execution of Reviewable Proposals (Phase 3B Scope):** `CALLBACK_REQUEST`, `ADDRESS_CHANGE_REQUEST`, `OPT_OUT`, and `HUMAN_ASSISTANCE` emit validated `ActionProposal` contracts and safely route sessions to `ESCALATED` (`REQUIRES_HUMAN_REVIEW`), awaiting downstream callback scheduling, operator review actions, and event-driven V2 RTO/NBIE recomputation in Phase 3B.
2. **Local LiveKit WebRTC Runtime & Live Speech Providers:** `voice-service/node_modules` (`@livekit/agents`, `@livekit/rtc-node`) and a local `livekit-server` SFU binary are not installed in this offline workspace. `CALLING_PROVIDER=SANDBOX` and `CALLING_DISPATCH_MODE=DRY_RUN` remain enforced (`liveCallsEnabled: false`). Live SIP trunks, WebRTC browser audio (`browserPlayoutLatencyMs`), cloud STT/TTS network latencies, and noisy human speech remain to be benchmarked in staging.
3. **Single-Host Gateway Ledger & LiveKit Positive-Only Lookup:** `dispatch-ledger.js` uses single-host `node:sqlite` (`WAL`, `synchronous=FULL`) per `CALLING_PROVIDER_ACCOUNT`; `livekit-server-sdk@2.15.1` supports `Recovery.POSITIVE_LOOKUP` only (absent participant routes to `REVIEW` after 3 checks).
4. **Workstation Hardware Block (`ai-service`) & Docker Absence:** Local CPU FP32 `Qwen3-VL-2B-Instruct` exceeds ~15.73 GiB usable RAM and stays offline/outside the voice loop; Docker Desktop is unavailable locally (`PostgresTestcontainersIntegrationTest` skips cleanly while native `:5433` suites run directly).

---

## 4. Exact Next Tasks (Recommended Phase 3B Starting Point)

1. **Callback Rescheduling & TRAI-DND Window Execution:**
   - Convert validated `ActionProposal(CALLBACK_REQUEST, preferredWindow)` outcomes into bounded, TRAI-DND-compliant follow-up call scheduling (`MORNING` / `AFTERNOON` / `EVENING` / `LATER`) within `CallSession.maxAttempts`.
2. **Operator Review Workflow for Address Modification, Cancellation & Opt-Out:**
   - Implement merchant operator review endpoints and UI actions (`APPROVE` / `REJECT` with optimistic `order_version` locking) for `ADDRESS_CHANGE_REQUEST`, `CANCELLATION_REQUEST`, `WRONG_RECIPIENT`, and `OPT_OUT` proposals, persisting global customer DNC preferences only upon authorized confirmation/review.
3. **Event-Driven RTO V2 & NBIE Post-Call Integration:**
   - Recompute versioned V2 RTO risk scores and NBIE rescue recommendations immediately after committed call outcomes (`CONFIRMED`, `DELIVERY_DISPUTE`, `CALLBACK_REQUESTED`, `ESCALATED`, `NO_ANSWER` exhaustion) and suppress duplicate NBIE outreach while COD verification is active or resolved.
