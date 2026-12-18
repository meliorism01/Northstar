# NORTHSTAR — Phase 2C Durable Calling Dispatch Report

**Date:** 18 December 2026 (Asia/Kolkata)  
**Active Branch:** `feat/calling-durable-dispatch-v2`  
**Verified Phase 2C Implementation Commit:** `46b9fc6769655b3b6d92148320525e4ade7344ad` (branched from verified Phase 2B handover `1bb87ac` / code `ea5049ba74adea7d45da856f662d23a4dbb0123c`)  
**Preserved Draft Reference:** `feat/calling-durable-dispatch` (`953d6ee`, untouched)  
**Operating Mode:** Offline `SANDBOX` / `DRY_RUN` (`liveCallsEnabled: false`, zero external SIP/PSTN calls)

---

## 1. Reused Draft Components vs Integration Corrections

### Reused from preserved draft (`953d6ee`)
- **Database schema (`server/src/main/resources/db/migration/V13__calling_dispatch_outbox.sql`):** Exact file contents and Flyway checksum (`-2107061353`) preserved unchanged (`uq_attempt_dispatch` composite uniqueness on `call_attempts`, `call_dispatches` table, state/token/deadline `CHECK` constraints, and due/session/review indexes).
- **Outbox & worker primitives:** `DispatchState`, `DispatchWorker`, `DispatchOutbox`, `DispatchCoordinator`, `CallingQueueScheduler`, `HttpVoiceServiceCallingProvider`, `SandboxVoiceCallingProvider`, `VoiceCallingProvider`, `VoiceDispatchCommand`, and `CallSessionRepository.lockById` / `lockDueSessions`.
- **Node 24 gateway ledger & test harness:** `voice-service/src/lib/dispatch-ledger.js` (`node:sqlite` `DatabaseSync`, WAL, `synchronous=FULL`), `voice-service/test/fake-gateway.mjs`, `voice-service/test/restart.test.js`, `docker-compose.yml` (`voice_ledger` volume), `voice-service/Dockerfile` (`node:24-bookworm-slim`), and pinned `livekit-server-sdk` `2.15.1`.

### Corrections and hardening implemented during integration
1. **Preserved all Phase 2B (`ea5049b`) outcome & intent protections:** Retained `CallingOutcomeAuthorization` (`100%` branch coverage), `CallingIntentPolicy` (`150/150` multilingual synthetic rows, agent-disclosed reference block, 4-turn and 6-turn bounded clarification), `CallingWebhookController` (`northstar-dev-*` placeholder key rejection, `attested:`/`unattested:` replay digest isolation), and worker 12s classification watchdog + distinct spoken closings.
2. **Immediate `READY -> CANCELLED` closure on operator `stop` and `escalate`:** Added `DispatchState.READY -> CANCELLED` and `DispatchOutbox.cancelReadyForSession(...)` wired into `CallingWorkflowService.stopFurtherCalls` and `escalateToHuman` so unclaimed or DND-deferred `READY` rows close immediately (`OPERATOR_STOPPED` / `OPERATOR_ESCALATED`) rather than waiting for a future worker wake-up.
3. **Final pre-dispatch sibling & secret safety gates (`DispatchCoordinator.eligible`):** Added `DispatchOutbox.hasActiveOrAmbiguousSibling(sessionId, attemptId)` to block a second origination whenever a sibling attempt on the session is `IN_FLIGHT`, `UNKNOWN`, `CHECKING` or `ACCEPTED`, and enforced `LIVE` `webhookSecret` strength (`>= 32` chars, non-`northstar-dev-*`) immediately prior to `IN_FLIGHT` transition.
4. **Early callback (`202 PENDING_DISPATCH`) provider-account & tenant hardening (`CallingWorkflowService.early`):** Verified tenant match on `Order`/`Customer`, exact configured `providerAccount` agreement against both `OutcomeProposal.providerAccount` and `call_dispatches.provider_account`, and deterministic `voice-<account>-<attempt>` / `northstar-cod-<account>-<attempt>` bindings before reserving `PENDING_DISPATCH`.
5. **Unattested v2 `eventId` non-interference:** Rejected unattested v2 requests (`X-Northstar-Evidence-Signature` missing or invalid) with `UNTRUSTED_CAPTURE` **without** claiming `call_events.webhook_event_id`, ensuring an unattested delivery cannot poison or suppress a subsequent legitimate attested delivery carrying the same `eventId`.
6. **Deep-frozen capture snapshot & exact JSON byte seal (`agent.js`):** Froze every `transcriptTurns` entry and array (`Object.freeze`) and bound `Symbol('northstar.trustedCapture')` to the exact serialized JSON string (`proposal[CAPTURE_SEAL] === raw`) across the bounded `[0, 300, 1000, 3000, 8000, 15000]` ms `202 PENDING_DISPATCH` redelivery loop.
7. **Gateway pre-SIP room cleanup & account validation (`voice-service/src/server.js`):** Added best-effort `deleteDispatch` + `RoomServiceClient.deleteRoom` teardown if LiveKit agent dispatch exceeds the pre-SIP deadline before `createSipParticipant`, enforced `^[a-z0-9][a-z0-9_-]{1,31}$` account aliases in `LIVE` CLI startup, and enforced `providerAccount` matching on `DRY_RUN` legacy preview payloads.

