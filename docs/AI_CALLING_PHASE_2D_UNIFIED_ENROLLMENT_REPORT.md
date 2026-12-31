# NORTHSTAR — Phase 2D Unified COD Enrollment & Order Lifecycle Integration Report

**Date:** 18 December 2026 (Asia/Kolkata)  
**Active Branch:** `feat/calling-unified-cod-enrollment`  
**Verified Phase 2D Implementation Commit:** `455fa878945122251cdc21f935b673f8975d80d5` (branched from verified Phase 2C handover `ae8e165f88bde26bdb9bc1328bc73c998be3d480` / code `46b9fc6769655b3b6d92148320525e4ade7344ad`)  
**Operating Mode:** Offline `SANDBOX` / `DRY_RUN` (`liveCallsEnabled: false`, zero external SIP/PSTN calls)

---

## 1. Canonical Order Ingestion Audit & Original Enrollment Gap

Every canonical `Order` in NORTHSTAR is persisted through one of two persistence boundaries:

| # | Ingestion Path | Entry Point | Validation & Dedup | Canonical Persistence Boundary | Pre-Phase 2D Enrollment | Phase 2D Status |
|---|---|---|---|---|---|---|
| 1 | Direct Order API | `POST /api/v1/orders` | Bean validation + `resolveUniqueOrderNumber` (`uq_orders_merchant_order_num`) | `OrderService.createOrderForTenant` | Enrolled via `@EventListener` | **Unified & atomic** |
| 2a | Direct CSV Body | `POST /api/v1/orders/import-csv` | Row parsing + order-number dedup | `CsvOrderImportService` -> `OrderService.createOrderForTenant` | Enrolled via `@EventListener` | **Unified & atomic** |
| 2b | Direct CSV Multipart | `POST /api/v1/orders/import-csv/file` | Multipart CSV parsing + order-number dedup | `CsvOrderImportService` -> `OrderService.createOrderForTenant` | Enrolled via `@EventListener` | **Unified & atomic** |
| 3 | Unified Manual Intake | `POST /api/v1/intake/manual` (`saveAsDraft=false`) | `OrderValidationEngine` + `OrderDeduplicationService` | `ManualOrderIntakeService` -> `CanonicalOrderIngestionService.ingestValidatedOrder` | **Missing (bypassed)** | **Fixed & verified** |
| 4 | Staged / Mapped CSV | `POST /api/v1/intake/csv/{jobId}/process` | Preview/mapping + `OrderValidationEngine` + SHA-256 fingerprint dedup | `CsvIntakeService` -> `CanonicalOrderIngestionService.ingestValidatedOrder` | **Missing (bypassed)** | **Fixed & verified** |
| 5 | Approved WhatsApp / OCR Draft | `POST /api/v1/intake/whatsapp/drafts/{id}/approve` | Operator review + `DraftCanonicalValidationService` | `OrderDraftService.approveDraft` -> `CanonicalOrderIngestionService.ingestValidatedOrder` | **Missing (bypassed)** | **Fixed & verified** |
| 6 | Approved Canonical / Qwen Draft | `POST /api/v1/intake/drafts/{draftId}/approve` | Operator review + `DraftCanonicalValidationService` | `OrderDraftService.approveDraft` -> `CanonicalOrderIngestionService.ingestValidatedOrder` | **Missing (bypassed)** | **Fixed & verified** |
| 7a | Shopify Order Webhook | `POST /api/v1/integrations/shopify/webhooks/orders` (`orders/create`) | HMAC-SHA256 + `WebhookEventRecord` + `(merchant, store, externalOrderId)` | `ShopifyIntegrationService` -> `CanonicalOrderIngestionService.ingestValidatedOrder` | **Missing (bypassed)** | **Fixed & verified** |
| 7b | Shopify GraphQL Sync | `POST /api/v1/integrations/shopify/sync` | Store ownership + `(merchant, store, externalOrderId)` | `ShopifyIntegrationService` -> `CanonicalOrderIngestionService.ingestValidatedOrder` | **Missing (bypassed)** | **Fixed & verified** |
| 8a | WooCommerce Order Webhook | `POST /api/v1/integrations/woocommerce/webhooks/orders` (`order.created`) | HMAC-SHA256 + `WebhookEventRecord` + `(merchant, store, externalOrderId)` | `WooCommerceIntegrationService` -> `CanonicalOrderIngestionService.ingestValidatedOrder` | **Missing + status bug** | **Fixed & verified** |
| 8b | WooCommerce REST Sync | `POST /api/v1/integrations/woocommerce/sync` | Store ownership + `(merchant, store, externalOrderId)` | `WooCommerceIntegrationService` -> `CanonicalOrderIngestionService.ingestValidatedOrder` | **Missing + status bug** | **Fixed & verified** |

