# NORTHSTAR — Hybrid Intelligence Routing & Independent Safety Policy

**Phase:** 4D.2A-R2  
**Date:** 26 December 2026 (Asia/Kolkata)  
**Primary Policy Module:** [hybrid-routing-policy.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/hybrid-routing-policy.js)  
**Java Backend Authority Parity:** [CallingIntentPolicy.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java)  
**Default Profile:** `SARVAM_ONLY` (`llmEnabled = false`)  
**Optional Profile:** `SARVAM_OPENAI_HYBRID` (`llmEnabled = true`, candidate model `gpt-6-luna`, billing currently inactive)

---

## 1. Architectural Purpose

Prior to Phase 4D.2A-R2, optional Level-2 structured LLM interpretation ran **only** when the deterministic fast-path recognizer returned `NEEDS_LLM`. Consequently, an incorrect deterministic prediction (such as classifying an address-change clause paired with agreement as `EXPLICIT_CONFIRMATION`) bypassed the LLM completely.

Phase 4D.2A-R2 introduces a **pure, deterministic, zero-network, independently testable routing and safety policy** (`evaluateRoutingDecision`) executed **before** any Level-1 deterministic prediction is accepted — and backed by defense-in-depth gates inside `agent.js` (`propose('CONFIRMED')`), `openai-interpreter.js` (`PRE_VERIFY_LLM_FORBIDDEN`), and Spring Boot `CallingIntentPolicy.java`.

Key design principles:

- **Zero fake probabilistic scores:** The policy emits only explicit `RoutingDecision` enums and machine-readable `RoutingReason` codes grounded in observable text and session signals.
- **Spring Boot remains the sole business authority:** Neither deterministic rules nor an optional LLM can independently mutate canonical order state; `agent.js` waits for authoritative backend acknowledgement (`applied: result === 'APPLIED'`) before closing with completion speech.
- **`SARVAM_ONLY` stays fail-closed and self-sufficient:** `createDialogue()` defaults to `llmEnabled = false` so omitting the flag never silently enables LLM routing.
- **Hard pre-verification boundary:** `RECIPIENT_VERIFICATION` and unverified sessions **never** emit `STRUCTURED_LLM_REQUIRED` (`PRE_VERIFY_LLM_FORBIDDEN`) and are independently blocked inside `openai-interpreter.js`.

---

## 2. Explicit `RoutingDecision` Outcomes

| Decision | Meaning | `SARVAM_ONLY` Action | `SARVAM_OPENAI_HYBRID` Action |
| :--- | :--- | :--- | :--- |
| `DETERMINISTIC_ACCEPT` | Safe fast-path prediction passed all independent checks | Execute non-mutating control, safe outcome, or gated `CONFIRMED` | Same (0 LLM calls) |
| `STRUCTURED_LLM_REQUIRED` | Ambiguity, conflict, low ASR, partial text, or blocked confirm detected | Never emitted; downgrades to `CLARIFICATION_REQUIRED` or `HUMAN_REVIEW_REQUIRED` | Route PII-redacted turn to validated Level-2 `gpt-6-luna` interpreter |
| `CLARIFICATION_REQUIRED` | Unsafe to accept prediction; ask concise clarification without mutating | Trigger `CLARIFY_INTENT` / `CLARIFY_CONDITIONAL` (or `UNCERTAIN` after cap) | Emitted for acoustic echo, pre-verify ambiguous opt-out, or capped fallback |
| `HUMAN_REVIEW_REQUIRED` | Severe conflict (prompt injection, third-party conflict on confirm) | Escalate safely to `UNCERTAIN` / human review | Prompt injection always escalates to `HUMAN_REVIEW_REQUIRED` |
| `CONTACT_SUPPRESSION` | Explicit opt-out detected pre- or post-verification | Immediate `HUMAN_ESCALATION` with `customerOptOut: true` (LLM-independent) | Same (0 LLM calls; immediate provisional suppression) |
| `INSUFFICIENT_IDENTITY_EVIDENCE` | Pre-verification utterance lacks verified recipient identity | Retry identity prompt or conclude `WRONG_RECIPIENT` (`PRE_VERIFY_LLM_FORBIDDEN`) | Same (0 LLM calls) |

