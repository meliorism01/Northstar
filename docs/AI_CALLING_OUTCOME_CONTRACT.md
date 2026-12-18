# Calling outcome contract v2

Spring Boot decides whether a proposal may change an order. This contract supersedes earlier examples of unconditional provider callback success. The separate operator simulator still returns an isolated preview.

## Transport and authority

Send UTF-8 JSON to `POST /api/v1/calling/webhooks/provider`. The exact serialized body is significant. Use a fresh decimal epoch second in `X-Northstar-Timestamp`. Compute both headers independently as `sha256=` followed by lowercase hex HMAC-SHA256 of the UTF-8 bytes of `<epochSeconds>.<rawBody>`.

| Header | Key and scope | Failure |
| --- | --- | --- |
| X-Northstar-Signature | Existing CALLING_WEBHOOK_SECRET on backend, gateway and worker. Five minutes of clock tolerance. | HTTP 401 before parsing |
| X-Northstar-Evidence-Signature | Separate CALLING_EVIDENCE_SECRET on worker and backend only. Covers the entire event, identifiers and turn text. Never provide to the model, gateway or browser. | Bound v2 proposals without trusted capture return REJECTED / UNTRUSTED_CAPTURE |

Provision two independent random secrets of at least 32 characters outside source control. Missing, short or shared evidence keys and the development webhook fallback disable v2 authorization. No live credentials are configured by this change. Keep live dispatch disabled until both ends are provisioned and audited. Protect all network hops with authenticated private transport and restrict access to worker and gateway configuration.

The gateway generates a stable provider correlation ID for the dial operation, also used for the SIP participant identity. This is distinct from the carrier's SIP call ID. The gateway signs the exact dispatch context under the webhook key with a `dispatch:` domain prefix. The worker verifies that context and room, binds input to that participant, disables text input and uses fixed agent speech. It records completed user turns and question playout in memory. The model can propose an enum, a possible opt-out and an optional callback preference. It cannot supply turn text, identities, URLs, credentials, acceptance flags or the spoken closing.

The capture signature protects against alteration or substitution by a party possessing only the provider key. It establishes the worker as the capture source. Both signatures together still cannot prove who spoke or guarantee speech recognition accuracy. A compromised worker, leaked keys, shared phone or known reference can defeat this evidence. Only the backend compares the caller's supplied facts with current merchant data. This limited conversational check is insufficient for cancellation, payment or address changes. No OTP, biometric or new model is used.

## Payload

The authoritative record types are [OutcomeProposal](../server/src/main/java/com/ordexa/calling/dto/OutcomeProposal.java) and [OutcomeDecision](../server/src/main/java/com/ordexa/calling/dto/OutcomeDecision.java). Unknown keys, duplicate keys, trailing JSON, numeric enum ordinals, invalid ranges and invalid DTOs fail with HTTP 400. The controller limits the decoded body to 65,536 characters. Configure a byte limit upstream as well.

| Field | Type and rule |
| --- | --- |
| schemaVersion | Integer 2. Omitted, null or 1 selects the legacy rules. Other versions are denied. |
| eventId | Stable opaque string, 1–128 ASCII letters, digits, underscores, periods, hyphens or colons. Globally unique. Reuse the exact body for delivery retry. |
| eventType | CALL_COMPLETED with one outcome, or CALL_PROGRESS with no outcome. Progress is audit-only. |
| merchantId, orderId, callSessionId, callAttemptId | UUIDs. Exact relationship required against the session, customer, order and original attempt. Attempt ID also correlates the dialogue. |
| provider, executionMode | VOICE_SERVICE and LIVE. Maximum 32 characters each. Must match independent dispatch state. |
| providerCallId, roomName | Nonblank strings, at most 128 and 160 characters respectively. Exact dispatch matches required. |
| occurredAt | ISO-8601 timestamp with offset. At or after dispatch, within 60 seconds before receipt through 5 seconds after receipt. Maximum attempt age 5 minutes. |
| outcome | One of the 12 proposal values below. Separate from the stored business outcome. |
| durationSeconds | Optional integer 0–600. |
| customerOptOut | Optional boolean. True suspends this session for review. No global preference write. |
| callbackPreference | Optional LATER, MORNING, AFTERNOON or EVENING, only with CALLBACK_REQUESTED. An operator preference, never a scheduled job. |
| transcriptTurns | Optional array of up to 32 non-null turns. Confirmation requires exactly four. Each has nonnegative integer turnIndex, nonblank role up to 16 characters, text up to 500, optional language up to 16, optional numeric confidence 0–1 and optional occurredAt with offset. Language and time required for commercial evidence. |
| recordingUrl, aiSummary, customerIntent, failureReason | Legacy optional strings capped at 512, 2000, 512 and 512 respectively. Ignored and never persisted by this receiver. |