### Red-phase regression reproduction
Before applying production fixes, `CallingUnifiedEnrollmentIntegrationTest` was executed against the unmodified Phase 2C baseline:
- `POST /api/v1/orders` (`DIR-1499`, ₹1,499 COD) created a `CallSession` and `READY` `call_dispatches` row.
- `POST /api/v1/intake/manual` (`MINT-1499`, ₹1,499 COD, `saveAsDraft=false`) failed immediately with `java.util.NoSuchElementException: No value present` on `callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, manualIntakeOrderId)`, confirming that `CanonicalOrderIngestionService` neither invoked calling enrollment nor published `OrderCreatedForCallingEvent`.
- Additionally, `WooCommerceOrderAdapter` mapped newly placed unpaid WooCommerce COD orders (`"status": "processing"` or `"on-hold"` under `WC_Gateway_COD`) to `OrderStatus.PROCESSING` rather than `OrderStatus.CREATED`, and only inspected `date_paid` (ignoring `date_paid_gmt`).

---

## 2. Shared Enrollment Architecture & Domain Distinction

### Authoritative shared service
`CallingEnrollmentService` (`server/src/main/java/com/ordexa/calling/service/CallingEnrollmentService.java`) is the single authoritative boundary for initial COD verification enrollment and order-lifecycle reconciliation:
- `isEligibleForInitialVerification(Order)`: canonical predicate requiring `paymentMethod == COD`, `orderStatus == CREATED`, `paymentStatus == PENDING`, and `fulfillmentStatus == UNFULFILLED`.
- `enrollCanonicalOrder(merchantId, orderId, autoAdmitIfPermittedWindow)`: flushes the caller's persistence context and delegates to `CallingWorkflowService.enrollLockedCanonicalOrder(...)` inside the **same database transaction**.
- `reconcileOrderLifecycle(order, actor, reason)`: idempotently enrolls an order if a lifecycle update makes it newly eligible (e.g., `COD + CREATED` corrected from `PAID` to `PENDING`), or immediately revokes pending calling/outbox work when an order ceases to be eligible.
- `revokeBeforeDelete(merchantId, orderId, actor)`: locks, cancels `READY` dispatches, records audit history, flushes, and detaches `CallSession` before `OrderService.deleteOrder` executes `DELETE FROM orders` (`ON DELETE CASCADE`).

Both canonical creation boundaries (`OrderService.createOrderForTenant` and `CanonicalOrderIngestionService.ingestValidatedOrder`) invoke `callingEnrollmentService.enrollCanonicalOrder(merchantId, saved.getId(), true)` directly and publish `OrderCreatedForCallingEvent` (`@Order(100)`, idempotent no-op when already enrolled, enabling downstream `@Order(200)` NBIE listeners to observe the newly created `CallSession`).

### Enrollment vs. Session vs. Attempt vs. Dispatch

| Concept | Persistence / Identity | Cardinality & Purpose |
|---|---|---|
| **Enrollment** | `CallingEnrollmentService.enrollCanonicalOrder` | Deterministic admission check performed when a canonical `Order` is created or transitions into COD verification eligibility. Never contacts external providers. |
| **`CallSession`** | `call_sessions` (`uq_call_sessions_merchant_order`, `cod-verify:<merchantId>:<orderId>`) | **At most 1 per `(merchant_id, order_id)`**. Tracks verification lifecycle (`QUEUED`, `DISPATCHING`, `IN_PROGRESS`, `RETRY_SCHEDULED`, `COMPLETED`, `ESCALATED`, `STOPPED`, `FAILED`), snapshots initial 4-pillar RTO score/band, and bounds total attempts (`max_attempts`). |
| **`CallAttempt`** | `call_attempts` (`uq_call_attempts_session_num`, `uq_call_attempts_idempotency`) | **1..N (`<= max_attempts`) per `CallSession`**. Represents one numbered outbound dial attempt (`#1` initial call, `#2..#N` legitimate backoff or operator retries after `NO_ANSWER`/`BUSY`). |
| **Dispatch** | `call_dispatches` (`attempt_id` PK, `UNIQUE (merchant_id, provider_account, request_key)`) | **1:1 with `CallAttempt`** (`dispatch:<attempt-uuid>`). Durable 9-state transport outbox & lease record (`READY` -> `CLAIMED` -> `IN_FLIGHT` -> `ACCEPTED` / `UNKNOWN` / `CHECKING` / `REJECTED` / `CANCELLED` / `REVIEW`) claimed asynchronously by `DispatchWorker` outside the order transaction. |