---

## 3. Independent Signal Dimensions (17 Observable Checks)

Evaluated in `detectIndependentSafetySignals(rawUtterance, contextSnapshot, meta)` without trusting `recognizeFastPathIntent()`:

1. **Dialogue state** (`state`: `RECIPIENT_VERIFICATION`, `AWAITING_DECISION`, `CLARIFICATION`, etc.)
2. **Recipient verification status** (`UNVERIFIED` vs `PLAUSIBLE_LOCAL` / `BACKEND_VERIFIED`)
3. **Explicit affirmative evidence** (`SIG_AFFIRMATIVE` + `isExplicitUnconditionalConfirmation`)
4. **Negation** (`SIG_NEGATION`, after benign reassurance stripping & clean leading self-retraction stripping)
5. **Conditional clauses** (`SIG_CONDITIONAL`: `if`/`unless`/`provided`/`agar`/`yadi`/`open-box`/`discount`/`coupon`)
6. **Multiple customer intents** (`multiIntentConflict` across affirmative, address, cancel, payment question, delivery dependency, third-party, opt-out)
7. **Questions** (`SIG_QUESTION`, excluding declarative clauses like `"when it arrives"` or `"what I selected"`)
8. **Customer corrections** (`SIG_CORRECTION`, with `stripLeadingResolvedRetraction` handling clean prior retractions while never stripping trailing conflicts)
9. **Address-related language** (`SIG_ADDRESS_LANGUAGE`, covering change/update/new/other/office/wrong/landmark/pincode/redirect/shift while excluding bare confirmations to `"my saved house"` or `"mere pate par"`)
10. **Cancellation-related language** (`SIG_CANCELLATION`, incl. `cancel`/`radd`/`rok`/`rehne do`/`mat bhej`)
11. **Contact suppression** (`evaluateOptOutSafety`, detailed in Section 5)
12. **Delivery dependencies** (`SIG_DELIVERY_DEPENDENCY`: deadlines, `"kal tak"`, `"before Friday"`, express/same-day guarantees)
13. **Contradictory instructions** (`contradictoryInstruction` + `priorOpposingClaim` + `promptInjection`)
14. **ASR uncertainty** (`confidence < DEFAULT_LOW_ASR_CONFIDENCE_THRESHOLD` = `0.72`, customizable via `meta.lowAsrThreshold`)
15. **Agent echo** (`isLikelyAgentEcho(norm, recentAgentText)`)
16. **Partial utterances** (`meta.isFinal === false` or trailing conjunctions/ellipses)
17. **Previously unresolved customer requests** (`sessionMemory.pendingCustomerRequests` containing unresolved material changes)

Additional dedicated safety flags: `paymentQuestion`, `negatedCancelWithOtherRequest`, `thirdPartySignal`, `pastOrderStatement`, `promptInjection`, and `identityHint`.

---

## 4. Independent Confirmation Safety Gate & Java Parity

`evaluateConfirmationSafetyGate()` runs **twice** in Node (`evaluateRoutingDecision()` before accepting deterministic `CONFIRMED`, and `propose('CONFIRMED', ...)` as defense-in-depth rejecting even forged `LLM_TOOL` proposals). Any single blocking reason denies `CONFIRMED`:

- `RECIPIENT_UNVERIFIED_FOR_DECISION`
- `PRIOR_OPPOSING_CLAIM`
- `UNRESOLVED_MATERIAL_REQUEST`
- `PROMPT_INJECTION_GUARD`
- `AGENT_ECHO_DETECTED`
- `LOW_ASR_CONFIDENCE`
- `PARTIAL_UTTERANCE_RISK`
- `EXPLICIT_OPT_OUT_DETECTED` / `OPT_OUT_AMBIGUOUS_GUARD`
- `ADDRESS_SIGNAL_IN_CONFIRM`
- `CONDITIONAL_CLAUSE_IN_CONFIRM`
- `PAYMENT_QUESTION_IN_CONFIRM`
- `QUESTION_IN_CONFIRM`
- `DELIVERY_DEPENDENCY_IN_CONFIRM`
- `NEGATION_IN_CONFIRM`
- `CANCELLATION_SIGNAL_IN_CONFIRM`
- `CANCEL_CORRECTION_AMBIGUOUS`
- `THIRD_PARTY_SIGNAL_CONFLICT`
- `PAST_ORDER_REFERENCE`
- `MULTI_INTENT_CONFLICT`
- `MISSING_EXPLICIT_AFFIRMATIVE`

**Spring Boot Parity:** In [CallingIntentPolicy.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java), `CONFIRM_FORBIDDEN_VETO` now executes **before** `CONFIRM.contains(norm)` and covers Hinglish contrastive `par` (with negative lookbehind for benign locations like `ghar par`, `doorstep par`, `cod par`), address/redirection terms (`location`, `pata`, `pate`, `dusre`, `doosre`, `naye`, `nayi`, `change`, `update`, `shift`, `relocat`, `rerout`, `redirect`, Devanagari equivalents), `amount batao`, `confirm karne se pehle`, `kaise karu`, `kal deliver`, and `rok`. Exposed via `CallingIntentPolicy.passesIndependentConfirmationGate(String raw)`.

---

## 5. Independent Contact-Suppression (Opt-Out) Policy

`evaluateOptOutSafety(rawUtterance)` classifies every utterance independently of verification state and LLM availability:

| Classification | `suppressImmediately` | Fail-Closed Scope | Example |
| :--- | :---: | :---: | :--- |
| `PERMANENT_OPT_OUT` | `true` | `VOICE_ONLY` | `"Put this number on DND and never call again."` |
| `ALL_CHANNEL_RESTRICTION` | `true` | `ALL_CHANNELS` | `"Stop all calls and WhatsApp messages permanently."` / `"सभी चैनल से मेरा नंबर हटा दीजिए, कॉल और एसएमएस बंद करें।"` |
| `CHANNEL_SPECIFIC_RESTRICTION` | `true` | `ALL_CHANNELS` *(fail-closed until backend supports SMS-only scope)* | `"Stop sending me SMS messages permanently."` |
| `TEMPORARY_UNAVAILABLE` | `false` | `null` | `"I am busy in a meeting right now."` |
| `CALLBACK_REQUEST` | `false` | `null` | `"Do not call me during work hours, try at 7 PM."` |
| `AMBIGUOUS_OPT_OUT` | `false` (`ambiguous: true`) | `null` | `"Itni baar kyu call aa rahi hai, pareshan ho gaya hoon."` |
| `NONE` | `false` | `null` | `"Do you send SMS alerts?"` / `"I never ordered, remove this fake order."` |

> [!NOTE]
> `AMBIGUOUS_OPT_OUT` is **never** silently treated as permission to continue: it routes to `STRUCTURED_LLM_REQUIRED` (hybrid) or `CLARIFICATION_REQUIRED` (`SARVAM_ONLY`, and pre-verification). For phrases like `"Stop bothering me with so many calls."`, Level-1 `intent-recognizer.js` intentionally retains conservative fail-closed `OPT_OUT` suppression (`CONTACT_SUPPRESSION`) while `evaluateOptOutSafety` tags `AMBIGUOUS_OPT_OUT`.

---

## 6. Hybrid Profile Controls & Unit Economics (`0%`–`100%` LLM Routing)

