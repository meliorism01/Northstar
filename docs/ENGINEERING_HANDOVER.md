# NORTHSTAR — Engineering Handover

**Date:** 18 December 2026 (Asia/Kolkata)  
**Active Branch:** `feat/calling-durable-dispatch-v2`  
**Latest Verified Phase 2C Code Checkpoint:** `46b9fc6769655b3b6d92148320525e4ade7344ad`  
**Phase 2B Verified Baseline:** `ea5049ba74adea7d45da856f662d23a4dbb0123c` (handover `1bb87ac`, `feat/calling-outcome-authorization`)  
**Preserved Phase 2C Draft Branch:** `953d6ee` (`feat/calling-durable-dispatch`, preserved untouched)  
**Phase 2A Baseline:** `eb1bcfe53445dbb672dfa4e96b10b30af74949f5` (`feat/calling-simulator-isolation`)  
**Original Main Baseline:** `5a48e833b04094fb0670a67d16a531a16f2e8df9` (`main`)

---

## 1. Current Architecture

- **Authoritative Core (`server/`):** Java 21, Spring Boot 3.4.3, Spring Security (stateless workspace JWT + RBAC), Hibernate 6.6 (`ddl-auto=validate`), Flyway (`V1`–`V13`), PostgreSQL 18.7. Spring Boot is the sole business decision-maker for order state, calling admission, durable dispatch outbox state (`call_dispatches`), Phase 2B outcome authorization, deterministic 4-pillar RTO scoring, and NBIE rescue recommendations.
- **Durable Dispatch Outbox (`server/src/main/java/com/ordexa/calling/service/`):**
  - 9-state outbox machine (`READY`, `CLAIMED`, `IN_FLIGHT`, `UNKNOWN`, `CHECKING`, `ACCEPTED`, `REJECTED`, `CANCELLED`, `REVIEW`) backed by `V13__calling_dispatch_outbox.sql` (`checksum = -2107061353`).
  - `DispatchOutbox` claims due work via `FOR UPDATE SKIP LOCKED` with 30s PostgreSQL `clock_timestamp()` leases and UUID `lease_token` fencing; `stop` and `escalate` immediately cancel unclaimed `READY` rows.
  - `DispatchCoordinator` re-verifies merchant/order/COD/version/phone/DNC/TRAI-DND/sibling-dispatch/`LIVE`-secret eligibility immediately before external dispatch, executes provider HTTP calls outside all DB locks (`DispatchWorker`), and runs bounded 3-attempt (`2s`, `4s`, `8s`) read-only `STATUS` reconciliation before routing unresolved cases to `REVIEW`.
- **Frontend (`src/`):** React 18.3, Vite 6.4, Tailwind CSS, Zustand. Proxies `/api` to `http://127.0.0.1:8080`.
- **Voice Subsystem (`voice-service/`):**
  - Node 24 HTTP dispatch & status gateway (`src/server.js`, port `3104`, currently `DRY_RUN` with `liveCallsEnabled: false`) backed by a durable local SQLite WAL ledger (`src/lib/dispatch-ledger.js`, `synchronous=FULL`) scoped by `(account, tenant, request_key)` and `UNIQUE (account, attempt)`.
  - LiveKit Agents 1.2.6 worker (`src/livekit-worker.js`) + verification profile (`profiles/northstar-cod-verify/agent.js`): Silero VAD, multilingual turn detection, OpenAI / Sarvam STT, `gpt-4o-mini` tool-only intent classifier (`toolChoice: 'required'` + 12s post-turn watchdog), Sarvam Bulbul v3 / ElevenLabs TTS, deep-frozen symbol-sealed v2 capture payloads (`X-Northstar-Signature` + `X-Northstar-Evidence-Signature`), and bounded `[0, 300, 1000, 3000, 8000, 15000]` ms redelivery on correlated HTTP `202 PENDING_DISPATCH` responses.
- **Intelligence Microservices:**
  - `ocr-service` (port `8091`): FastAPI + PaddleOCR CPU (`PP-OCRv5` EN + Devanagari) — running and verified locally.
  - `ai-service` (port `8092`): FastAPI + `Qwen/Qwen3-VL-2B-Instruct` — outside the voice loop; offline on this workstation due to CPU FP32 RAM limits.

---

## 2. Completed Milestones