---

## 3. Transaction Boundaries, Concurrency & Idempotency Guarantees

1. **Atomic In-Transaction Admission (Zero External Calls on Intake):**
   - Canonical `Order` persistence, `CallSession` creation, `CallAttempt #1` reservation, and `call_dispatches` (`READY`) insertion commit or roll back in **one database transaction**.
   - **Order rollback** rolls back `CallSession`, `CallAttempt`, and `call_dispatches` (`0` orphan rows).
   - **Enrollment failure** rolls back the `Order` transaction so a committed eligible COD order never silently loses its initial verification enrollment.
   - **Batch isolation:** Removed outer `@Transactional` wrappers on multi-row batch loops (`CsvIntakeService.processCsvImport`, `ShopifyIntegrationService.synchronizeOrders`, `WooCommerceIntegrationService.synchronizeOrders`) so each row commits or rolls back in its own `ingestValidatedOrder` transaction without poisoning valid sibling rows.
2. **Row-Level Serialization & First-Workspace Burst Safety:**
   - `OrderRepository.lockByIdAndMerchantId` (`PESSIMISTIC_WRITE`) serializes concurrent enrollment calls targeting the same `(merchantId, orderId)` before checking `call_sessions`, backed by `uq_call_sessions_merchant_order` and `uq_call_sessions_idempotency`.
   - Both `CallingWorkflowService.getOrCreateConfigEntity` (`calling_configurations`) and `MerchantRiskConfigurationService.getOrCreateForMerchant` (`merchant_risk_configurations`) acquire a `PESSIMISTIC_WRITE` lock on `Merchant` + double-checked `saveAndFlush` on first-time workspace provisioning, eliminating PostgreSQL `uq_calling_cfg_merchant` and `uq_merch_risk_cfg` unique-constraint aborts under concurrent first-order bursts.
3. **Preservation of Legitimate Retries:**
   - Duplicate order submissions, CSV re-imports, replayed webhooks, repeated metadata `PATCH` calls, and repeated RTO recalculations never create a second `CallSession` or duplicate initial attempt, while legitimate retry attempts (`attempt #2..max_attempts` after `BUSY`/`NO_ANSWER` or authorized operator `/retry`) continue through the existing `CallSession` and `DispatchOutbox` state machine.
4. **Controlled Historical Backfill Policy:**
   - Phase 2D does **not** automatically backfill or dial historical orders on startup or migration (`V1`–`V13` unchanged; no `V14` migration needed). Existing workspace orders are enrolled only when an authenticated `OPERATOR+` explicitly invokes `POST /api/v1/calling/sync-eligible-orders`.

---

## 4. Eligibility, Draft Isolation & Lifecycle Revocation

- **RTO Risk Independence:** `LOW`, `MEDIUM`, and `HIGH` risk COD orders all enroll identically once (`rto_risk_score_snapshot` and `rto_risk_band_snapshot` recorded on `CallSession` without suppressing `LOW` or duplicating `HIGH`). RTO and NBIE scoring formulas remain untouched.
- **Drafts & Ineligible Data Excluded:** Unapproved WhatsApp/OCR drafts, unapproved Qwen/AI drafts, `saveAsDraft=true` manual drafts, rejected drafts, failed CSV rows, prepaid/UPI/card orders, paid COD orders (`date_paid` / `date_paid_gmt` / `set_paid`), and failed/cancelled storefront orders create **zero** `CallSession` or `call_dispatches` rows.
- **Policy Edge Cases:**
  - *Customer DNC opt-out:* Records `CallSession` in `STOPPED` (`doNotCallFurther=true`, `0` attempts, `0` dispatches).
  - *Invalid/unroutable phone:* Records `CallSession` in `COMPLETED` (`finalOutcome=INVALID_NUMBER`, `0` attempts, `0` dispatches).
  - *Outside permitted calling window (TRAI DND):* Enrolls `CallSession` in `QUEUED` with `nextAttemptAt` deferred to the next permitted IST window (`0` immediate dispatches until due).
  - *Merchant calling disabled:* Records `CallSession` in `STOPPED` (`ENROLLED_PAUSED`, `0` attempts, `0` dispatches).