### Synthetic confirmation example

Illustrative identifiers, timestamps and utterances below require a corresponding synthetic dispatch and current time in a test harness. Never submit this sample to a real call.

```json
{
  "schemaVersion": 2,
  "eventId": "demo-event-1",
  "eventType": "CALL_COMPLETED",
  "merchantId": "00000000-0000-4000-8000-000000000001",
  "orderId": "00000000-0000-4000-8000-000000000002",
  "callSessionId": "00000000-0000-4000-8000-000000000003",
  "callAttemptId": "00000000-0000-4000-8000-000000000004",
  "provider": "VOICE_SERVICE",
  "executionMode": "LIVE",
  "providerCallId": "voice-example",
  "roomName": "room-example",
  "occurredAt": "2026-12-18T09:00:30Z",
  "outcome": "CONFIRMED",
  "durationSeconds": 30,
  "transcriptTurns": [
    {"turnIndex":0,"role":"AGENT","language":"en-IN","text":"Hello, I am an automated assistant. This call may be recorded. If you placed an order, please state your full name and order reference, in that order. Never share an OTP or payment details.","occurredAt":"2026-12-18T09:00:10Z"},
    {"turnIndex":1,"role":"CUSTOMER","language":"en-IN","text":"Test Buyer REF-1001","occurredAt":"2026-12-18T09:00:15Z"},
    {"turnIndex":2,"role":"AGENT","language":"en-IN","text":"Do you want to confirm that order and accept cash on delivery? Please state your decision explicitly.","occurredAt":"2026-12-18T09:00:22Z"},
    {"turnIndex":3,"role":"CUSTOMER","language":"en-IN","text":"Yes, confirm my order.","occurredAt":"2026-12-18T09:00:27Z"}
  ]
}
```

## Decision and transition rules

Only an active, current IN_PROGRESS attempt and session can receive terminal decisions. The application and merchant must both allow calling through VOICE_SERVICE. The phone must still match the current customer, the session must permit contact and no existing global opt-out may apply. The order must remain CREATED, COD, PENDING, UNFULFILLED and at its dispatch version. The new nullable `call_attempts.live_order_version` is populated only for an accepted LIVE dispatch. SANDBOX, DRY_RUN, old and ambiguous attempts have no live snapshot. No automatic backfill.

For commercial intent the server requires alternating AGENT, CUSTOMER, AGENT, CUSTOMER at indices 0–3 with ordered timestamps between dispatch and completion and the original language. It compares both fixed questions exactly. Turn 1 must match the full name, a space and the exact undisclosed reference (at least six characters), ignoring case and surrounding whitespace. The worker advances on a plausible name plus a 6–64 character alphanumeric or hyphen reference containing a digit. This heuristic only selects the next generic question. The backend checks the actual facts. Turn 3 must match a full approved phrase after trimming, lowercasing and removal of a single terminal period, exclamation mark or Hindi danda. A supplied confidence below 0.90 vetoes commercial acceptance. Missing confidence is allowed because the worker does not fabricate a score. High scores grant no authority.