---

## 2. State Machine & Transaction Boundaries

See [AI_CALLING_DISPATCH_STATE_MACHINE.md](AI_CALLING_DISPATCH_STATE_MACHINE.md) and [AI_CALLING_DISPATCH_RECOVERY_RUNBOOK.md](AI_CALLING_DISPATCH_RECOVERY_RUNBOOK.md) for full operational detail:

- **Tx 1 — Admission (`CallingWorkflowService.dispatchSessionInternal`):** Atomically persists `CallSession` (`DISPATCHING`), `CallAttempt` (`INITIATED`, `dispatch:<attempt-uuid>`), `DISPATCH_READY` event, and `call_dispatches` (`READY`, `order_version`, keyed `payload_digest`) **before** any external network I/O. Rollback leaves zero outbox rows and zero provider calls.
- **Tx 2 — Lease Acquisition (`DispatchOutbox.claim`, `REQUIRES_NEW`):** Claims one due row via `FOR UPDATE SKIP LOCKED`, assigns a fresh UUID `lease_token`, and sets a 30s lease deadline using PostgreSQL `clock_timestamp()`.
- **Tx 3 — Final Pre-Send Eligibility (`DispatchCoordinator.prepare`, `REQUIRES_NEW`):** Locks session, dispatch, merchant, order, customer and `CallingConfiguration`; re-verifies `ACTIVE` merchant, `VOICE_SERVICE`/`SANDBOX` config, `LIVE` secret strength, language, `CREATED`+`COD`+`PENDING`+`UNFULFILLED` order at `order_version`, E.164 phone match, customer DNC opt-out, sibling active/ambiguous dispatches, and TRAI DND window; stamps `started_at` and commits `IN_FLIGHT` before releasing DB locks.
- **External Provider Hop (`DispatchWorker.runOne`, no DB transaction):** Executes a single `DISPATCH` or read-only `STATUS` call outside all database transactions (`assertFalse(isActualTransactionActive)`).
- **Tx 4 — Fenced Finalization (`DispatchCoordinator.finish`, `REQUIRES_NEW`):** Re-verifies `lease_token` ownership before transitioning `IN_FLIGHT` / `CHECKING` to `ACCEPTED`, `REJECTED`, `UNKNOWN` (backoff `2s`, `4s`, `8s`, max 3 checks) or `REVIEW`. Late responses from superseded workers are ignored.
- **Tx 5 — Callback Authorization (`CallingWorkflowService.processProviderWebhook`):** Reserves `202 PENDING_DISPATCH` when an attested v2 callback arrives while `IN_FLIGHT`/`UNKNOWN`/`CHECKING`, and applies Phase 2B authorization only after `ACCEPTED`. Transport acceptance never confirms or cancels an order.

---

## 3. Provider Capability Limitations (`livekit-server-sdk@2.15.1`)

