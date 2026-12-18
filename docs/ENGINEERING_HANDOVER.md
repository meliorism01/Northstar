# NORTHSTAR — Engineering Handover

**Date:** 18 December 2026 (Asia/Kolkata)  
**Active Branch:** `feat/calling-unified-cod-enrollment`  
**Latest Verified Phase 2D Code Checkpoint:** `455fa878945122251cdc21f935b673f8975d80d5`  
**Phase 2C Verified Baseline:** `46b9fc6769655b3b6d92148320525e4ade7344ad` (handover `ae8e165f88bde26bdb9bc1328bc73c998be3d480`, `feat/calling-durable-dispatch-v2`)  
**Preserved Phase 2C Draft Branch:** `953d6ee` (`feat/calling-durable-dispatch`, preserved untouched)  
**Phase 2B Verified Baseline:** `ea5049ba74adea7d45da856f662d23a4dbb0123c` (handover `1bb87ac`, `feat/calling-outcome-authorization`)  
**Phase 2A Baseline:** `eb1bcfe53445dbb672dfa4e96b10b30af74949f5` (`feat/calling-simulator-isolation`)  
**Original Main Baseline:** `5a48e833b04094fb0670a67d16a531a16f2e8df9` (`main`)

---

## 1. Current Architecture

- **Authoritative Core (`server/`):** Java 21, Spring Boot 3.4.3, Spring Security (stateless workspace JWT + RBAC), Hibernate 6.6 (`ddl-auto=validate`), Flyway (`V1`–`V13`), PostgreSQL 18.7. Spring Boot is the sole business decision-maker for canonical order ingestion, unified COD calling enrollment (`CallingEnrollmentService`), durable dispatch outbox state (`call_dispatches`), Phase 2B outcome authorization, deterministic 4-pillar RTO scoring, and NBIE rescue recommendations.
- **Unified COD Enrollment & Lifecycle Boundary (`CallingEnrollmentService`):**
  - Invoked inside the canonical persistence transaction across both `OrderService.createOrderForTenant` (Direct API + Direct CSV body/file) and `CanonicalOrderIngestionService.ingestValidatedOrder` (Unified Manual Intake, Staged CSV, Approved WhatsApp/OCR Drafts, Approved Qwen/Canonical Drafts, Shopify Webhooks & GraphQL Sync, WooCommerce Webhooks & REST Sync).
  - Enforces row-level `PESSIMISTIC_WRITE` serialization on `orders` (`lockByIdAndMerchantId`) and first-time workspace provisioning (`calling_configurations` & `merchant_risk_configurations`), admitting eligible `COD + CREATED + PENDING + UNFULFILLED` orders into `call_sessions` and `call_dispatches` (`READY`) atomically without external network calls during order creation.
  - Reconciles lifecycle updates (`PATCH` payment corrections, `POST /status`, `DELETE /orders/{id}`, Shopify/WooCommerce cancellation & fulfillment webhooks, Courier `DELIVERED` events) by idempotently enrolling newly eligible orders or immediately cancelling `READY` dispatches (`ORDER_INELIGIBLE`) and stopping active sessions.
- **Durable Dispatch Outbox (`DispatchOutbox`, `DispatchCoordinator`, `DispatchWorker`):**
  - 9-state outbox machine (`READY`, `CLAIMED`, `IN_FLIGHT`, `UNKNOWN`, `CHECKING`, `ACCEPTED`, `REJECTED`, `CANCELLED`, `REVIEW`) backed by `V13__calling_dispatch_outbox.sql` (`checksum = -2107061353`).
  - Claims due rows via `FOR UPDATE SKIP LOCKED` with 30s PostgreSQL `clock_timestamp()` leases and UUID `lease_token` fencing, executes external provider HTTP calls outside all DB transactions, and runs bounded 3-attempt (`2s`, `4s`, `8s`) read-only `STATUS` reconciliation before routing unresolved cases to `REVIEW`.