| Proposed outcome | Decision and effect |
| --- | --- |
| CONFIRMED | Only a complete match with merchant auto-confirm enabled yields AUTHORIZED / EXPLICIT_CONFIRMATION. Atomically write CONFIRMED, history, one behavioral signal, completed attempt/session and legacy risk snapshot. |
| REJECTED | Explicit refusal or denial yields DELIVERY_DISPUTE for review. Other negatives require clarification. Neither path records buyer denial as fact. |
| CANCELLATION_REQUESTED | Explicit requests require human review with CANCELLATION_NEEDS_ASSURANCE. Negation and ambiguous statements require clarification. The legacy auto-cancel flag cannot grant permission. |
| CALLBACK_REQUESTED, ADDRESS_CHANGE_REQUESTED | Review with CALLBACK_PREFERENCE or ADDRESS_REVIEW. No automatic communication, address update or new address retention. |
| WRONG_RECIPIENT, HUMAN_ESCALATION | Review with WRONG_RECIPIENT or SUPPORT_REQUEST. No protected details are spoken. |
| UNCERTAIN | Clarification with AMBIGUOUS_INTENT, including silence or a classifier deadline. |
| NO_ANSWER, BUSY, CALL_FAILED, INVALID_NUMBER | AUTHORIZED / TELEPHONY_RESULT with applied false. Preserve bounded retry and DND policy for the first three and terminal handling for invalid numbers. The model has no telephony tool. |

Both review categories close the attempt, escalate the session, clear future dialing, hold intervention contact on that order and leave the final business outcome unset. A subsequent callback cannot promote that attempt. Review is manual through existing merchant workflows. No privileged approval endpoint was added. Denials use BINDING_MISMATCH, UNSUPPORTED_SCHEMA, INVALID_EVENT, NOT_LIVE, UNTRUSTED_CAPTURE or POLICY_DISABLED. Staleness uses ATTEMPT_CLOSED, ORDER_INELIGIBLE, STALE_EVENT or EVENT_CONFLICT. Additional evidence reasons are LEGACY_EVIDENCE, NO_DIALOGUE, INVALID_CONTEXT, RECIPIENT_UNVERIFIED, LOW_CONFIDENCE, OPT_OUT_REVIEW and POLICY_DISABLED.

## Response contract

HTTP 200 indicates the server returned a decision. Only the following combination with the original event ID on an actual confirmation proposal allows the worker to announce success.

```json
{
  "success": true,
  "message": "Webhook processed",
  "data": {
    "eventId": "demo-event-1",
    "decision": "AUTHORIZED",
    "reason": "EXPLICIT_CONFIRMATION",
    "applied": true,
    "idempotentReplay": false,
    "reviewRequired": false
  },
  "timestamp": "2026-12-18T09:00:30"
}
```

For an explicit cancellation request the corresponding data object would be

```json
{"eventId":"demo-event-2","decision":"REQUIRES_HUMAN_REVIEW","reason":"CANCELLATION_NEEDS_ASSURANCE","applied":false,"idempotentReplay":false,"reviewRequired":true}
```

| Decision | Worker interpretation |
| --- | --- |
| AUTHORIZED | APPLIED only for explicit persisted confirmation. Operational completion is RECEIVED. Progress is for nonterminal producers. |
| REQUIRES_CLARIFICATION, REQUIRES_HUMAN_REVIEW | CLARIFICATION or REVIEW with reviewRequired true. No business promise. |
| REJECTED, STALE_OR_CONFLICTING | REJECTED. No success statement. |
| DUPLICATE | EVENT_REPLAY with idempotentReplay true, applied false. No second announcement or mutation. |
| Malformed or mismatched acknowledgment, timeout, network failure, server error | UNKNOWN. The server might have committed. Never promise success or redial automatically. |

## Migration and retention

Apply only V12 after V11 and deploy the server first. Keep live dispatch disabled during mixed-version rollout. Legacy signed terminal callbacks with exact session, attempt, provider call and room bindings on a current live snapshot can only enter review. Partial bindings, missing snapshots and synthetic payloads fail closed. Older consumers must inspect the decision because `applied` now means a commercial change committed. Existing order history and transcripts are unchanged. The operator simulator endpoint remains separate.

The existing scoped call event stores the policy, proposal, decision category, reason, effect, review flag, optional preference and a keyed payload fingerprint. Unbound callbacks produce only an identifier-scoped warning. No new full transcript, name, phone, address, recording URL or model summary is stored. Historical event access and deletion follow existing tenant controls and foreign keys. Keep request bodies and keys out of proxy logging. No automatic replay buffer or dispatch recovery is introduced.
