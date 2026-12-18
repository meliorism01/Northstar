# Calling dispatch recovery runbook

## Safety and scope

Keep local development and test environments in `SANDBOX` (`CALLING_PROVIDER=SANDBOX`, `CALLING_DISPATCH_MODE=DRY_RUN`) with `CALLING_SCHEDULER_ENABLED=false` unless running controlled sandbox verification. Never initiate live SIP/PSTN customer calls to test recovery. The [dispatch state machine](AI_CALLING_DISPATCH_STATE_MACHINE.md) defines all automatic transitions, and the [outcome contract](AI_CALLING_OUTCOME_CONTRACT.md) governs commercial order decisions. Nothing in this runbook authorizes placing a replacement call, mutating an order from transport status, or overriding a human-review hold via SQL.

## Identify and contain

1. In the target merchant workspace, inspect the session via Calling UI or `GET /api/v1/calling/sessions/{sessionId}` (`VIEWER` or higher) to review attempt numbers, status, safe error reasons, opt-out state and event timeline. Record only `merchantId`, `sessionId`, `attemptId`, state/reason codes and UTC timestamps—never copy raw phone numbers, transcripts, HMAC signatures or secrets into tickets.
2. To halt further automated contact for an order, an authorized `OPERATOR`, `ADMIN` or `OWNER` calls `POST /api/v1/calling/sessions/{sessionId}/stop` with a concise non-PII ticket reference in `reason` (setting `optOutCustomer=true` only when the buyer requested DNC opt-out).
   * If an attempt is still `READY` (unclaimed, including DND-deferred rows), `stop` (and `escalate`) immediately transitions the `call_dispatches` row to `CANCELLED` (`OPERATOR_STOPPED` / `OPERATOR_ESCALATED`) and closes the `CallAttempt`.
   * If a worker already claimed the row (`CLAIMED`) before `stop` committed, `DispatchCoordinator.prepare` detects `STOPPED` / `doNotCallFurther` during its pre-send lock check and transitions the row to `CANCELLED` (`ELIGIBILITY_REVOKED`) before any network request.
   * If external origination has already started (`IN_FLIGHT`, `UNKNOWN`, `CHECKING`, `ACCEPTED`), `stop` prevents future attempts and keeps the session `STOPPED`, but cannot recall an in-progress carrier/SIP leg. Active LiveKit room teardown must follow authorized provider operations if required.
3. During a fleet-wide incident, set `CALLING_SCHEDULER_ENABLED=false` across backend replicas (pausing queue admission, dispatch claiming, status checks and timeout sweeps while keeping `POST /api/v1/calling/webhooks/provider` online for authenticated callbacks), restrict gateway ingress, and let in-flight workers drain before rotating secrets or touching storage volumes. Never start a replacement gateway against an empty SQLite ledger while `UNKNOWN` or `IN_FLIGHT` dispatches exist for that `CALLING_PROVIDER_ACCOUNT`.

## Read-only investigation

Authorized database operators may inspect dispatch state on the isolated database using tenant- and session-bound parameters:

```sql
SELECT d.merchant_id, d.session_id, d.attempt_id, d.provider_account, d.dispatch_mode,
       d.state, d.reason, d.checks, d.due_at, d.updated_at, a.attempt_number,
       a.status AS attempt_status, a.provider_call_id, a.room_name, a.live_order_version,
       s.status AS session_status
FROM call_dispatches d
JOIN call_attempts a ON a.id = d.attempt_id AND a.merchant_id = d.merchant_id
JOIN call_sessions s ON s.id = d.session_id AND s.merchant_id = d.merchant_id
WHERE d.merchant_id = :merchant_id AND d.session_id = :session_id
ORDER BY a.attempt_number;
```

Correlate with `call_events` (`DISPATCH_READY`, `DISPATCH_CLAIMED`, `DISPATCH_IN_FLIGHT`, `DISPATCH_UNKNOWN`, `DISPATCH_CHECKING`, `DISPATCH_ACCEPTED`, `DISPATCH_REJECTED`, `DISPATCH_CANCELLED`, `DISPATCH_REVIEW`, `PENDING_DISPATCH`, `DECISION_*`). Backend logs emit `attempt`, `state` and `reason` without phone numbers; gateway logs emit `operation`, `account`, `attempt`, `status` and `replay`. Micrometer counter `calling.dispatch.transitions` (`state`, `reason` tags) reflects attempted transitions—always treat committed PostgreSQL rows as authoritative.

