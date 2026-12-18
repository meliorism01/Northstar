# NORTHSTAR — Phase 3A Production Conversational Intelligence & Voice Dialogue Engine Report

**Date:** 18 December 2026 (Asia/Kolkata)  
**Active Branch:** `feat/calling-conversational-intelligence`  
**Verified Phase 3A Implementation Commit:** `92d498a5a85a0fcbc5abd04246159107db2351cc` (branched from verified Phase 2D handover `644f8e7` / code `455fa878945122251cdc21f935b673f8975d80d5`)  
**Operating Mode:** Offline `SANDBOX` / `DRY_RUN` (`CALLING_PROVIDER=SANDBOX`, `CALLING_DISPATCH_MODE=DRY_RUN`, `liveCallsEnabled: false`, zero external SIP/PSTN calls or paid inference)

---

## 1. Existing Conversational Capabilities Discovered (Pre-Phase 3A Baseline)

Inspection of the Phase 2D baseline (`voice-service/src/livekit-worker.js`, `voice-service/profiles/northstar-cod-verify/agent.js`, `CallingIntentPolicy.java`, and `CallingOutcomeAuthorization.java`) established:

- **Strengths Preserved:**
  - Dual-HMAC transport and capture sealing (`X-Northstar-Signature` + `X-Northstar-Evidence-Signature` via symbol-sealed `createDialogue` payloads) prevented LLM tool calls from forging transcript text, confidence scores, or envelope identifiers.
  - Zero customer/order PII in LiveKit job metadata (`readDispatch` carried only opaque UUIDs, language, `roomName`, `providerCallId`, and `providerAccount`).
  - Phase 2B `CallingIntentPolicy` enforced strict English/Hindi/Hinglish/Devanagari recipient verification (undisclosed order reference >= 6 chars + buyer full name), negation/conditional blocks, and conservative human-review routing for cancellation and address modification.
- **Pre-Phase 3A Gaps Resolved in Phase 3A:**
  - **No explicit dialogue state machine:** Worker state relied on loose boolean flags (`pending`, `outcomeSent`, `clarifications`, `identityVerified`) rather than an explicit deterministic state graph.
  - **Rigid 2-prompt / max-6-turn flow:** Every non-terminal turn sent a full LLM `session.generateReply({ toolChoice: 'required' })` round-trip, lacked deterministic fast-path intent recognition, could not answer customer questions (amount, items, delivery timing, COD payment terms, caller identity) or resume COD verification afterward, and rejected valid dialogues exceeding 6 turns (`CallingIntentPolicy` capped `transcriptTurns` at 4 or 6).
  - **No post-verification grounded order context:** Because LiveKit metadata rightly excluded PII, the worker had no authorized mechanism to retrieve sanitized item/amount/merchant context *after* recipient verification to ground customer Q&A.
  - **Coarse turn & barge-in handling:** Duplicate/interim/filler STT transcripts consumed clarification budget, non-terminal agent speech lacked explicit interruption epoch fencing (`turnEpoch`), language switching mid-call was unsupported, proposals lacked typed `actionProposal` contracts, and per-stage monotonic latency telemetry was absent.

---

## 2. Implemented Architectural Changes

Phase 3A upgrades the existing Node.js + LiveKit worker and Spring Boot authorization boundary without altering the core architecture, database schema (`V1`–`V13` unchanged), or Qwen isolation:

1. **Explicit Session-Scoped State Machine (`voice-service/src/lib/dialogue-state.js`):**
   - Deterministic 13-state lifecycle (`ConversationState`), `DialogueObjective` tracking, transition guardrails (`ALLOWED_TRANSITIONS`, `transitionState`), and isolated per-session `createConversationContext` (`turnEpoch`, `languagePreference`, `recipientVerified`, `authorizedOrderContext`, `clarificationCount`, `identityRetryCount`, `questionCount`, `pendingActionProposal`, `finalDecision`).
2. **Hybrid Contextual Intent & Benchmarkable Classifier Port (`voice-service/src/lib/intent-recognizer.js`):**
   - Tier-1 deterministic contextual recognizer (`recognizeFastPathIntent`) conditioned on current `ConversationState` + `lastAgentPromptKind`, handling English, Hindi, Hinglish, and Devanagari utterances in `<1 ms`, paired with a clean `createIntentClassifier` interface (`fastPathOnly` + selective Tier-2 contextual LLM fallback when Tier-1 returns `null`).