- **Lifecycle Transitions & Immediate Revocation:**
  - Transitioning a `COD + CREATED` order from `PAID` -> `PENDING` via `PATCH /api/v1/orders/{id}` idempotently enrolls it once.
  - Transitioning an order out of eligibility (`POST /api/v1/orders/{id}/status` -> `CONFIRMED`/`CANCELLED`, `PATCH` -> `PAID`, `DELETE /api/v1/orders/{id}`, Shopify `orders/cancelled` / `orders/updated` / `fulfillments/*` webhooks, WooCommerce `order.updated` / `order.deleted` webhooks, or Courier `DELIVERED` events) immediately cancels unclaimed `READY` outbox rows (`ORDER_INELIGIBLE`) and stops active non-terminal sessions (`STOPPED`, `doNotCallFurther=true`), complemented by `DispatchCoordinator.prepare`'s pre-flight eligibility check and `CallingWorkflowService.manualRetryOrDispatch`'s order-eligibility guard (`422`).

---

## 5. Verification, Coverage & Database Status

### Automated verification results
- **Complete Java Maven suite (`mvnw package`):** **`365/365` executed tests passed**, `0` failures, `0` errors, `1` skipped (`PostgresTestcontainersIntegrationTest` — Docker unavailable locally).
- **Native PostgreSQL 18.7 (`127.0.0.1:5433`) integration & concurrency suites:** **`21/21` passed** across:
  - `CallingUnifiedEnrollmentPostgresTest` (`3/3` — 8-thread concurrent same-order enrollment race, 4-thread brand-new workspace burst, outer transaction rollback, enrollment fault rollback on `/intake/manual` & `/orders`, cross-tenant isolation, simulator-to-live `409` block, DNC retry block, Shopify cancellation webhook revocation, `DELETE /orders/{id}` cascade, worker restart recovery, and `BUSY` -> retry `#2` preservation).
  - `CallingDispatchPostgresTest` (`15/15` — Phase 2C multi-scheduler/multi-worker/fencing/early-callback/E2E suite).
  - `CallingPostgresConcurrencyTest` (`3/3` — Phase 2B concurrent outcome serialization suite).
- **Phase 2D functional matrix (`CallingUnifiedEnrollmentIntegrationTest`):** **`2/2` passed** covering all 10 concrete ingestion entrypoints (`₹1,499` COD orders), full E2E worker -> fake provider -> attested Hindi Phase 2B `CONFIRMED` authorization -> `GET /orders/{id}` & `GET /calling/sessions/{id}`, `LOW`/`MEDIUM`/`HIGH` risk bands, first-time vs repeat customers, DNC, invalid phone, TRAI DND deferral, paused merchant, OCR/Qwen/manual drafts, partial CSV batch failure, duplicate CSV/webhook replays, Shopify fulfillment & WooCommerce cancellation & Courier `DELIVERED` revocations, and `PAID -> PENDING` transitions.
- **Phase 2A & 2B regressions:** Simulator isolation (`100%`), outcome authorization (`100%`), and **`150/150` multilingual synthetic TSV cases** passed.
- **Node 24 `voice-service` suite:** **`28/28` passed** (`91.47%` branch, `95.94%` line).
- **Frontend production build & live Edge browser smoke:** `npm run build` passed (`2400` modules); `browser-smoke.mjs --ocr` (`22/22` stages) and Calling UI sandbox isolation check passed with `0` browser/console/5xx errors.
- **Database migrations:** `V1`–`V13` validated on `northstar_phase0` and `ordexa_test_db` (`V13` checksum `-2107061353` preserved untouched; zero migrations rewritten; `flyway repair` never run).

### JaCoCo `0.8.13` branch & line coverage

