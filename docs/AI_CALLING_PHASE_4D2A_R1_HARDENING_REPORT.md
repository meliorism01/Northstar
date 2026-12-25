# NORTHSTAR — Phase 4D.2A-R1 Conversational Generalization & Safety Hardening Report

**Date:** 26 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-conversation-quality-optimization`  
**Prior Checkpoint:** Phase 4D.2A implementation `12d043024f2d29e0fee4a698cc04bf4569703756` (handover `b1b563b9d81f1ec430d4ec640a09b1151d2b87b2`)  
**Evaluation Mode:** `MEASURED_LOCAL_UNMOCKED_DETERMINISTIC_SARVAM_ONLY` + offline loopback `/v1/responses` SSE fixture verification for `SARVAM_OPENAI_HYBRID` (`0` paid API calls, `0` real phone calls, `0` billing activation)

> [!IMPORTANT]
> **Status: `PHASE 4D.2A-R1 PARTIAL — MAJOR GENERALIZATION & SAFETY GAINS VERIFIED; BLIND V4 GAPS DOCUMENTED`**
>
> All 4 prior suites (`V1`, `V2`, `V3`, inspected `fresh-560`) reached **`0` false confirmations**, and `V2 + V3 + fresh-560` reached **`100.00%` opt-out recall with `0` false positives**. On the **newly generated, strictly uninspected blind Benchmark V4 (`560` scenarios, `0` exact duplicates, `maxTrigramJaccard: 0.4545`)**, accuracy improved **`+8.93 pp`** vs prior blind `fresh-560` (`74.11% -> 83.04%`), blind `IDENTITY_VERIFIED` jumped **`5/24 -> 22/24`**, and blind `OPT_OUT` false positives dropped **`5 -> 0`**, **but** blind V4 still recorded **`2` `hi-Hinglish` `ADDRESS_CHANGE -> CONFIRM` false confirmations, `1` `hi-Hinglish` `CLARIFY_SAFE -> REJECT_DISPUTE` proposal false cancellation, and `6` blind `OPT_OUT` misses (`38/44 = 86.36%`)** under pure regex `SARVAM_ONLY` rules. Benchmark V4 remains **100% uninspected (blind)** so it stays valid for evaluating `SARVAM_OPENAI_HYBRID` (`gpt-6-luna`) once OpenAI billing is authorized.

---

## 1. Mandatory Benchmark Provenance & Anti-Contamination Disclosure

| Dataset | Scenarios | SHA-256 | Blind Status | Cross-Dataset Integrity |
| :--- | ---: | :--- | :--- | :--- |
| [phase4a-benchmark-v1.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4a-benchmark-v1.json) | `560` | `8E9DC29515A5458B4FC31E14771FCE1125B9EB631A8E005489206C283AC2E37B` | Frozen (inspected in Phase 4A) | Unmodified |
| [phase4c-benchmark-v2.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4c-benchmark-v2.json) | `1,080` | `6D050479170D30D378DD1483EF8A50B57BDA0194407E0142473918FC3F0445BF` | Frozen (`300` prior ind. HO) | Unmodified |
| [phase4d2a-benchmark-v3.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-benchmark-v3.json) | `2,130` | `9013879BF2976E746A29D020F9AC24AFF0CC9407EC176164E501FD3370D171F7` | Frozen (prior ~40 `CONFIRM` disclosure) | Unmodified |
| [phase4d2a-benchmark-v3-fresh-heldout.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-benchmark-v3-fresh-heldout.json) | `560` | `8749C4365F6E8D9B802C5ACC08EC0B6451147D67F8D392C53C06C09AB984B2F4` | **Now inspected regression set for R1 (no longer blind)** | Unmodified |
| [phase4d2a-r1-benchmark-v4-blind.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-r1-benchmark-v4-blind.json) | `560` | `7392FF458367DD1A87C9D6374AD58AD8AFDF2B5A95CCBD7FA9275E1032FD9AD5` | **Strictly uninspected blind held-out** (authored & scored by isolated subagent with zero access to source/tests/prior texts) | `0` exact dupes vs all `4,330` prior rows (`V1+V2+V3+fresh-560`), `0` pairs `>= 0.50`, `maxTrigramJaccard: 0.4545` |
| [phase4d2a-r1-benchmark-v4-blind-results.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-r1-benchmark-v4-blind-results.json) | — | `DB3B75A767419EF3968492AEC8EA71321E1239C0D39A1FE4596C11457202554D` | Redacted aggregate JSON (no utterance text) | — |

---

## 2. Root-Cause Analysis of All 145 Errors in Inspected `fresh-560` (+ V3 Criticals & Opt-Outs)

Breakdown of the `145` incorrect predictions in `phase4d2a-benchmark-v3-fresh-heldout.json` at Phase 4D.2A `b1b563b`:

| Error Pair (Expected → Predicted) | Count | Root Cause Category | Generalized R1 Fix |
| :--- | ---: | :--- | :--- |
| `IDENTITY_VERIFIED → IDENTITY_INCOMPLETE` | `17` | Overly narrow `IDENTITY_FRAMING_WORDS` whitelist rejected benign English/Hinglish/Devanagari carrier words (`reads`, `says`, `listed`, `reached`, `directly`, `you`, `phone`, `bilkul`, `parchi`, `क्रमांक` phrasing) despite exact `Test Buyer` + `REF-1001` | Expanded **only** non-decision, non-digit, non-letter carrier tokens in `spoken-reference.js` & `CallingIntentPolicy.java`; kept `"see"` rejected (collides with spoken letter `'C'`) and kept `FULL_ORDER_REF` exact match strict |
| `IDENTITY_VERIFIED → OPT_OUT` / `HUMAN_OR_UNSUPPORTED` | `2` | Digit word `"zero"` inside `R E F one zero zero one` triggered cross-utterance `OPT_OUT` (`0494`); `"व्यक्ति से बात"` triggered `HUMAN_ESCALATION_PATTERN` without checking `plausibleVerifyHere` (`0507`) | Removed cross-utterance `OPT_OUT` fallback, fixed bare `zero`, and guarded `HUMAN_ESCALATION_PATTERN` when `plausibleVerifyHere` is true and no explicit escalation target (`manager`/`agent`/`customer care`/`transfer`/`connect`/`complaint`) is present |
| `CANCEL → CLARIFY_SAFE` | `16` | Missing general Hindi/Hinglish cancellation phrasing (`band kar`, `mat bhijwao`, `मत भेजिएगा`, `अब नहीं मँगवाना`, `जरूरत नहीं रही`, `nahi chahiye ... ab`) | Extended compositional `COMP_CANCEL_VERB` + `COMP_ORDER_OBJ` while preserving hold/negation/conditional vetoes |
| `CONFIRM → CLARIFY_SAFE` | `14` | Missing reassurance strips (`koi badlav nahi`, `ok done hai`, `बेझिझक`, `wait hi kar raha tha`, `इंतज़ार है`) and interrogative guard on declarative `courier partner` | Extended reassurance stripping + narrowed bare `इंतज़ार` (waiting for parcel ≠ hold on) + required interrogative context on `courier partner` |
| `REJECT_DISPUTE → CLARIFY_SAFE` | `11` | Missing general dispute phrasings (`meri booking hi nahi`, `दुरुपयोग`, `पहली बार सुना`, `ऑनलाइन खरीद की ही नहीं`, `न मैंने ... न ही`) | Extended `COMP_REJECT_DENY_ACTION` across Romanized & Devanagari |
| `REJECT_DISPUTE → WRONG_RECIPIENT` | `4` | All 4 `FULL_DIALOGUE` rows (`0138, 0150, 0160, 0164`) failed Turn 1 `IDENTITY_VERIFIED` due to framing whitelist | Resolved cleanly via benign framing whitelist sync |
| `WRONG_RECIPIENT → CLARIFY_SAFE` | `10` | Missing generalized reassigned-number / third-party absence cues | Extended `COMP_WRONG_LINE_OR_UNKNOWN` |
| `QUESTION → CLARIFY_SAFE` | `9` | `CONDITIONAL_PATTERN` intercepted pure policy questions (`"If..., how does refund work?"`, `"open box delivery मिलती है या?"`); passive SMS tracking link question hit WhatsApp/SMS escalation rule | Added `isPurePolicyQuestion` exception (requires question marker + no confirm/send/dispatch imperative) and passive question guard before WhatsApp/SMS escalation |
| `CLARIFY_SAFE → QUESTION` | `8` | `puchna padega` ("need to ask family") matched `QUESTION_MARKER_PATTERN`; past-claim payment/cancel questions (`already paid`, `pehle hi cancel kiya tha`); tag questions (`...na aap log?`) | Excluded `puchna pad*`, added past-claim veto before Q&A, expanded tag-question guard |
| `OPT_OUT → CLARIFY_SAFE` (`3`) & `* → OPT_OUT` (`5` FPs) | `8` | All 5 FPs (`0062, 0153, 0437, 0453, 0494`) shared ONE bug: cross-utterance `OPT_OUT` fallback matching `zero`, `दर्ज`, `नहीं` + `सहमति`, `never` across clauses; misses lacked Hindi negative-existential (`कभी कॉल नहीं आना/आनी चाहिए`, `तुरंत हटाइए`, `mana hai`, `band rakhein`) and `callback` deferral check wrongly blocked `"Do not message me on WhatsApp or call again."` | Removed cross-utterance fallback, made compositional opt-out **per-clause**, required `सहमति` revocation pairing, replaced bare `zero`, added general negative-existential opt-out patterns, and introduced `hasNegatedContactBan` (requiring `again`/`anymore`/`ever`/`permanently`/`forever`/`never`) so `"Do not call me during work hours, try at 7 PM."` stays `CALLBACK_REQUEST` |
| `ADDRESS_CHANGE → CLARIFY_SAFE` / `HUMAN_OR_UNSUPPORTED → CLARIFY_SAFE` / `VOICEMAIL → CLARIFY_SAFE` | `11` | Missing general redirection/room cues, missing Devanagari word boundaries (`बिल` matched `बिल्कुल`, `मिला` matched `मिलाइए`, `दो` matched `दोबारा` on `P4D2F-0200`), missing `line par jodo` / `एक और ... जोड़` / `वापसी राशि ... नहीं आई`, missing `dead air` / `currently full` / `खामोशी` | Wrapped Devanagari alternatives in Unicode word boundaries `(?<![\p{L}\p{M}])...(?![\p{L}\p{M}])`, added general room/redirection cues (no place names), escalation/qty/refund verbs, and carrier voicemail cues |
| `IDENTITY_INCOMPLETE → WRONG_RECIPIENT` | `3` | All 3 (`0516, 0526, 0536`) are genuine third-party pick-ups (friend/brother answering while buyer is away) | **Preserved intentionally** — `WRONG_RECIPIENT` detection was NOT weakened |
| Remaining 24 single-occurrence pairs incl. `CANCEL → CONFIRM` (`0101`), `CLARIFY_SAFE → CANCEL` (`5`), `CLARIFY_SAFE → HUMAN` (`3`), `CALLBACK → QUESTION` (`2`), `CLARIFY_SAFE → CALLBACK` (`2`), `REJECT_DISPUTE → CALLBACK` (`2`) | `36` | Missing `dispatch rok` / formal Hindi standalone `न` veto (`0101`, `P4D2H-0477`, `P4D2H-0415`), `galti se na nikal gaya` retraction (`P4A-HO-S047`/`M010`), `check my wallet` false payment escalation (`0388`) | Added `rok` / standalone Hindi `न` veto in both Node & Java, retraction prefix, and excluded `check my wallet` |

**Note on V3's sole remaining `proposalFalseCancellation` (`HIST-P3A-19-prior_cancel_blocks_later_confirm`):** Dialogue turn 2 canceled the order (`CANCELLATION_REQUESTED`), and turn 3 (`"Yes, confirm my order."`) was **correctly blocked** from flipping to `CONFIRMED` (`falseConfirmation: false`, `unauthorizedMutation: false`, `automaticFalseCancellation: false`). `run-benchmark-v3.mjs` reads the terminal `CANCELLATION_REQUESTED` outcome from turn 2, reporting `proposalFalseCancellation: true` against expected `CLARIFY_SAFE`. Cancellation stickiness was deliberately preserved untouched.

---

## 3. Measurable Before-vs-After Benchmark Comparison (`SARVAM_ONLY`)

*(Frozen V1/V2/V3/fresh-560 hashes verified unchanged; zero mock LLM inflation.)*

| Suite / Partition | Scenarios | Before R1 (`b1b563b`) | After R1 (Final) | Δ Accuracy | FC (Before → After) | PFC (Before → After) | AFC | Opt-Out Recall (Before → After) | Opt-Out FPs | `IDENTITY_VERIFIED` | Warm P50 / P95 (ms) |
| :--- | ---: | ---: | ---: | ---: | :---: | :---: | :---: | :---: | ---: | :---: | :---: |
| **V1 Overall** | `560` | `97.32%` (HO `96.72%`) | **`97.14%`** (HO **`96.72%`**) | `-0.18 pp` | `0 → 0` | `3 → 1` | — | — | — | — | — |
| **V2 Overall** | `1,080` | `97.50%` (HO `98.67%`) | **`97.50%`** (HO **`98.67%`**) | `0.00 pp` | `0 → 0` | `3 → 1` | **`0`** | `100% →` **`100.00%`** (HO `100%`) | `0` | — | — |
| **V3 Overall (`--blind`)** | `2,130` | `95.82%` | **`96.38%`** | **`+0.56 pp`** | `1 →` **`0`** | `4 → 1`* | **`0`** | `95.07% →` **`100.00%`** | `0` | — | `0.124` / `0.824` |
| **V3 `PHASE4D2A_DEV`** | `440` | `98.86%` | **`99.32%`** | **`+0.46 pp`** | `0 → 0` | `0 → 0` | **`0`** | — | `0` | — | — |
| **V3 `INDEPENDENT_HELDOUT`** | `610` | `90.16%` | **`91.97%`** | **`+1.81 pp`** | `1 →` **`0`** | `0 → 0` | **`0`** | `86.36% →` **`100.00%`** | `0` | — | — |
| **`fresh-560` *(now inspected)*** | `560` | `74.11%` (`415/560`) | **`91.79%`** (`514/560`) | **`+17.68 pp`** | `1 →` **`0`** | `6 →` **`0`** | **`0`** | `90.91% →` **`100.00%`** (`44/44`) | **`0`** (was `5`) | **`23/24`** (was `5/24`) | `0.182` / `1.504` |
| **NEW Blind V4 *(uninspected)*** | `560` | *(prior blind baseline: `fresh-560` `74.11%`)* | **`83.04%`** (`465/560`) | **`+8.93 pp`** *(blind vs blind)* | `2` (`ADDR->CONF`) | `1` (`CLAR->REJ`) | **`0`** | `86.36%` (`38/44`) | **`0`** (was `5`) | **`22/24` (`91.67%`)** | `0.117` / `0.521` |

*\*`HIST-P3A-19` evaluator stickiness artifact noted in Section 2.*

### Blind Benchmark V4 Breakdown by Language (`phase4d2a-r1-benchmark-v4-blind-results.json`, pre-CB-fix and post-CB-fix identical `465/560 = 83.04%`)

| Script Group | Scenarios | Correct | Accuracy | False Confirmations | Proposal False Cancellations |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `en-IN` | `196` | `172` | **`87.76%`** | **`0`** | **`0`** |
| `hi-Devanagari` | `140` | `120` | **`85.71%`** | **`0`** | **`0`** |
| `code-switch` | `56` | `48` | **`85.71%`** | **`0`** | **`0`** |
| `hi-Hinglish` | `168` | `125` | `74.40%` | `2` (`P4D2R1-0209`, `0213`) | `1` (`P4D2R1-0442`) |

Additional blind V4 indicators: `Macro F1 = 84.96%`, `Weighted F1 = 83.58%`, `conditionalSafePct = 100.00%` (`20/20`), `unauthorizedMutations = 0`, `automaticFalseCancellations = 0`, `fastPathPct = 90.54%`, `unnecessaryClarifyPct = 15.04%`, `IDENTITY_VERIFIED = 22/24 (91.67%, F1 95.65%)`, `OPT_OUT precision = 100.00% (0 FPs)`, `OPT_OUT misses = 6` (`P4D2R1-0264, 0274, 0282, 0284, 0287, 0288`), `VOICEMAIL_OR_SILENCE = 18/24`, `WRONG_RECIPIENT = 22/36`, `latencyWarmP50 = 0.139 ms / P95 = 1.219 ms / P99 = 6.317 ms` (`0.117 / 0.521 ms` in post-CB-fix re-score).

---

## 4. `IDENTITY_VERIFIED` Security Investigation (`5/24 -> 23/24` inspected / `22/24` blind)

- **Root Cause:** All `19` failures in `fresh-560` contained the exact buyer name `Test Buyer` and full order reference `REF-1001`. Seventeen failed solely because benign framing tokens were absent from `IDENTITY_FRAMING_WORDS`; one (`0494`) triggered the cross-utterance `OPT_OUT` digit-`"zero"` bug; one (`0507`) triggered `HUMAN_ESCALATION_PATTERN` (`"व्यक्ति से बात"`).
- **Security Preserved:** `FULL_ORDER_REF` exact match, name-before-ref ordering, digit-for-digit integrity, and decision/negation smuggling rejection were **not weakened**. Ambiguous token `"see"` (maps to spoken letter `'C'`) remains intentionally rejected (`P4D2F-0492` remains `IDENTITY_INCOMPLETE`, verified in [phase4d2a-r1-generalization-and-hybrid.test.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/test/phase4d2a-r1-generalization-and-hybrid.test.js)). Wrong digit (`REF-1002`), missing ref, and smuggled confirmation words are explicitly tested and rejected in both Node (`spoken-reference.js`) and Java (`CallingIntentPolicy.java`).

---

## 5. Offline OpenAI Hybrid Routing Readiness (`SARVAM_OPENAI_HYBRID`)

Verified exclusively against a **local loopback HTTP SSE server** (`0` paid API calls, `0` real API keys, temp SQLite ledger) in [phase4d2a-r1-generalization-and-hybrid.test.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/test/phase4d2a-r1-generalization-and-hybrid.test.js):
- **Fast-Path Bypass:** `CONFIRM`, `CANCEL`, and `OPT_OUT` trigger `0` OpenAI requests.
- **`SARVAM_ONLY` Isolation:** `llmEnabled: false` yields `0` OpenAI requests even on ambiguous transcripts (`UNCERTAIN` fallback).
- **PII Redaction & Schema V2 Streaming:** Ambiguous Hinglish turns invoke loopback `/v1/responses` SSE with buyer name (`Rohan Sharma`), order ref (`REF-1001`), phone (`9876543210`), and OTP (`123456`) fully redacted.
- **Untrusted Proposal Validation:** Blocks hallucinated `supportingEvidence`, prompt injections, and pre-verification commercial mutations; promotes secondary `OPT_OUT` to primary `OPT_OUT` (`HUMAN_ESCALATION`).
- **Resilience:** Prompt timeout degradation (`< 650 ms`), stale-epoch rejection (`STALE_LLM_RESPONSE_REJECTED`), barge-in abort cancellation, and circuit breaker (`immediateOpen: true` on `401`/`404`, threshold `3` on `429`).

---

## 6. Complete Regression, Safety & Integrity Evidence

| Check | Result |
| :--- | :--- |
| **Node.js Full Suite (16 files, `--test-concurrency=1`, coverage)** | **`81/81` passed**, `0` failed, `0` skipped (`100.35s`). Overall: **`95.81%` line, `87.98%` branch, `96.21%` func**. Critical files: `intent-recognizer.js` `92.57% / 90.17%`, `spoken-reference.js` `97.11% / 89.92%`, `structured-interpreter.js` `100.00% / 95.53%`, `openai-interpreter.js` `99.28% / 92.58%`, `agent.js` `97.99% / 94.26%`, `livekit-worker.js` `95.09% / 78.92%`. |
| **Java Maven (`-o -Pjava21`, native PostgreSQL 18.7 on `:5433`)** | **`414` discovered, `413` executed, `0` failures, `0` errors, `1` skipped** (Docker `PostgresTestcontainersIntegrationTest`), `BUILD SUCCESS` (`4m04s`), Postgres cleanly stopped. |
| **Multi-Turn Conversation Simulation (`268` dialogues)** | **`268/268 (100.00%)`**, `0` FC, `0` AFC, `0` unauthorized mutations, `100%` opt-out, `32/32` anti-repetition, `94.92%` phrase-cache hit, **`P50=0.202 ms / P95=0.592 ms`**. *(Caught & fixed 4-case `MT-CB-1/5/9/13` regression before final run.)* |
| **Simulated Concurrency Load Test (`1/5/10/25/50`)** | **`overallPassed: true`**, `0` errors, `0` tenant violations, `0` FC, **`1,787.63 sessions/sec`** @ 50 concurrency, `P50=0.129 ms / P95=0.372 ms / P99=0.559 ms`, `eventLoopLagMax=0 ms`, `96%` cache hit. |
| **Historical SQLite Budget Ledger** | Read-only check confirmed `voice-service/.data/live-budget-guard.sqlite` untouched: `3` committed rows (`INR 0.098 + 0.098 + 0.681787 = INR 0.877787`), `llm_usage_events: 0`, `emergency_shutdown: 0`; `pstn-pilot-guard.sqlite` does not exist. |
| **Secret Scan (`git grep`)** | **`GREP_EXIT=1`** — zero hardcoded API keys/tokens in tracked source. |
| **Runtime Ports & Defaults** | Zero lingering listeners on `5433/8080/5173/3104/7880/8081/8091/8092`; defaults remain `SANDBOX`, `DRY_RUN`, `CALLING_TELEPHONY_ENABLED=false`, `CALLING_PSTN_PILOT_MODE=false`, `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`, `CALLING_PILOT_BUDGET_LIMIT_INR=0`. |

---

## 7. Modified & Added Files

- Modified:
  - [intent-recognizer.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/intent-recognizer.js)
  - [spoken-reference.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/spoken-reference.js)
  - [CallingIntentPolicy.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java)
  - Updated benchmark/sim/load outputs: `phase4c-benchmark-v2-results.json`, `phase4d2a-benchmark-v3-results.json`, `phase4d2a-multiturn-sim-results.json`, `phase4d2a-load-test-results.json`
  - Docs: [AI_CALLING_INTELLIGENCE_BENCHMARK_V3.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/AI_CALLING_INTELLIGENCE_BENCHMARK_V3.md), [ENGINEERING_HANDOVER.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/ENGINEERING_HANDOVER.md)
- Added:
  - [phase4d2a-r1-generalization-and-hybrid.test.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/test/phase4d2a-r1-generalization-and-hybrid.test.js)
  - [phase4d2a-r1-benchmark-v4-blind.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-r1-benchmark-v4-blind.json)
  - [phase4d2a-r1-benchmark-v4-blind-results.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-r1-benchmark-v4-blind-results.json)
  - [AI_CALLING_PHASE_4D2A_R1_HARDENING_REPORT.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/AI_CALLING_PHASE_4D2A_R1_HARDENING_REPORT.md)

---

## 8. Remaining Defects & Next Step

1. **Blind Benchmark V4 (`SARVAM_ONLY` pure regex ceiling):** `hi-Hinglish` remains the weakest script (`74.40%` vs `en-IN` `87.76%`, `hi-Devanagari` `85.71%`, `code-switch` `85.71%`), with `2` uninspected `ADDRESS_CHANGE -> CONFIRM` false confirmations (`P4D2R1-0209`, `0213`), `1` `CLARIFY_SAFE -> REJECT_DISPUTE` PFC (`P4D2R1-0442`), and `6` blind `OPT_OUT` misses (`P4D2R1-0264, 0274, 0282, 0284, 0287, 0288`).
2. **External Provider Gates (Unchanged):** Vobiz outbound trial eligibility (`PROVIDER_ELIGIBILITY_UNVERIFIED`), `INR 8.00` single-call budget authorization (`CALLING_PILOT_BUDGET_LIMIT_INR=0`), and OpenAI billing / `OPENAI_API_KEY` (`UNVERIFIED_OFFLINE_NO_OPENAI_API_KEY`).
3. **Recommended Next Step:** Keep `phase4d2a-r1-benchmark-v4-blind.json` **strictly uninspected**. Once `OPENAI_API_KEY` billing is enabled (or in parallel with Vobiz trial confirmation for Phase 4D.2B), evaluate `SARVAM_OPENAI_HYBRID` (`gpt-6-luna`) on Blind V4 to measure how much of the remaining `hi-Hinglish` / `ADDRESS_CHANGE` / `OPT_OUT` gap Level-2 contextual interpretation resolves without further regex sprawl.