| Capability | Actual SDK Support | Phase 2C Handling |
|---|---|---|
| Caller idempotency key on `AgentDispatchClient.createDispatch` / `SipClient.createSipParticipant` | **Not supported** by SDK/RPC parameters | Enforced ahead of LiveKit in `dispatch-ledger.js` (`PRIMARY KEY (account, tenant, request_key)`, `UNIQUE (account, attempt)`) plus deterministic `northstar-cod-<account>-<attempt>` room and `voice-<account>-<attempt>` participant names. |
| Provider call / participant status lookup (`RoomServiceClient.getParticipant`) | **Positive-only** active room presence (`Recovery.POSITIVE_LOOKUP`) | Confirms `ACCEPTED` when participant `voice-<account>-<attempt>` is present in `northstar-cod-<account>-<attempt>`. Participant absence (404 / disconnected / never dialed) returns `503 STATUS_UNCONFIRMED` and transitions to `REVIEW` after 3 bounded checks—never treated as proof of non-origination. |
| Pre-SIP cancellation / teardown | `deleteDispatch` + `RoomServiceClient.deleteRoom` | Invoked best-effort only when agent setup times out **before** `createSipParticipant` is called. No post-SIP auto-hangup is claimed. |

---

## 4. Database Migration Compatibility

- **Preserved `V13__calling_dispatch_outbox.sql`:** Checksum `-2107061353` unchanged; zero historical migrations modified; `flyway repair` never executed; no `V14` required because `V13` constraints and indexes (`idx_dispatch_due`, `idx_dispatch_session`, `idx_dispatch_review`) natively support all Phase 2C queries and transitions.
- **Clean `V1` -> `V13` verification:** Provisioned disposable database `northstar_phase2c` on `127.0.0.1:5433` (`PostgreSQL 18.7`), migrated from `<< Empty Schema >>` through `V1`–`V13` (`Successfully validated 13 migrations`), passed all 15 native PostgreSQL concurrency/recovery tests in `CallingDispatchPostgresTest`, verified `flyway_schema_history` (`V1`–`V13` all `success = t`, `V13` checksum `-2107061353`), and dropped `northstar_phase2c`.
- **Upgrade/alignment verification on existing `V13` databases:** Verified against both `ordexa_test_db` (`CallingPostgresConcurrencyTest`: `Current version of schema "public": 13`, `Schema "public" is up to date`) and `northstar_phase0` (live Phase 2C Spring Boot startup on `:8080`: `Successfully validated 13 migrations`, Hibernate `ddl-auto=validate` passed with zero `future` migration warnings).

---

## 5. Verification & Coverage Evidence

### Test suite summary
- **Full Java suite (`mvnw package`):** **`360/360` executed tests passed**, `0` failures, `0` errors, `1` skipped (`PostgresTestcontainersIntegrationTest` — Docker unavailable locally; replaced by 18 native PostgreSQL `:5433` tests across `CallingPostgresConcurrencyTest` [3] and `CallingDispatchPostgresTest` [15, including `@RepeatedTest` concurrent scheduler/worker/early-callback races]).
- **Multilingual synthetic dataset:** **`150/150` TSV cases passed** (`CallingIntentPolicyTest`).
- **Phase 2A simulator isolation:** **`CallingSimulatorServiceTest` + `CallingSimulatorIsolationIntegrationTest` passed** (`0` external calls, `0` canonical table mutations including `call_dispatches`).
- **Node 24 `voice-service` suite (`node --test`):** **`28/28` tests passed**, `0` failures (includes real child-process gateway restart deduplication in `restart.test.js`, concurrent SQLite serialization, pre-SIP room cleanup, and `202 PENDING_DISPATCH` retry safety).
- **Frontend production build (`npm run build`):** Passed (`2400` modules transformed).
- **Live Edge browser smoke suites:** `browser-smoke.mjs --ocr` (`22/22` checks passed, `0` console/page/5xx errors) + Calling UI & sandbox preview isolation check passed.

### Branch & line coverage (JaCoCo `0.8.13` & Node 24 `--experimental-test-coverage`)