|Observed state / event|Safe operator response|
|---|---|
|`READY` or `CLAIMED`|Verify `due_at` (including TRAI DND deferral), `CALLING_SCHEDULER_ENABLED`, clock sync and DB connectivity. Allow normal worker lease expiry (30s) to recover abandoned pre-send claims.|
|`IN_FLIGHT`, `UNKNOWN` or `CHECKING`|Assume external dialing **may have occurred**. Never re-post `/v1/calls/dispatch` manually to test status. Let the 30s lease and bounded `STATUS` checks (`2s`, `4s`, `8s`, max 3 checks) run against the original gateway ledger and LiveKit account.|
|`ACCEPTED`|Verify `provider_call_id` (`voice-<account>-<attempt>`) and `room_name` (`northstar-cod-<account>-<attempt>`). Transport acceptance never proves recipient verification or order confirmation—check for a separate `DECISION_AUTHORIZED` event.|
|`PENDING_DISPATCH` (HTTP `202`)|Early attested callback arrived before dispatch finalization. Allow the worker's bounded redelivery (`0.3s`–`15s`) and backend status reconciliation to complete. Never forge or re-sign callback payloads; if unrecovered within 5 minutes, session sweep escalates to `REVIEW`.|
|`REJECTED` or `CANCELLED`|Inspect `reason` (`DEFINITE_REJECTION`, `ELIGIBILITY_REVOKED`, `OPERATOR_STOPPED`, `OPERATOR_ESCALATED`). Fix merchant/account configuration prospectively; never mutate terminal `call_dispatches` rows back to `READY`.|
|`REVIEW` (`UNRESOLVED`, `LOOKUP_UNAVAILABLE`, `MISSING_CALLBACK`, `PRIOR_DISPATCH_UNVERIFIED`)|Compare LiveKit/SIP trunk call logs for the exact `attempt_id` window. Remember that an absent LiveKit room participant is inconclusive (`RoomServiceClient.getParticipant` is positive-only). Resolve commercial status manually with the customer/merchant workflow after keeping automated calls stopped.|

## Storage, topology and restart guarantees

* **PostgreSQL (`V1`–`V13`):** Authoritative system of record. Preserve `V13__calling_dispatch_outbox.sql` (`checksum = -2107061353`) without editing applied migrations or running `flyway repair`. Never run pre-Phase-2C inline dispatch code alongside Phase 2C workers.
* **Gateway SQLite ledger (`VOICE_LEDGER_PATH`):** Single-gateway-instance-per-account durability on local host storage (`node:sqlite`, `WAL`, `synchronous=FULL`; Docker Compose mounts `voice_ledger` at `/var/lib/northstar`). Keep `.sqlite`, `-wal` and `-shm` files together on a local disk; **do not** mount `VOICE_LEDGER_PATH` on NFS/SMB/CIFS or share a single SQLite file across multiple active gateway containers. Multi-replica horizontal gateway scaling requires replacing or fronting the single-host SQLite ledger with a shared transactional store in a future milestone.
* **Account & secret isolation:** `CALLING_PROVIDER_ACCOUNT` must match `^[a-z0-9][a-z0-9_-]{1,31}$` (default `default`) identically across Spring Boot and the voice gateway. Provision independent >=32-character non-placeholder `CALLING_WEBHOOK_SECRET` and `CALLING_EVIDENCE_SECRET` values; keep `CALLING_EVIDENCE_SECRET` confined strictly to the LiveKit worker capture boundary and Spring Boot. Drain all active/ambiguous dispatches before changing `CALLING_PROVIDER_ACCOUNT`, rotating HMAC keys, or relocating ledger storage.

## Offline verification

Run all verification against loopback services (`SANDBOX` / `DRY_RUN`) and isolated PostgreSQL on `127.0.0.1:5433`:

1. From `server/`: run `./mvnw.cmd -B -o -Pjava21 "-Dmaven.repo.local=<phase0-repo>" "-Dmaven.resources.overwrite=true" package` (executes unit, H2 integration, Phase 2A simulator isolation, Phase 2B 150-case multilingual authorization, and native PostgreSQL `CallingPostgresConcurrencyTest` + `CallingDispatchPostgresTest` suites).
2. From repo root: run `node --test --experimental-test-coverage voice-service/test/*.test.js` (exercises concurrent SQLite WAL serialization, full process restart deduplication, pre-SIP room cleanup, `202 PENDING_DISPATCH` bounded retry, and capture-seal protections using `voice-service/test/fake-gateway.mjs` with zero live LiveKit/SIP network traffic).