3. **Post-Verification Grounded Context Endpoint (`POST /api/v1/calling/webhooks/context`):**
   - Dual-signed (`X-Northstar-Signature` + `X-Northstar-Evidence-Signature`), Bean-validated endpoint (`CallingWebhookController.receiveRecipientContextRequest` -> `CallingWorkflowService.verifyRecipientAndLoadOrderContext` -> `CallingOutcomeAuthorization.authorizeRecipientContext` + `CallingIntentPolicy.verifyRecipientDialogue`).
   - Locks `CallSession`, `CallAttempt`, and `Order`, verifies live attempt/order version/eligibility and recipient identity against canonical customer/order data, and returns sanitized `AuthorizedOrderContext` (`merchantName`, `itemSummary`, `totalItemUnits`, `totalAmount`, `currency`, `paymentMethod`) **only** when verification succeeds (`orderContext: null` on any failure). Zero pre-verification disclosure is possible.
4. **Stateful Grounded Dialogue & Worker Runtime (`voice-service/profiles/northstar-cod-verify/agent.js`, `voice-service/src/livekit-worker.js`):**
   - Concise automated-assistant greeting, duplicate/interim/filler STT filtering, `en-IN` / `hi-IN` language retention and switching, grounded Q&A (amount, items, merchant/caller, COD payment policy, non-hallucinated delivery policy) that automatically resumes the COD decision objective, interruptible non-terminal playout with `turnEpoch` fencing, non-interruptible bounded closing playout before `deleteRoom`, and lazy `@livekit/agents` CLI loading so `runWorkerEntry` is directly testable offline.
5. **Typed Business Action Proposals & Multi-Turn Backend Policy (`OutcomeProposal.java`, `CallingIntentPolicy.java`, `CallingOutcomeAuthorization.java`):**
   - Extended `OutcomeProposal` with optional `@Valid ActionProposal` (`COD_CONFIRMATION`, `CANCELLATION_REQUEST`, `CALLBACK_REQUEST`, `ADDRESS_CHANGE_REQUEST`, `WRONG_RECIPIENT`, `OPT_OUT`, `HUMAN_ASSISTANCE`, `UNCERTAIN_OUTCOME`) cross-checked against `outcome`, `callbackPreference`, and `customerOptOut` (`INVALID_ACTION_PROPOSAL` fail-closed).
   - Generalized `CallingIntentPolicy` to validate bounded even multi-turn transcripts (`4..16` turns) with pair-consistent `en-IN`/`hi-IN` turns, grounded COD/Q&A agent templates, negated-cancellation exemption in `isOpposingClaim`, and natural Hindi/Hinglish confirmation phrases (e.g., `"Haan, order confirm kar do."`).
6. **Correlated Monotonic Performance Telemetry (`voice-service/src/lib/telemetry.js`):**
   - Per-turn and session-level `performance.now()` spans across STT finalization, intent classification, LLM first chunk, TTS first frame, worker playout, browser playback (`UNMEASURED_OFFLINE` when no WebRTC sink is attached), barge-in stop latency, backend context/outcome ACKs, cleanup, and fast-path hit rate.

---

## 3. Conversation State Machine

