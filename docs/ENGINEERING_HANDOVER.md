# NORTHSTAR — Engineering Handover

**Date:** 18 December 2026 (Asia/Kolkata)  
**Active Branch:** `feat/calling-outcome-authorization`  
**Latest Verified Phase 2B Code Checkpoint:** `ea5049ba74adea7d45da856f662d23a4dbb0123c` (superseding partial Phase 2B commit `e7cc34c284e2e2edbe8715d244901dd0d7b7b2de`)  
**Phase 2A Baseline:** `eb1bcfe53445dbb672dfa4e96b10b30af74949f5` (`feat/calling-simulator-isolation`)  
**Original Main Baseline:** `5a48e833b04094fb0670a67d16a531a16f2e8df9` (`main`)

---

## 1. Current Architecture

- **Authoritative Core (`server/`):** Java 21, Spring Boot 3.4.3, Spring Security (stateless workspace JWT + RBAC), Hibernate 6.6 (`ddl-auto=validate`), Flyway (`V1`–`V12` on Phase 2B), PostgreSQL. Spring Boot is the sole business decision-maker for order state, calling sessions/attempts, deterministic 4-pillar RTO scoring, and NBIE rescue recommendations.
- **Frontend (`src/`):** React 18.3, Vite 6.4, Tailwind CSS, Zustand. Proxies `/api` to `http://127.0.0.1:8080`.
- **Voice Subsystem (`voice-service/`):**
  - Stateless Node.js HTTP dispatch gateway (`src/server.js`, port `3104`, currently `DRY_RUN` with live calling disabled).
  - LiveKit Agents 1.2.6 worker (`src/livekit-worker.js`) + verification profile (`profiles/northstar-cod-verify/agent.js`): Silero VAD, multilingual turn detection, OpenAI / Sarvam STT, `gpt-4o-mini` tool-only intent classifier (`toolChoice: 'required'` + 12s post-turn watchdog), Sarvam Bulbul v3 / ElevenLabs TTS.
  - Dual-HMAC v2 outcome proposal contract (`X-Northstar-Signature` + symbol-sealed `X-Northstar-Evidence-Signature` under separate `CALLING_EVIDENCE_SECRET`), `providerAccount` binding when configured, 4-turn and 6-turn bounded clarification dialogues, and deterministic Spring authorization (`CallingOutcomeAuthorization` + `CallingIntentPolicy`).
- **Intelligence Microservices:**
  - `ocr-service` (port `8091`): FastAPI + PaddleOCR CPU (`PP-OCRv5` EN + Devanagari) — running and verified locally.
  - `ai-service` (port `8092`): FastAPI + `Qwen/Qwen3-VL-2B-Instruct` — outside the voice loop; offline on this workstation due to CPU FP32 RAM limits.

---

## 2. Completed Milestones

| Milestone | Status | Verified Evidence |
|---|---|---|
| **Phase 0 — Local Environment** | Complete | Isolated PostgreSQL 18.7 (`:5433`, `northstar_phase0` & `ordexa_test_db`), Spring Boot (`:8080`), Vite (`:5173`), CPU OCR (`:8091`), `DRY_RUN` Voice Gateway (`:3104`).Untracked report preserved at `docs/LOCAL_DEVELOPMENT_BASELINE_REPORT.md`. |
| **Phase 1 — Technical Audit** | Complete | 13 audit reports preserved untracked under `docs/audit/`. |
| **Phase 2A — Simulator Isolation** | Complete (`eb1bcfe`) | Read-only `CallingSimulatorService` (`39/39` branches, 100%), zero external dispatch, zero canonical mutations, Node `/v1/calls/simulate-callback` retired (`404`). |
| **Phase 2B — Outcome Authorization** | Complete (`ea5049b`) | `307/307` executed Java tests passing (`1` Docker skip), `96.14%` branch coverage across changed Java lines vs Phase 2A (`CallingOutcomeAuthorization` `142/142` = 100%, `CallingIntentPolicy` `118/123` = 95.93%), `150/150` multilingual synthetic TSV rows passing, `19/19` Node tests passing (`100%` line / `96.22%` branch coverage), Vite production build passing, `22/22` Edge smoke checks + Calling UI policy/preview isolation checks passing (`0` browser errors). |

