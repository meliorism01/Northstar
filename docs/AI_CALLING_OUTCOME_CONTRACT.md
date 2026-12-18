# Calling outcome contract v2

Spring Boot decides whether a proposal may change an order. This contract supersedes earlier examples of unconditional provider callback success. The separate operator simulator still returns an isolated preview.

## Transport and authority

Send UTF-8 JSON to `POST /api/v1/calling/webhooks/provider`. The exact serialized body is significant. Use a fresh decimal epoch second in `X-Northstar-Timestamp`. Compute both headers independently as `sha256=` followed by lowercase hex HMAC-SHA256 of the UTF-8 bytes of `<epochSeconds>.<rawBody>`.

| Header | Key and scope | Failure |
| --- | --- | --- |
| X-Northstar-Signature | Existing CALLING_WEBHOOK_SECRET on backend, gateway and worker. Five minutes of clock tolerance. | HTTP 401 before parsing |
| X-Northstar-Evidence-Signature | Separate CALLING_EVIDENCE_SECRET on worker and backend only. Covers the entire event, identifiers and turn text, and is attached only to symbol-sealed dialogue payloads from `createDialogue`. Never provide to the model, gateway or browser. | Bound v2 proposals without trusted capture return REJECTED / UNTRUSTED_CAPTURE |

Provision two independent random secrets of at least 32 characters outside source control. Missing, short, shared, or `northstar-dev-*` evidence or webhook keys disable v2 authorization. Replay digests bind the attestation state (`attested:` vs `unattested:`) alongside the raw body, and unattested v2 requests are rejected (`UNTRUSTED_CAPTURE`) without claiming `webhook_event_id`, so an unattested delivery can never poison replay detection or suppress a subsequent legitimate attested callback carrying the same `eventId`. No live credentials are configured by this change. Keep live dispatch disabled until both ends are provisioned and audited. Protect all network hops with authenticated private transport and restrict access to worker and gateway configuration.

The gateway generates a stable provider correlation ID for the dial operation, also used for the SIP participant identity. This is distinct from the carrier's SIP call ID. When `CALLING_PROVIDER_ACCOUNT` (`ordexa.calling.provider-account`) is configured, the gateway enforces account agreement on dispatch, echoes `providerAccount`, and signs it into the `dispatch:` envelope; the worker validates `providerAccount` in `readDispatch` and emits it in the v2 proposal for backend binding verification. The worker binds input to that participant, disables text input, sets `toolChoice: 'required'` on the classifier LLM with a 12-second post-turn classification watchdog (preventing dead air if the model fails to emit a tool call), forwards STT `transcriptConfidence` when present, and uses fixed agent speech. It records completed user turns and question playout in memory. The model can propose an enum, a possible opt-out and an optional callback preference. It cannot supply turn text, confidence scores, identities, URLs, credentials, acceptance flags or the spoken closing.

The capture signature protects against alteration or substitution by a party possessing only the provider key. It establishes the worker as the capture source. Both signatures together still cannot prove who spoke or guarantee speech recognition accuracy. A compromised worker, leaked keys, shared phone or known reference can defeat this evidence. Only the backend compares the caller's supplied facts with current merchant data. This limited conversational check is insufficient for cancellation, payment or address changes. No OTP, biometric or new model is used.

## Payload

The authoritative record types are [OutcomeProposal](../server/src/main/java/com/ordexa/calling/dto/OutcomeProposal.java) and [OutcomeDecision](../server/src/main/java/com/ordexa/calling/dto/OutcomeDecision.java). Unknown keys, duplicate keys, trailing JSON, numeric enum ordinals, invalid ranges and invalid DTOs fail with HTTP 400. The controller limits the decoded body to 65,536 characters. Configure a byte limit upstream as well.

| Field | Type and rule |
| --- | --- |
| schemaVersion | Integer 2. Omitted, null or 1 selects the legacy rules. Other versions are denied. |
| eventId | Stable opaque string, 1–128 ASCII letters, digits, underscores, periods, hyphens or colons. Globally unique. Reuse the exact body for delivery retry. |
| eventType | CALL_COMPLETED with one outcome, or CALL_PROGRESS with no outcome, no callbackPreference and customerOptOut not true. Progress is audit-only. |
| merchantId, orderId, callSessionId, callAttemptId | UUIDs. Exact relationship required against the session, customer, order and original attempt. Attempt ID also correlates the dialogue. |
| provider, providerAccount, executionMode | VOICE_SERVICE, optional configured account alias (`[a-zA-Z0-9_.:-]{1,64}`), and LIVE. Must match independent backend configuration and dispatch state. |
| providerCallId, roomName | Nonblank strings, at most 128 and 160 characters respectively. Exact dispatch matches required. |
| occurredAt | ISO-8601 timestamp with offset. At or after dispatch, within 60 seconds before receipt through 5 seconds after receipt. Maximum attempt age 5 minutes. |
| outcome | One of the 12 proposal values below. Separate from the stored business outcome. |
| durationSeconds | Optional integer 0–600. |
| customerOptOut | Optional boolean. True suspends this session for review. No global preference write. |
| callbackPreference | Optional LATER, MORNING, AFTERNOON or EVENING, only with CALLBACK_REQUESTED. An operator preference, never a scheduled job. |
| transcriptTurns | Optional array of up to 32 non-null turns. Commercial confirmation/rejection/cancellation evaluation accepts bounded even multi-turn exchanges of 4 to 16 turns (`2..8` alternating `AGENT`/`CUSTOMER` pairs, supporting identity retries, grounded customer Q&A detours, and clarification prompts). Each has nonnegative integer turnIndex, nonblank role up to 16 characters, text up to 500, optional language up to 16, optional numeric confidence 0–1 and optional occurredAt with offset. Pair-consistent `en-IN` or `hi-IN` language and monotonic time are required for commercial evidence. |
| actionProposal | Optional validated `ActionProposal` (`actionType` in `COD_CONFIRMATION`, `CANCELLATION_REQUEST`, `CALLBACK_REQUEST`, `ADDRESS_CHANGE_REQUEST`, `WRONG_RECIPIENT`, `OPT_OUT`, `HUMAN_ASSISTANCE`, `UNCERTAIN_OUTCOME`; optional `preferredWindow`, `customerOptOut`, `source` in `[a-zA-Z0-9_.:-]{1,32}`, `language`). Must agree with `outcome`, `callbackPreference`, and `customerOptOut` (`INVALID_ACTION_PROPOSAL` on mismatch). |
| recordingUrl, aiSummary, customerIntent, failureReason | Legacy optional strings capped at 512, 2000, 512 and 512 respectively. Ignored and never persisted by this receiver. |