```mermaid
stateDiagram-v2
    [*] --> INITIAL
    INITIAL --> GREETING_DISCLOSURE
    GREETING_DISCLOSURE --> RECIPIENT_VERIFICATION
    RECIPIENT_VERIFICATION --> RECIPIENT_VERIFICATION: identity retry
    RECIPIENT_VERIFICATION --> CUSTOMER_QUESTION: pre-verify caller/policy question
    RECIPIENT_VERIFICATION --> ORDER_VERIFICATION: backend context verified
    ORDER_VERIFICATION --> AWAITING_DECISION: grounded COD prompt
    AWAITING_DECISION --> CUSTOMER_QUESTION: amount / items / delivery / COD Q&A
    CUSTOMER_QUESTION --> RECIPIENT_VERIFICATION: pre-verify resume
    CUSTOMER_QUESTION --> AWAITING_DECISION: answer + resume COD prompt
    AWAITING_DECISION --> CLARIFICATION: conditional / negated-cancel / ambiguous
    CLARIFICATION --> AWAITING_DECISION
    CLARIFICATION --> CUSTOMER_QUESTION
    AWAITING_DECISION --> CALLBACK_REQUEST
    AWAITING_DECISION --> ADDRESS_CHANGE_REQUEST
    AWAITING_DECISION --> HUMAN_ASSISTANCE
    AWAITING_DECISION --> CLOSING: explicit confirm / reject / cancel / opt-out
    CALLBACK_REQUEST --> CLOSING
    ADDRESS_CHANGE_REQUEST --> CLOSING
    HUMAN_ASSISTANCE --> CLOSING
    CLOSING --> COMPLETED: backend ACK + closing spoken
    CLOSING --> TERMINATED: disconnect / timeout / unknown ACK
```

- **Bounds & Isolation:** Max 2 identity retries, max 2 decision clarifications, max 3 customer Q&A detours, max 16 total dialogue turns (`8` pairs), 90s session hard deadline, 12s LLM tool watchdog, 8s closing playout deadline. Every session instantiates an isolated `createConversationContext` closure keyed to a single `(merchantId, orderId, callSessionId, callAttemptId)` envelope.

---

## 4. Intent Classification & Model-Routing Design

1. **Tier-1 Deterministic Contextual Fast-Path (`recognizeFastPathIntent`):**
   - Evaluates normalized Latin/Devanagari speech **in the context of `state` and `lastAgentPromptKind`**:
     - During `RECIPIENT_VERIFICATION`: bare `"Haan"` / `"Yes speaking"` without name + reference routes to `UNCERTAIN` (requesting name + order reference), never `CONFIRMED`; `"Main Rohan nahi hoon"` routes immediately to `WRONG_RECIPIENT`.
     - During `AWAITING_DECISION` / `CLARIFICATION`:
       - Negated cancellation (`"Nahi, cancel mat karna"`, `"Don't cancel"`) -> `NEGATED_CANCELLATION` -> `CLARIFICATION` (re-asks explicit COD confirmation; never cancels or auto-confirms).
       - Conditional confirmation (`"Yes, but please deliver it tomorrow"`, `"Haan par kal subah dena"`) -> `CONDITIONAL_CONFIRMATION` -> `CLARIFICATION` (explains delivery schedule cannot be promised on the automated call and asks whether to confirm as placed or request human assistance).
       - Contradictory / deferred speech (`"Yes cancel"`, `"Confirm nahi karna abhi"`) -> `CONTRADICTORY_SPEECH` / `CALLBACK_REQUEST`.
       - Customer questions (`"Pehle batao order kab aayega"`, `"Kitne ka order hai"`, `"Kya item hai"`) -> `DELIVERY_QUESTION` / `AMOUNT_QUESTION` / `PRODUCT_QUESTION` -> grounded answer + COD question resumption.
       - Explicit confirmation (`"Haan, order confirm kar do"`, `"Yes, confirm my order"`) -> `EXPLICIT_CONFIRMATION` -> `COD_CONFIRMATION` proposal.
2. **Tier-2 Contextual LLM Fallback (`createIntentClassifier`):**
   - Invoked **only** when Tier-1 returns `null` (`matched: false`), using bounded recent transcript context and `toolChoice: 'required'` under a 12s watchdog. Even if Tier-2 proposes `CONFIRMED`, `agent.js` and backend `CallingIntentPolicy` independently re-verify every turn before any state mutation can occur.

---

## 5. Complete Synthetic Conversation Evidence

Verified end-to-end both in Node (`voice-service/test/worker-e2e.test.js`) and across a real child Node 24 worker process talking over live HTTP to Spring Boot + isolated PostgreSQL 18.7 (`CallingPhase3AConversationalIntegrationTest.endToEndWorkerProcessCompletesMultiTurnQuestionAndConfirmationAgainstRealBackend`):