> **Preserved Unrelated Branch Note:** At takeover, uncommitted Phase 2C outbox draft work from Codex was found on branch `feat/calling-durable-dispatch` (`V13__calling_dispatch_outbox.sql` had already been applied to `northstar_phase0` and `ordexa_test_db` at 11:09–11:19 IST). That draft was preserved untouched on local commit `953d6ee` (`feat/calling-durable-dispatch`) without merging into Phase 2B. Flyway 10 validates `V1`–`V12` cleanly on `feat/calling-outcome-authorization` while treating applied `V13` as a future migration (`*:future`), requiring no `flyway repair` or historical SQL edits.

---

## 3. Remaining Blockers & Operational Constraints

1. **Pre-Dispatch Durability (Phase 2C Scope):** On `feat/calling-outcome-authorization`, `CallingWorkflowService.dispatchSessionInternal` still invokes the voice provider inline before durable attempt commit, gateway deduplication in `voice-service/src/server.js` is process-local (`recentDispatches` Map), and ambiguous HTTP dispatch timeouts lack active provider status reconciliation.
2. **Intake-to-Calling Enrollment Parity:** `OrderService.createOrder` publishes `OrderCreatedForCallingEvent`, whereas `CanonicalOrderIngestionService` (CSV, approved WhatsApp drafts, Shopify, WooCommerce) relies on merchant sync unless unified event publication is wired in a subsequent milestone.
3. **Live Telephony & Speech Validation:** `CALLING_PROVIDER=SANDBOX` and `CALLING_DISPATCH_MODE=DRY_RUN` remain enforced. Live SIP trunks (Vobiz/Twilio), LiveKit cloud rooms, carrier identity/consent compliance, and real PSTN ASR/TTS latency/accuracy are unexercised.
4. **Workstation Hardware Block (`ai-service`):** Local CPU FP32 `Qwen3-VL-2B-Instruct` exceeds available RAM (~15.73 GiB total usable RAM, integrated Intel Iris Xe GPU). Keep Qwen offline and outside the live voice pipeline until quantized CPU/remote inference is separately scheduled.
5. **Docker Unavailable Locally:** `PostgresTestcontainersIntegrationTest` skips via `disabledWithoutDocker`; native PostgreSQL concurrency and multi-tenant suites run directly against `127.0.0.1:5433/ordexa_test_db`.

---

## 4. Exact Next Tasks (Phase 2C Starting Point)

1. **Branch & Baseline Reconciliation:**
   - Start Phase 2C from verified Phase 2B `feat/calling-outcome-authorization` (`ea5049b`), selectively reviewing and rebasing/cherry-picking any sound components from the preserved Codex draft on `feat/calling-durable-dispatch` (`953d6ee`) **without** altering the already-applied `V13__calling_dispatch_outbox.sql` script or checksum.
2. **Transactional Pre-Dispatch Outbox & Exclusive Claiming:**
   - Persist the `CallAttempt` and durable dispatch outbox row (`READY`) inside the business transaction **before** any external HTTP call.
   - Claim due dispatches via bounded `FOR UPDATE SKIP LOCKED` leases outside long-held business locks, re-verifying order status/version, customer phone, DNC opt-out, merchant policy, and TRAI DND window immediately prior to origination.
3. **Durable Gateway Deduplication & Ambiguous Timeout Reconciliation:**
   - Replace gateway memory-only `recentDispatches` with durable idempotency storage keyed by `(merchantId, providerAccount, idempotencyKey)` and add signed read-only status reconciliation (`UNKNOWN` -> `CHECKING` -> `ACCEPTED` / `REVIEW`) so timeouts never trigger blind redials.
4. **Early Callback Ordering & End-to-End Fault Verification:**
   - Handle authenticated callbacks arriving while dispatch acknowledgement is still `IN_FLIGHT` / `UNKNOWN` without losing or fabricating evidence, keeping `CallingOutcomeAuthorization` + `CallingIntentPolicy` from Phase 2B (`ea5049b`) as the **sole** commercial mutation path.
   - Verify multi-worker claim contention, crash recovery, gateway restart deduplication, and lost-ACK scenarios on isolated PostgreSQL (`:5433`) while keeping `SANDBOX` / `DRY_RUN` active.