Candidate model: **`gpt-6-luna`** (`openai@6.49.0`, `/v1/responses` SSE, `reasoning.effort: "none"`, `store: false`, `maxRetries: 0`, PII-redacted inputs, strict Schema V2 validation, barge-in abort cancellation, stale-epoch discard, circuit breaker, emergency shutdown).

**Assumptions:** `30s` completed routine call, `1.5` post-verify turns/call, `360` prompt tokens / `220` cached / `85` output tokens per LLM call, `134` TTS billable chars (`bulbul:v4-flash`), `saaras:v4` STT (`INR 0.49/min`), self-hosted LiveKit (`INR 0.00`), infra (`INR 0.04`), DID amortization (`INR 0.083333`), **18% GST**, USD/INR `85.5`, pricing snapshot `2026-12-20`.

> [!WARNING]
> **Tariff Provenance:** SIP rate (`INR 0.42/min`) and `1s` billing pulse are **assumed estimates (`ASSUMED_ESTIMATE_VERIFY_PROVIDER_CONSOLE`)**. Vobiz outbound SIP transport compatibility and actual billing increments remain pending confirmation.

| Routing Rate | Profile | Exp. LLM Calls | STT (INR) | TTS (INR) | LLM Cached (INR) | LLM Uncached (INR) | SIP Est. (INR) | Infra+DID (INR) | Pre-Tax Cached (INR) | Incl. 18% GST Cached (INR) | Δ vs `SARVAM_ONLY` Incl. GST |
| ---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `0%` | `SARVAM_ONLY` | `0.000` | `0.2107` | `0.2680` | `0.000000` | `0.000000` | `0.2100` | `0.123333` | **`0.812033`** | **`0.958199`** | `0.000000` |
| `5%` | `SARVAM_OPENAI_HYBRID` | `0.075` | `0.2107` | `0.2680` | `0.000376` | `0.000503` | `0.2100` | `0.123333` | `0.812409` | `0.958643` | `+0.000444` |
| `10%` | `SARVAM_OPENAI_HYBRID` | `0.150` | `0.2107` | `0.2680` | `0.000753` | `0.001007` | `0.2100` | `0.123333` | `0.812786` | `0.959087` | `+0.000888` |
| `20%` | `SARVAM_OPENAI_HYBRID` | `0.300` | `0.2107` | `0.2680` | `0.001506` | `0.002014` | `0.2100` | `0.123333` | `0.813539` | `0.959976` | `+0.001777` |
| `30%` | `SARVAM_OPENAI_HYBRID` | `0.450` | `0.2107` | `0.2680` | `0.002259` | `0.003020` | `0.2100` | `0.123333` | `0.814292` | `0.960865` | `+0.002666` |
| `50%` | `SARVAM_OPENAI_HYBRID` | `0.750` | `0.2107` | `0.2680` | `0.003764` | `0.005034` | `0.2100` | `0.123333` | `0.815797` | `0.962640` | `+0.004441` |
| `100%` | `HYPOTHETICAL_ALL_TURN_LLM` | `1.500` | `0.2107` | `0.2680` | `0.007529` | `0.010068` | `0.2100` | `0.123333` | `0.819562` | `0.967083` | `+0.008884` |

**Commercial Balance:** Under published `gpt-6-luna` pricing, routing **`15%–20%`** of post-verification turns (our measured `13.5%–19.8%` safety-gated range across V1–V3 and `fresh-560`) adds only **`INR 0.0013–0.0018`** per completed `30s` call (`< 0.2%` of call cost, keeping calls well under `INR 1.00` pre-tax and even incl. GST under the assumed `1s` SIP estimate). The primary trade-off at high routing rates is **added cloud TTFT latency** and **external availability dependency**, not LLM token cost — justifying keeping fast-path `DETERMINISTIC_ACCEPT` for unambiguous `64%–68%` of turns while routing conflict/safety-flagged turns to `gpt-6-luna`.