1. **Automated Disclosure (`turn 0`, `GREETING_DISCLOSURE -> RECIPIENT_VERIFICATION`):** Agent discloses automated assistant status, recording notice, asks for full name + order reference in order, and warns never to share OTP/payment details (`0` order details disclosed).
2. **Recipient Verification (`turn 1`):** Customer states `"Aarav Patel ORD-P3A-1001"`; worker posts dual-signed `POST /api/v1/calling/webhooks/context`; Spring Boot verifies locked session/attempt/order and returns `{ merchantName: "Northstar Apparel", itemSummary: "2x Cotton Kurta", totalAmount: 1499.00, currency: "INR", paymentMethod: "COD" }`.
3. **Grounded COD Prompt (`turn 2`, `ORDER_VERIFICATION -> AWAITING_DECISION`):** Agent states `"Thank you. Your cash on delivery order from Northstar Apparel for 2x Cotton Kurta totals INR 1499. Do you want to confirm this order? Please say yes confirm my order, or tell me how I can help."` (never repeats `"ORD-P3A-1001"` or buyer name).
4. **Customer Question (`turn 3`, `AWAITING_DECISION -> CUSTOMER_QUESTION`):** Customer switches to Hinglish: `"Pehle batao order kab aayega?"`.
5. **Grounded Policy Answer + Objective Resumption (`turn 4`, `CUSTOMER_QUESTION -> AWAITING_DECISION`):** Agent switches to `hi-IN`, states exact delivery dates cannot be promised on the automated call and tracking is shared after dispatch, and immediately re-asks explicit COD confirmation.
6. **Explicit Confirmation (`turn 5`, `AWAITING_DECISION -> CLOSING`):** Customer states `"Haan, order confirm kar do."`.
7. **Backend Validation & Commit:** Worker posts 6-turn sealed v2 `OutcomeProposal` (`actionProposal.actionType = COD_CONFIRMATION`); Spring Boot returns `AUTHORIZED / EXPLICIT_CONFIRMATION` (`applied = true`), transitioning canonical `Order` to `CONFIRMED`, `CallSession` to `COMPLETED`, and writing `AUTHORIZATION` audit metadata (`action=COD_CONFIRMATION source=DETERMINISTIC_FAST_PATH`).
8. **Truthful Closing Playback (`CLOSING -> COMPLETED`):** Worker plays Hindi confirmation closing to completion before room teardown.
9. **Resource Cleanup:** Audio capture loop exits, room deletion (`deleteRoom`) executes once, and session telemetry finalizes cleanly.

---

## 6. Multilingual, Ambiguity & Interruption Verification Results

- **Multilingual Synthetic Evaluation (`175/175` dataset cases + `34` Node suites):**
  - Preserved Phase 2B dataset (`server/src/test/resources/calling/v2/intent-cases.tsv`): **`150/150` passed** (`en-IN`, `hi-IN`, Hinglish, Devanagari).
  - New Phase 3A multi-turn conversational dataset (`server/src/test/resources/calling/v2/conversational-phase3a.tsv`): **`25/25` passed** (grounded EN/HI confirmations, delivery/amount/item Q&A -> confirmation in EN/Hinglish/Devanagari, negated cancellation -> confirmation, conditional tomorrow-delivery block, bare `"Haan"` block, `"Confirm nahi karna abhi"` callback routing, `"Abhi nahi, shaam ko phone karna"` `EVENING` callback, `"Address change karna hai"` human review, `"Main Rohan nahi hoon"` wrong recipient, language switch EN->HI, agent-disclosed reference block, opposing prior cancel block).
  - *Important scope distinction:* `100%` pass rate (`175/175`) reflects deterministic/synthetic text transcript evaluation, **not** live noisy telephony microphone/ASR word-error-rate accuracy.
- **Turn Management, Barge-In & Failure Handling (`worker-e2e.test.js` + `CallingPhase3AConversationalIntegrationTest`):**
  - Interim transcripts (`isFinal: false`), filler bursts (`"umm"`, `"haan..."` duplicate within 1.5s), and fragmented duplicate STT events do **not** consume clarification budget or emit duplicate replies.
  - Customer barge-in during agent Q&A playback aborts active TTS playout immediately (`stop()` called, measured `<1 ms` offline vs `<200 ms` target), increments `turnEpoch` so superseded handlers cannot submit stale proposals, and processes the interrupting utterance cleanly.
  - Non-interruptible terminal closing finishes playback prior to `deleteRoom`; backend `400`/`500`/malformed ACK maps to `UNKNOWN` closing (never claiming confirmation); duplicate submission returns `DUPLICATE / EVENT_REPLAY` (`applied = false`) with zero double mutation; participant disconnect and STT startup failure release resources without orphan timers.