- **Frontend (`src/`):** React 18.3, Vite 6.4, Tailwind CSS, Zustand (`http://127.0.0.1:5173`, proxying `/api` to `http://127.0.0.1:8080`).
- **Voice Subsystem (`voice-service/`):**
  - Node 24 HTTP dispatch & status gateway (`src/server.js`, port `3104`, currently `DRY_RUN` with `liveCallsEnabled: false`) backed by a durable local SQLite WAL ledger (`src/lib/dispatch-ledger.js`, `synchronous=FULL`) scoped by `(account, tenant, request_key)` and `UNIQUE (account, attempt)`.
  - LiveKit Agents 1.2.6 worker (`src/livekit-worker.js`) + verification profile (`profiles/northstar-cod-verify/agent.js`) with deep-frozen symbol-sealed v2 capture payloads (`X-Northstar-Signature` + `X-Northstar-Evidence-Signature`) and bounded `202 PENDING_DISPATCH` redelivery.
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
| **Phase 2B — Outcome Authorization** | Complete (`ea5049b`) | `CallingOutcomeAuthorization` (`142/142` branches, 100%), `CallingIntentPolicy` (`118/123` branches, 95.93%; `150/150` multilingual synthetic TSV rows), recipient verification, negation/conditional blocks, human-review gates. |
| **Phase 2C — Durable Calling Dispatch** | Complete (`46b9fc6`) | 9-state `call_dispatches` outbox (`V13` checksum `-2107061353`), `94.29%` branch / `100%` line coverage across dispatch/claim/recovery classes, Node 24 SQLite WAL ledger (`28/28` tests, `100%` ledger coverage). |
| **Phase 2D — Unified COD Enrollment** | Complete (`455fa87`) | `365/365` executed Java tests passing (`1` Docker skip; `21/21` native PostgreSQL `:5433` concurrency/rollback/dispatch/E2E tests passing), `CallingEnrollmentService` at `96.88%` branch / `100.00%` line coverage (`94.57%` branch / `99.17%` line across all changed/new Java lines vs Phase 2C), all 10 order intake entrypoints unified, `WooCommerceOrderAdapter` `processing`/`on-hold`/`date_paid_gmt` fixed, `28/28` Node 24 tests, Vite build, and `22/22` Edge smoke + Calling UI isolation checks passing (`0` errors). |

---

## 3. Remaining Blockers & Operational Constraints

1. **Customer-Action Follow-Through & Post-Call RTO/NBIE Freshness (Phase 3A Scope):** Outcomes routed to `CALLBACK_REQUESTED`, `ADDRESS_MODIFICATION_REQUESTED`, and `REQUIRES_HUMAN_REVIEW` / `ESCALATED` preserve safety by avoiding unapproved order mutations, and now need structured operator resolution/rescheduling workflows plus unified V2 RTO/NBIE event-driven freshness and outreach de-duplication.
2. **Single-Host Gateway Ledger Topology:** `voice-service/src/lib/dispatch-ledger.js` uses single-host `node:sqlite` (`WAL`, `synchronous=FULL`) per `CALLING_PROVIDER_ACCOUNT` on local disk; multi-host active-active gateway scaling requires a shared distributed store.
3. **LiveKit Positive-Only Participant Lookup:** `livekit-server-sdk@2.15.1` lacks caller idempotency keys on `createSipParticipant` and `RoomServiceClient.getParticipant` only observes active room participants (`Recovery.POSITIVE_LOOKUP`); participant absence routes conservatively to `REVIEW` after 3 bounded checks.
4. **In-Flight Carrier Window:** Lifecycle revocation immediately cancels `READY` dispatches and blocks `CLAIMED` dispatches in `DispatchCoordinator.prepare`, but cannot recall a carrier call already `IN_FLIGHT`/`ACCEPTED` (Phase 2B `order_version` and `OrderStatus` guards block commercial mutations on callback).
5. **Live Telephony & Speech Validation:** `CALLING_PROVIDER=SANDBOX` and `CALLING_DISPATCH_MODE=DRY_RUN` remain enforced (`liveCallsEnabled: false`). Live SIP trunks, carrier audio, barge-in latency, and real-world spoken Hindi/Hinglish/English ASR accuracy remain unexercised.
6. **Workstation Hardware Block (`ai-service`):** Local CPU FP32 `Qwen3-VL-2B-Instruct` exceeds available RAM (~15.73 GiB usable RAM, integrated Intel Iris Xe GPU). Keep Qwen offline and outside the live voice pipeline until quantized CPU or remote inference is scheduled.
7. **Docker Unavailable Locally:** `PostgresTestcontainersIntegrationTest` skips via `disabledWithoutDocker`; native PostgreSQL suites execute directly against `127.0.0.1:5433`.

---

## 4. Exact Next Tasks (Recommended Phase 3A Starting Point)

1. **Typed Callback, Address-Review & Human-Escalation Workflows:**
   - Implement structured operator workflows for `CALLBACK_REQUESTED` (TRAI-DND-aware callback scheduling with bounded attempt caps), `ADDRESS_MODIFICATION_REQUESTED` (staged address-correction review before mutating canonical shipping address), and `REQUIRES_HUMAN_REVIEW` / `ESCALATED` specialist resolution.
2. **Event-Driven RTO V2 & NBIE Freshness + Outreach De-duplication:**
   - Recompute versioned V2 RTO risk assessments and NBIE intervention recommendations deterministically after committed call outcomes, courier events, and order corrections, ensuring NBIE never schedules duplicate outreach while COD verification is active or already resolved.
3. **Pre-Pilot Provider Activation, Recording & Disclosure Controls:**
   - Enforce explicit environment allowlists, recording-consent/retention metadata, and media-context PII minimization while keeping `SANDBOX` / `DRY_RUN` active and live SIP disabled until explicit pilot approval.