| Component / Scope | Branch Coverage | Line Coverage |
|---|---|---|
| `DispatchState.java` | `8/8` (**100.00%**) | `11/11` (**100.00%**) |
| `DispatchWorker.java` | `14/14` (**100.00%**) | `21/21` (**100.00%**) |
| `CallingQueueScheduler.java` | `8/8` (**100.00%**) | `22/22` (**100.00%**) |
| `DispatchOutbox.java` | `46/47` (**97.87%**) | `80/80` (**100.00%**) |
| `DispatchCoordinator.java` | `113/122` (**92.62%**) | `105/105` (**100.00%**) |
| `HttpVoiceServiceCallingProvider.java` | `42/46` (**91.30%**) | `78/78` (**100.00%**) |
| `SandboxVoiceCallingProvider` + `VoiceCallingProvider` | n/a (branchless) | `14/14` (**100.00%**) |
| **Phase 2C Java dispatch/claim/recovery set** | **`231/245` (94.29%)** | **`331/331` (100.00%)** |
| **All changed/new Java lines vs Phase 2B (`1bb87ac`)** | **`318/341` (93.26%)** | **`369/369` (100.00%)** |
| `CallingOutcomeAuthorization.java` (Phase 2B invariant) | `142/142` (**100.00%**) | `50/50` (**100.00%**) |
| `CallingIntentPolicy.java` (Phase 2B invariant) | `118/123` (**95.93%**) | `104/104` (**100.00%**) |
| `CallingWebhookController.java` | `38/40` (**95.00%**) | `45/45` (**100.00%**) |
| `CallingSimulatorService.java` (Phase 2A invariant) | `39/39` (**100.00%**) | `56/56` (**100.00%**) |
| `voice-service/src/lib/dispatch-ledger.js` | **100.00%** | **100.00%** |
| `voice-service/profiles/northstar-cod-verify/agent.js` | **97.81%** | **100.00%** |
| `voice-service/src/lib/signature.js` | **93.33%** | **100.00%** |
| `voice-service/src/server.js` | **89.41%** | **91.22%** |
| **`voice-service` overall** | **90.94%** | **96.25%** |

*Remaining uncovered branch notes:* The 14 missed branches across the 245-branch Java dispatch set are defensive guards on entities deleted mid-millisecond between `CallSession` lock and `em.find` (`merchant == null`, `order == null`, `customer == null`), clock expiry across an in-memory sub-millisecond statement (`!row.due().isAfter(time)`), and defensive null/IO fallback branches in `HttpVoiceServiceCallingProvider`; in `voice-service/src/server.js`, the uncovered lines (`39-42`, `196-205`) are the live LiveKit SDK network constructor and CLI entrypoint wrapper intentionally bypassed in offline testing.

---

## 6. Supported Guarantees & Outstanding Production Risks

- **Guaranteed offline:** Durable pre-dispatch PostgreSQL commit; multi-scheduler and multi-worker mutual exclusion (`FOR UPDATE SKIP LOCKED`); lease-token fencing against stale workers; single-host gateway restart idempotency (`node:sqlite` WAL `synchronous=FULL` per `CALLING_PROVIDER_ACCOUNT`); zero blind redials on timeout/5xx/lost-ACK; early attested callback correlation (`202 PENDING_DISPATCH`) without unattested `eventId` poisoning; and strict preservation of Phase 2A simulator isolation and Phase 2B outcome authorization.
- **Outstanding production risks & topology limits:**
  1. **Single-host gateway ledger topology:** `dispatch-ledger.js` guarantees crash-safe idempotency for a **single gateway process per `CALLING_PROVIDER_ACCOUNT` on local POSIX/NTFS disk**; it is not a distributed lock across multi-host active-active gateway replicas or network filesystems (NFS/SMB).
  2. **Pre-flight to carrier race window:** Although `DispatchCoordinator.prepare` rechecks order/customer/DNC/DND state immediately before setting `IN_FLIGHT`, an operator stop or order cancellation arriving *after* `prepare` commits and *during* the external HTTP/SIP setup cannot recall an already-originated carrier dial (though Phase 2B order-version and session-status checks still block any commercial mutation on callback).
  3. **LiveKit positive-only visibility & no exactly-once PSTN claim:** Because `livekit-server-sdk@2.15.1` lacks caller idempotency keys on `createSipParticipant` and `getParticipant` only reports active room presence, a crash between gateway SQLite reservation and carrier response—or a participant who hung up before `STATUS` ran—cannot prove non-delivery and routes conservatively to `REVIEW`.
  4. **Intake enrollment parity (Phase 2D scope):** `CanonicalOrderIngestionService` routes (CSV, WhatsApp draft approval, Shopify, WooCommerce) do not yet publish `OrderCreatedForCallingEvent` automatically on ingestion; unified intake enrollment is deferred to Phase 2D.
  5. **Live telephony & speech unexercised:** Real SIP trunks, carrier audio quality, barge-in timing, and real-world spoken Hindi/Hinglish/English ASR accuracy remain unverified offline (`SANDBOX` / `DRY_RUN` enforced).