---

## 7. Actual Test Execution Results & Coverage

| Suite | Result | Details |
|---|---|---|
| **Java Maven Full Suite (`mvn package` + JaCoCo)** | **393 / 393 executed passed** (`0` failures, `0` errors, `1` Docker skip) | Up from 365 in Phase 2D (+28 new unit, dataset, authorization, and cross-process E2E checks; `PostgresTestcontainersIntegrationTest` skipped cleanly without Docker). |
| **Native PostgreSQL `:5433` Integration Suites** | **22 / 22 passed** | Includes `CallingPhase3AConversationalIntegrationTest` (`4/4` real Node worker <-> Spring Boot <-> PostgreSQL tests), `CallingUnifiedEnrollmentIntegrationTest` (`3/3`), `CallingDurableDispatchPostgresIntegrationTest` (`11/11`), `CallingOutcomePostgresConcurrencyTest` (`4/4`). |
| **Node 24 Voice Service Suite (`node --test`)** | **34 / 34 passed** (`0` failures) | `dialogue-state-and-intent.test.js`, `worker-e2e.test.js`, `outcomes.test.js`, `dispatch-ledger.test.js`, `gateway-durable-dispatch.test.js`. |
| **Frontend Production Build (`npm run build`)** | **Passed** | Vite 6.4.1 compiled 2,400 modules (`dist/` cleanly built). |
| **Browser Smoke & Calling UI Checks (Headless Edge)** | **Passed** (`22/22` Phase 0 + Calling UI isolation) | Zero console errors, zero uncaught page errors, zero HTTP 5xx; simulator preview badge verified. |
| **Flyway Migration Integrity (`northstar_phase0`)** | **`V1`–`V13` valid** | Zero new migrations required; `V13` checksum `-2107061353` preserved untouched. |

### Measured Branch & Line Coverage

| Component | Branch Coverage | Line Coverage | Notes |
|---|---|---|---|
| `CallingOutcomeAuthorization.java` (Java) | **99.49%** (`195/196`) | **100.00%** (`91/91`) | `99.19%` (`123/124`) on changed/new Phase 3A lines |
| `CallingIntentPolicy.java` (Java) | **92.67%** (`177/191`) | **100.00%** (`167/167`) | Full multi-turn grammar + 175 dataset scenarios |
| `CallingEnrollmentService.java` (Phase 2D regression) | **96.88%** (`31/32`) | **100.00%** (`28/28`) | Preserved |
| `CallingSimulatorService.java` (Phase 2A regression) | **100.00%** (`39/39`) | **100.00%** (`55/55`) | Preserved |
| `DispatchOutbox` / `DispatchWorker` / `DispatchState` | **97.87% / 100% / 100%** | **100.00%** | Preserved |
| `voice-service/src/lib/dialogue-state.js` (Node) | **96.88%** | **100.00%** | State machine & transition guards |
| `voice-service/profiles/northstar-cod-verify/agent.js` (Node) | **93.26%** | **98.88%** | Stateful dialogue, `/webhooks/context`, action proposals |
| `voice-service/src/lib/telemetry.js` (Node) | **92.00%** | **100.00%** | Correlated monotonic latency instrumentation |
| `voice-service/src/lib/intent-recognizer.js` (Node) | **91.74%** | **99.50%** | Contextual EN/HI/Hinglish/Devanagari fast-path + classifier port |
| `voice-service/src/livekit-worker.js` (Node) | **72.22%** | **89.40%** | Uncovered lines are the live `@livekit/agents` CLI bootstrap (`NO_VOICE_NODE_MODULES` offline) |
| **Overall Changed/New Java Lines vs Phase 2D (`644f8e7`)** | **88.24%** (`270/306`) | **98.80%** (`246/249`) | Critical dialogue/auth classes exceed `92%–99%`; remaining missed diff branches are defensive null/blank item guards in `CallingWorkflowService.summarizeOrderItems` (`21/38`) and controller empty-signature guards (`10/14`). |