| Milestone | Status | Verified Evidence |
|---|---|---|
| **Phase 0 — Local Environment** | Complete | Isolated PostgreSQL 18.7 (`:5433`, `northstar_phase0` & `ordexa_test_db`), Spring Boot (`:8080`), Vite (`:5173`), CPU OCR (`:8091`), `DRY_RUN` Voice Gateway (`:3104`). Untracked report preserved at `docs/LOCAL_DEVELOPMENT_BASELINE_REPORT.md`. |
| **Phase 1 — Technical Audit** | Complete | 13 audit reports preserved untracked under `docs/audit/`. |
| **Phase 2A — Simulator Isolation** | Complete (`eb1bcfe`) | Read-only `CallingSimulatorService` (`39/39` branches, 100%), zero external dispatch, zero canonical mutations (including `call_dispatches`), Node `/v1/calls/simulate-callback` retired (`404`). |
| **Phase 2B — Outcome Authorization** | Complete (`ea5049b`) | `CallingOutcomeAuthorization` (`142/142` branches, 100%), `CallingIntentPolicy` (`118/123` branches, 95.93%; `150/150` multilingual synthetic TSV rows), recipient verification, negation/conditional blocks, unattested `eventId` isolation, human-review gates. |
| **Phase 2C — Durable Calling Dispatch** | Complete (`46b9fc6`) | `360/360` executed Java tests passing (`1` Docker skip; `18` native PostgreSQL `:5433` concurrency/recovery/E2E tests passing), `94.29%` branch / `100.00%` line coverage across Phase 2C dispatch/claim/recovery classes (`93.26%` branch / `100.00%` line across all changed/new Java lines vs Phase 2B), `28/28` Node 24 tests passing (`100%` branch/line on `dispatch-ledger.js`, `90.94%` overall branch), clean `V1`->`V13` disposable DB migration + existing `V13` alignment verified (`checksum = -2107061353`), Vite production build + `22/22` Edge smoke + Calling UI isolation checks passing (`0` errors). |

---

## 3. Remaining Blockers & Operational Constraints

1. **Intake-to-Calling Enrollment Parity (Phase 2D Scope):** `OrderService.createOrder` (`POST /api/v1/orders`) publishes `OrderCreatedForCallingEvent` for immediate COD verification enrollment, whereas `CanonicalOrderIngestionService` routes (CSV bulk import, approved WhatsApp/AI drafts, Shopify, WooCommerce) currently require merchant sync rather than automatic transactional enrollment.
2. **Single-Host Gateway Ledger Topology:** `voice-service/src/lib/dispatch-ledger.js` uses single-host `node:sqlite` (`WAL`, `synchronous=FULL`) per `CALLING_PROVIDER_ACCOUNT` on local disk; multi-host active-active gateway scaling requires a shared distributed ledger/store.
3. **LiveKit Positive-Only Participant Lookup:** `livekit-server-sdk@2.15.1` has no caller idempotency key on `createDispatch` / `createSipParticipant`, and `RoomServiceClient.getParticipant` only observes active room participants (`Recovery.POSITIVE_LOOKUP`); participant absence cannot prove non-origination and routes conservatively to `REVIEW` after 3 bounded checks.
4. **Live Telephony & Speech Validation:** `CALLING_PROVIDER=SANDBOX` and `CALLING_DISPATCH_MODE=DRY_RUN` remain enforced (`liveCallsEnabled: false`). Live SIP trunks, carrier audio, barge-in latency, and real-world spoken Hindi/Hinglish/English ASR accuracy remain unexercised.
5. **Workstation Hardware Block (`ai-service`):** Local CPU FP32 `Qwen3-VL-2B-Instruct` exceeds available RAM (~15.73 GiB usable RAM, integrated Intel Iris Xe GPU). Keep Qwen offline and outside the live voice pipeline until quantized CPU or remote inference is scheduled.
6. **Docker Unavailable Locally:** `PostgresTestcontainersIntegrationTest` skips via `disabledWithoutDocker`; native PostgreSQL suites execute directly against `127.0.0.1:5433`.

---

## 4. Exact Next Tasks (Phase 2D Starting Point)

1. **Unified Intake-to-Calling Enrollment Parity:**
   - Audit all order creation and ingestion paths (`OrderService.createOrder`, `CanonicalOrderIngestionService` for CSV imports, approved OCR/WhatsApp drafts, Shopify webhooks, and WooCommerce webhooks) so every eligible COD order enrolls consistently into initial verification (independent of RTO risk score) with idempotent session/attempt admission inside the ingestion transaction.
2. **Duplicate & Re-Import Enrollment Idempotency:**
   - Ensure repeated webhook deliveries, CSV re-imports, or non-COD/already-confirmed orders never create duplicate `CallSession` or `call_dispatches` rows, and verify multi-tenant isolation and rollback behavior across all intake channels on PostgreSQL (`:5433`).
3. **Preserve Phase 2A–2C Guarantees:**
   - Keep `SANDBOX` / `DRY_RUN` active with real customer calling disabled, preserve `V1`–`V13` migrations untouched (introducing `V14` only if schema additions are strictly required), and retain all Phase 2A simulator isolation, Phase 2B outcome authorization, and Phase 2C durable outbox invariants.