| Component / Scope | Branch Coverage | Line Coverage |
|---|---|---|
| `CallingEnrollmentService.java` (new Phase 2D boundary) | **`31/32` (96.88%)** | **`28/28` (100.00%)** |
| `WooCommerceOrderAdapter.java` (Phase 2D changed lines) | **`19/20` (95.00%)** | **`12/12` (100.00%)** |
| `CallingWorkflowService.java` (Phase 2D changed/new lines) | **`35/38` (92.11%)** | **`45/46` (97.83%)** |
| `MerchantRiskConfigurationService.java` (Phase 2D changed lines) | **`2/2` (100.00%)** | **`6/6` (100.00%)** |
| `OrderService`, `CanonicalOrderIngestionService`, `ShopifyIntegrationService`, `WooCommerceIntegrationService`, `CourierEventNormalizationService` (Phase 2D changed lines) | branchless (`100%`) | **`28/28` (100.00%)** |
| **All changed/new Java lines vs Phase 2C (`ae8e165`)** | **`87/92` (94.57%)** | **`119/120` (99.17%)** |
| `CallingSimulatorService.java` (Phase 2A invariant) | `39/39` (**100.00%**) | `55/55` (**100.00%**) |
| `CallingOutcomeAuthorization.java` (Phase 2B invariant) | `142/142` (**100.00%**) | `50/50` (**100.00%**) |
| `CallingIntentPolicy.java` (Phase 2B invariant) | `118/123` (**95.93%**) | `104/104` (**100.00%**) |
| Phase 2C dispatch/claim/recovery classes | `231/245` (**94.29%**) | **100.00%** |

*Uncovered branch note:* The 5 missed branches across the 92-branch Phase 2D diff are defensive null/concurrent-delete guards (`!Boolean.TRUE.equals(callingProperties.enabled())` inside `@EventListener`, `order == null` vs `merchantId == null` combinations on package/legacy overloads, `session == null` mid-lock deletion in `revokePendingVerificationForOrder`, and `wcStatus == null` vs blank in `WooCommerceOrderAdapter` where `text()` already normalizes blank strings to `null`).

---

## 6. Remaining Limitations & Recommended Phase 3A Starting Point

### Clear operational distinction & remaining limitations
- **Sandbox vs. synthetic integration tests vs. commercial calling:** Local runtime services remain locked to `SANDBOX` (`:8080`) and `DRY_RUN` (`:3104`, `liveCallsEnabled: false`). End-to-end `VOICE_SERVICE` dispatch and Phase 2B `CONFIRMED` outcome tests execute against deterministic in-process/loopback test doubles and synthetic multilingual transcripts—not live PSTN/SIP carriers or real customer speech.
- **Pre-flight to carrier window:** Revoking order eligibility cancels `READY` dispatches immediately and blocks `CLAIMED` dispatches inside `DispatchCoordinator.prepare`, but cannot recall a carrier call already `IN_FLIGHT`/`ACCEPTED` (Phase 2B `order_version` and `OrderStatus` checks still prevent unauthorized commercial mutations on callback).
- **Single-host gateway SQLite ledger & positive-only LiveKit lookup:** Carried forward unchanged from Phase 2C (`dispatch-ledger.js` single-host WAL per `CALLING_PROVIDER_ACCOUNT`; `RoomServiceClient.getParticipant` positive-only lookup).
- **Local `ai-service` (`:8092`) offline:** Hardware-blocked on this CPU workstation (~15.73 GiB usable RAM); Qwen remains outside the live voice loop.

### Recommended Phase 3A starting point
Per `docs/audit/12_PRIORITIZED_DEVELOPMENT_ROADMAP.md`, **Phase 3A — Non-Destructive Customer Action Workflows, Human Review Queue & RTO/NBIE Post-Call Freshness** should address:
1. **Typed Callback, Address-Review & Human-Handoff Workflows:** Turn `CALLBACK_REQUESTED`, `ADDRESS_MODIFICATION_REQUESTED`, and `REQUIRES_HUMAN_REVIEW` / `ESCALATED` outcomes into actionable operator queue workflows (TRAI-DND-compliant callback rescheduling, staged address-change review without auto-mutating canonical shipping addresses, and auditable specialist resolution).
2. **Event-Driven RTO V2 & NBIE Freshness with Outreach De-duplication:** Recompute versioned V2 RTO assessments and NBIE recommendations deterministically on committed call, courier, and order-correction events while preventing duplicate automated outreach when initial COD verification is already active or completed.
3. **Pre-Pilot Provider Activation, Recording & Disclosure Controls:** Enforce environment allowlists, recording-consent/retention policies, and media-metadata minimization ahead of any supervised telephony pilot while keeping live calling disabled by default.