---

## 8. Measured Offline Performance (Synthetic Benchmark — Not Live Provider Audio)

Measured across **40 full multi-turn worker sessions (`110` customer turns)** using deterministic streaming STT/TTS doubles and local loopback HTTP webhook/context servers (`performance.now()` monotonic clock):

| Metric | Measured Offline P50 | Measured Offline P95 | Long-Term Live Target | Scope Note |
|---|---|---|---|---|
| **Intent Classification (`recognizeFastPathIntent`)** | **0.11 ms** | **1.29 ms** | — | Deterministic Tier-1 fast-path |
| **Fast-Path Hit Rate / Unnecessary LLM Calls** | **100.0%** (`110/110`) | **`0` LLM calls** | Minimize LLM turns | Tier-2 invoked only on unrecognized speech |
| **Audible Worker Response (`speechEnd -> playoutStart`)** | **16.56 ms** | **32.98 ms** | `<800 ms` P50 / `<1,500 ms` P95 | **Offline fake STT/TTS + loopback HTTP** (excludes cloud ASR/TTS network RTT) |
| **Interruption Stop Latency (`bargeIn -> playoutStop`)** | **0.05 ms** | **0.24 ms** | `<200 ms` | Immediate local abort controller + `turnEpoch` fence |
| **Backend Context ACK (`/webhooks/context`)** | **16.63 ms** | **18.12 ms** | — | Loopback HTTP + HMAC + context verification |
| **Backend Outcome ACK (`/webhooks/provider`)** | **16.89 ms** | **17.87 ms** | — | Loopback HTTP + dual-HMAC + authorization |
| **Session Cleanup (`cleanup`)** | **0.006 ms** | **0.032 ms** | — | Deterministic room teardown + listener release |
| **Browser Audio Playout** | `UNMEASURED_OFFLINE` | `UNMEASURED_OFFLINE` | Measure in live WebRTC | Explicitly tagged `UNMEASURED_OFFLINE` when no WebRTC browser sink is attached |

---

## 8A. Local WebRTC Blocker & Provider-Free Worker Harness

- **Exact Local WebRTC Blocker:** `voice-service/node_modules` (`@livekit/agents`, `@livekit/rtc-node`) is not installed in the offline workspace, and neither a local `livekit-server` SFU binary nor Docker Desktop is available on this Windows host.
- **Mitigation Implemented:** `voice-service/src/livekit-worker.js` lazy-loads `@livekit/agents` only when executed directly as a CLI entrypoint and exports `runWorkerEntry`, allowing both `voice-service/test/worker-e2e.test.js` and `CallingPhase3AConversationalIntegrationTest` to execute the **real production worker loop**, real `createDialogue` capture pipeline, real dual-HMAC signing, and real Spring Boot + PostgreSQL `:5433` webhook endpoints over HTTP without simulating a separate mock conversation engine. Simulated audio frames are never labeled as human microphone audio.

---

## 9. Remaining Real-Provider Validation Requirements

Before enabling any live pilot calls (`CALLING_PROVIDER=VOICE_SERVICE` + `CALLING_DISPATCH_MODE=LIVE`):
1. Install `voice-service` npm dependencies in an isolated staging environment with a live `livekit-server` SFU and verify browser WebRTC + SIP participant track binding, Silero VAD turn boundaries, and actual `browserPlayoutLatencyMs`.
2. Benchmark live streaming STT/TTS providers (Sarvam / Deepgram / OpenAI / Cartesia) against the `<800 ms` P50 / `<1,500 ms` P95 audible latency and `<200 ms` barge-in stop targets.
3. Evaluate real spoken Hindi, Hinglish, and Indian-accented English audio (background traffic noise, code-switching, low-SNR mobile codecs, spoken alphanumeric order references) and calibrate the `0.90` STT confidence veto threshold empirically.

---

## 10. Known Limitations