## Post-verification recipient context (`POST /api/v1/calling/webhooks/context`)

Before recipient verification, LiveKit dispatch metadata carries zero customer or order PII. Once the caller states their full name and order reference, the worker may submit a dual-signed (`X-Northstar-Signature` + `X-Northstar-Evidence-Signature`), symbol-sealed `RecipientContextRequest` (`schemaVersion: 2`, `merchantId`, `orderId`, `callSessionId`, `callAttemptId`, `provider`, optional `providerAccount`, `executionMode: "LIVE"`, `providerCallId`, `roomName`, `occurredAt`, `transcriptTurns`) to `POST /api/v1/calling/webhooks/context`. Spring Boot locks the session, attempt, and order, validates envelope binding, live order eligibility, and `CallingIntentPolicy.verifyRecipientDialogue`, and returns sanitized `{ verified: true, reason: "RECIPIENT_VERIFIED", orderContext: { merchantName, itemSummary, totalItemUnits, totalAmount, currency, paymentMethod } }`. Any unattested, unbound, stale, or unverified request fails closed with `verified: false` and `orderContext: null`.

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

For commercial intent the server requires alternating AGENT and CUSTOMER turns (4 to 16 even turns across direct exchanges, bounded identity/intent clarifications, and grounded customer Q&A detours) with ordered timestamps between dispatch and completion and pair-consistent `en-IN` or `hi-IN` turn languages. First, any AGENT turn that discloses the order reference invalidates verification (`RECIPIENT_UNVERIFIED`), preventing an agent-disclosed reference from serving as verification evidence. Second, it compares all fixed or grounded agent prompts (`QUESTIONS`, `GROUNDED_COD_EN/HI`, `CLARIFY_IDENTITY`, `CLARIFY_INTENT`, `CLARIFY_NEGATED_CANCEL`, `CLARIFY_CONDITIONAL`, and grounded Q&A policy answers) against approved patterns. Third, the verified identity turn must supply the buyer's full name followed in order by the exact undisclosed reference (at least six characters), allowing standard punctuation and a closed set of benign English, Hinglish and Devanagari self-identification framing words while rejecting questions, negations, extra identifiers or smuggled intent words. Across multi-turn dialogues, an earlier un-negated opposing claim (explicit cancellation, refusal or wrong-recipient denial) blocks subsequent recipient verification or order confirmation, whereas negated cancellation (`"Nahi, cancel mat karna"`) routes to clarification and still permits subsequent explicit confirmation. The final customer turn must match a full approved phrase after whitespace normalization, lowercasing and removal of a single terminal period, exclamation mark or Hindi danda. A supplied confidence below 0.90 vetoes commercial acceptance. Missing confidence is allowed when STT does not supply a score; high scores grant no authority.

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
| AUTHORIZED | APPLIED only for explicit persisted confirmation (4 or 6 verified turns). Operational completion is RECEIVED (no spoken announcement). Progress is for nonterminal producers. |
| REQUIRES_CLARIFICATION, REQUIRES_HUMAN_REVIEW | Distinct CLARIFICATION or REVIEW spoken closings with reviewRequired true. No business promise. |
| REJECTED, STALE_OR_CONFLICTING | REJECTED spoken closing. No success statement. |
| DUPLICATE | EVENT_REPLAY with idempotentReplay true, applied false. Silent closing — no second announcement or mutation. |
| Malformed or mismatched acknowledgment, timeout, network failure, server error | UNKNOWN. The server might have committed. Never promise success or redial automatically. |

## Migration and retention

Apply only V12 after V11 and deploy the server first. Keep live dispatch disabled during mixed-version rollout. Legacy signed terminal callbacks with exact session, attempt, provider call and room bindings on a current live snapshot can only enter review. Partial bindings, missing snapshots and synthetic payloads fail closed. Older consumers must inspect the decision because `applied` now means a commercial change committed. Existing order history and transcripts are unchanged. The operator simulator endpoint remains separate.

The existing scoped call event stores the policy, proposal, decision category, reason, effect, review flag, optional preference and a keyed payload fingerprint. Unbound callbacks produce only an identifier-scoped warning. No new full transcript, name, phone, address, recording URL or model summary is stored. Historical event access and deletion follow existing tenant controls and foreign keys. Keep request bodies and keys out of proxy logging. No automatic replay buffer or dispatch recovery is introduced.