1. **Downstream Review Execution Deferred to Phase 3B:** `CALLBACK_REQUEST`, `ADDRESS_CHANGE_REQUEST`, `OPT_OUT`, and `HUMAN_ASSISTANCE` emit validated `ActionProposal` records and transition the session safely to `ESCALATED` (`REQUIRES_HUMAN_REVIEW`) without mutating canonical shipping addresses, writing global customer opt-outs, or auto-scheduling callback dispatches.
2. **Closed Template Grammar on Commercial Confirmation:** To preserve Phase 2B zero-hallucination guarantees, `CallingIntentPolicy` validates that `AGENT` prompts match approved grounded templates; free-form unverified LLM speech remains prohibited on commercial confirmation paths.
3. **Inherited Infrastructure Constraints:** Single-host SQLite WAL ledger on `voice-service` (`dispatch-ledger.js`), positive-only LiveKit participant lookup (`livekit-server-sdk@2.15.1`), local CPU RAM block on `Qwen3-VL-2B-Instruct` (`ai-service` remains offline and outside the voice loop), and Docker Desktop absence locally.

---

## 11. Files Changed & Local Git Checkpoint

- **Local Feature Branch:** `feat/calling-conversational-intelligence`
- **Verified Phase 3A Checkpoint Commit:** `92d498a5a85a0fcbc5abd04246159107db2351cc`
- **New Files:**
  - `voice-service/src/lib/dialogue-state.js`
  - `voice-service/src/lib/intent-recognizer.js`
  - `voice-service/src/lib/telemetry.js`
  - `voice-service/test/dialogue-state-and-intent.test.js`
  - `voice-service/test/worker-e2e.test.js`
  - `server/src/main/java/com/ordexa/calling/dto/RecipientContextDtos.java`
  - `server/src/test/java/com/ordexa/calling/CallingPhase3AConversationalIntegrationTest.java`
  - `server/src/test/resources/calling/v2/conversational-phase3a.tsv`
  - `docs/AI_CALLING_PHASE_3A_CONVERSATIONAL_INTELLIGENCE_REPORT.md`
- **Modified Files:**
  - `voice-service/profiles/northstar-cod-verify/agent.js`
  - `voice-service/src/livekit-worker.js`
  - `server/src/main/java/com/ordexa/calling/dto/OutcomeProposal.java`
  - `server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java`
  - `server/src/main/java/com/ordexa/calling/service/CallingOutcomeAuthorization.java`
  - `server/src/main/java/com/ordexa/calling/service/CallingWorkflowService.java`
  - `server/src/main/java/com/ordexa/calling/controller/CallingWebhookController.java`
  - `server/src/main/java/com/ordexa/config/SecurityConfig.java`
  - `server/src/main/resources/application-test.yml`
  - `server/src/test/java/com/ordexa/calling/service/CallingIntentPolicyTest.java`
  - `server/src/test/java/com/ordexa/calling/service/CallingOutcomeAuthorizationTest.java`
  - `docs/AI_CALLING_OUTCOME_CONTRACT.md`
  - `docs/ENGINEERING_HANDOVER.md`

---

## 12. Recommended Phase 3B Starting Point

**Phase 3B — Business Action Execution Workflows & Post-Call RTO/NBIE Intelligence Integration:**
1. **Callback Scheduling & DND Policy Execution:** Consume validated `ActionProposal(CALLBACK_REQUEST, preferredWindow)` outcomes to schedule bounded, TRAI-DND-compliant follow-up call attempts (`MORNING` / `AFTERNOON` / `EVENING` / `LATER`) within `CallSession.maxAttempts` without manual re-entry.
2. **Operator Review Queue & Staged Address / Opt-Out Resolution:** Add merchant operator review actions (`APPROVE` / `REJECT`) for `ADDRESS_CHANGE_REQUEST`, `CANCELLATION_REQUEST`, `WRONG_RECIPIENT`, and `OPT_OUT` proposals with optimistic `order_version` checks and auditable customer DNC updates.
3. **Event-Driven RTO V2 & NBIE Post-Call Re-evaluation:** Trigger deterministic V2 RTO risk and NBIE rescue recomputation immediately after authorized call outcomes (`CONFIRMED`, `DELIVERY_DISPUTE`, `CALLBACK_REQUESTED`, `ESCALATED`, `NO_ANSWER` exhaustion) while suppressing duplicate NBIE outreach whenever a `CallSession` is active or already resolved.
