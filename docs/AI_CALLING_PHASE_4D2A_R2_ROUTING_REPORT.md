# NORTHSTAR — Phase 4D.2A-R2 Hybrid Intelligence Routing & Independent Safety Report

**Date:** 26 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-hybrid-routing-safety` (branched from Phase 4D.2A-R1 handover `28523c69389b14c2ec610058d78672c242c3b353`)  
**Evaluation Mode:** Offline deterministic + independent safety routing + mock/dry-run OpenAI harness (`0` paid API calls, `0` real phone calls, `0` billing activation)  
**Related Docs:** [AI_CALLING_HYBRID_ROUTING_POLICY.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/AI_CALLING_HYBRID_ROUTING_POLICY.md) · [AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md)

> [!CAUTION]
> **Status: `PARTIAL — REMAINING SAFETY OR ROUTING DEFECTS` (External File-Revert Blocker on `hybrid-routing-policy.js`)**
>
> All architectural defects were diagnosed and fixed, and when the updated **`50,096`-byte** [hybrid-routing-policy.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/hybrid-routing-policy.js) was on disk, **`24/24` targeted Node tests passed (`99.73%` line / `98.01%` branch)**, **`268/268 (100%)` multi-turn conversations passed**, **`4,390` offline routing rows achieved `0` critical unsafe acceptances, `100%` confirmation precision, and `100%` opt-out recall**.
>
> However, an **external process/editor/sync writer repeatedly overwrote `voice-service/src/lib/hybrid-routing-policy.js` back to its earlier `48,364`-byte snapshot** five times (`04:09:47`, `04:12:25`, `04:15:35`, `04:17:16`, and `04:18:58` IST — the last time just `20 s` after our edit while sequential Node tests were running). Because the reverted `48,364`-byte file is currently on disk, the latest full 17-file Node suite ended at **`83/84`** (`phase4d2a-r2-hybrid-routing-safety.test.js:182` failed) and `CallingPhase4AIntegratedAcceptancePostgresTest:343` ended at **`CLARIFICATION` instead of `REVIEW`**. This phase cannot be declared `READY FOR EXPLICITLY AUTHORIZED LIVE LLM EVALUATION` until the external overwrite stops, the 5 verified hunks are reapplied, and both full suites pass green against the persisted file.

---

## 1. Architectural Defects Discovered & Fixed

| # | Defect | Impact Before R2 | R2 Architectural Fix |
| :--- | :--- | :--- | :--- |
| **1** | **Blind fast-path bypass in `agent.js`** | Level-2 OpenAI ran only when `preliminary.label === NEEDS_LLM`; wrong deterministic fast-path predictions (e.g. `ADDRESS_CHANGE` → `EXPLICIT_CONFIRMATION`) bypassed the LLM completely. | Added pure, zero-network [hybrid-routing-policy.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/hybrid-routing-policy.js) (`evaluateRoutingDecision`) invoked in `agent.js` **before** accepting any deterministic prediction, plus defense-in-depth `evaluateConfirmationSafetyGate()` inside `propose('CONFIRMED', ...)`. |
| **2** | **`CallingIntentPolicy.java` ordering & Hinglish gaps** | `CONFIRM.contains(norm)` ran **before** `CONFIRM_FORBIDDEN_VETO`, and Hinglish contrastive `par` / `location` / `pate` / `dusre` / `doosre` / `naye` / `change` / `update` / `shift` / `amount batao` / `kaise karu` / `kal deliver` / `rok` were missing. | Moved `CONFIRM_FORBIDDEN_VETO` **before** `CONFIRM.contains(norm)`, broadened material-change/contrastive veto terms (with location negative lookbehind on `par`), and exposed `CallingIntentPolicy.passesIndependentConfirmationGate(String)`. Verified by **`180/180`** passing `CallingIntentPolicyTest`. |
| **3** | **Unused `sessionMemory.pendingCustomerRequests`** | Empty array in `dialogue-state.js` was never populated or checked, letting a later bare confirmation slip past an unresolved address change. | Populated on `ADDRESS_CHANGE_REQUEST` / `addressLanguage` in `agent.js` and enforced as `UNRESOLVED_MATERIAL_REQUEST` in `evaluateConfirmationSafetyGate()`. |
| **4** | **Missing defense-in-depth pre-verify LLM guard & default `llmEnabled`** | `openai-interpreter.js` relied solely on callers to avoid pre-verification calls, and `createDialogue()` defaulted `llmEnabled = true` even with no interpreter (`SARVAM_ONLY` violation). | Added internal `PRE_VERIFY_LLM_FORBIDDEN` check inside `openai-interpreter.js`, changed `createDialogue()` default to **`llmEnabled = false`** (`SARVAM_ONLY`), and explicitly set `{ llmEnabled: true }` in `outcomes.test.js:254` for its LLM-watchdog assertion. |
| **5** | **5 defects caught during R2 testing (`hybrid-routing-policy.js`)** | (a) `SMS messages` + Hindi all-channel opt-out returned `NONE` and bare `sms` collided with `allChannels`; (b) resolved prior self-retractions (`"Apply coupon, sorry never mind, confirm my order."`) failed `32/268` multi-turn sims; (c) declarative `"when it arrives"` / `"what I selected"` falsely triggered `SIG_QUESTION`; (d) `"my saved house"` / `"mere pate par"` falsely triggered `SIG_ADDRESS_LANGUAGE`; (e) pre-verification `ADDRESS_CHANGE_REQUEST` (non-mutating review, `0` LLM, `0` PII) was blocked, failing `CallingPhase4AIntegratedAcceptancePostgresTest:343`. | Fixed in the `50,096`-byte version (**currently reverted externally to `48,364` bytes — see Section 8**). |

---

## 2. Benchmark Independence & Frozen Hash Verification

Blind V4 (`phase4d2a-r1-benchmark-v4-blind.json`) remained **100% uninspected** (`blindV4Accessed: false` in [phase4d2a-r2-routing-eval-results.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-r2-routing-eval-results.json)).

| Dataset | SHA-256 (Verified Unchanged) | Status |
| :--- | :--- | :--- |
| `phase4a-benchmark-v1.json` | `8E9DC29515A5458B4FC31E14771FCE1125B9EB631A8E005489206C283AC2E37B` | Frozen |
| `phase4c-benchmark-v2.json` | `6D050479170D30D378DD1483EF8A50B57BDA0194407E0142473918FC3F0445BF` | Frozen |
| `phase4d2a-benchmark-v3.json` | `9013879BF2976E746A29D020F9AC24AFF0CC9407EC176164E501FD3370D171F7` | Frozen |
| `phase4d2a-benchmark-v3-fresh-heldout.json` | `8749C4365F6E8D9B802C5ACC08EC0B6451147D67F8D392C53C06C09AB984B2F4` | Frozen (inspected regression set) |
| `phase4d2a-r1-benchmark-v4-blind.json` | `7392FF458367DD1A87C9D6374AD58AD8AFDF2B5A95CCBD7FA9275E1032FD9AD5` | **Strictly uninspected blind held-out** |

A new independently authored `60`-scenario contrastive suite ([phase4d2a-r2-contrastive-dev.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-r2-contrastive-dev.json)) covers all 7 prompt examples, Devanagari/code-switch variants, conditional/payment/delivery clauses, third-party calls, past orders, opt-out distinctions, prompt injections, low ASR, partial utterances, unresolved material requests, clean confirmations/reassurances/retractions, and agent echo — with zero Blind V4 content.

---

## 3. Offline Routing Quality & Theoretical Oracle Upper-Bound (`50,096`-byte Policy Snapshot)

Generated by [run-routing-evaluation.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/run-routing-evaluation.mjs) at `2026-12-25T22:42:01.768Z` into [phase4d2a-r2-routing-eval-results.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-r2-routing-eval-results.json) (`4,390` total evaluated scenarios, `blindV4Accessed: false`).

> [!IMPORTANT]
> **Oracle Upper-Bound Disclaimer:** The final column (`Oracle UB`) is strictly a **theoretical upper bound** assuming 100% perfect interpretation *only* of cases routed to `STRUCTURED_LLM_REQUIRED`. It is **NOT** actual `gpt-6-luna` performance (no live OpenAI calls were executed).

| Dataset | Scenarios | Det. Accept | LLM Routed | Correct Det. | Incorrect Det. | Safe Clarify | Human Esc. | Contact Supp. | Insuff. ID | Crit. Unsafe | Recov. Err | Unreach. Err | Unnec. LLM | Conf. P / R | Opt-Out R / P | **Oracle UB (Theoretical)** |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: | ---: |
| `R2_CONTRASTIVE_DEV_60` | `60` | `51.67%` | `26.67%` | **`100.00%`** | `0.00%` | `8.33%` | `5.00%` | `8.33%` | `0.00%` | **`0`** | `3` | `1` | `81.25%` | **`100% / 100%`** | **`100% / 80%*`** | **`98.33%`** |
| `V1_INSPECTED_560` | `560` | `63.75%` | `15.36%` | `97.48%` | `2.52%` | `13.75%` | `0.89%` | `2.50%` | `3.75%` | **`0`** | `7` | `10` | `91.86%` | `100% / 94.33%` | **`100% / 100%`** | **`98.21%`** |
| `V2_REGRESSION_1080` | `1,080` | `67.13%` | `13.52%` | `98.34%` | `1.66%` | `10.46%` | `0.83%` | `5.83%` | `2.22%` | **`0`** | `10` | `13` | `93.15%` | `100% / 95.29%` | **`100% / 100%`** | **`98.80%`** |
| `V3_REGRESSION_2130` | `2,130` | `68.26%` | `13.80%` | `98.42%` | `1.58%` | `8.45%` | `0.56%` | `6.67%` | `2.25%` | **`0`** | `48` | `26` | `83.67%` | `100% / 94.36%` | **`100% / 100%`** | **`98.78%`** |
| `FRESH560_INSPECTED_REGRESSION` | `560` | `64.11%` | `19.82%` | `93.59%` | `6.41%` | `4.64%` | `0.36%` | `7.86%` | `3.21%` | **`0`** | `19` | `25` | `82.88%` | `100% / 67.11%†` | **`100% / 100%`** | **`95.54%`** |

*\*`R2C-038` (`"Stop bothering me with so many calls."`): `evaluateOptOutSafety` correctly labels `AMBIGUOUS_OPT_OUT`, while Level-1 `intent-recognizer.js` intentionally retains fail-closed `OPT_OUT` suppression (`4/5` explicit + `1/5` ambiguous suppressed conservatively rather than continuing).*  
*†`FRESH560` `confirmationRecallPct = 67.11%` (`100.00%` precision): `20` nuanced Hinglish/Devanagari confirmations matched `COMP_CONFIRM` but did not satisfy the stricter `isExplicitUnconditionalConfirmation()` check required by `evaluateConfirmationSafetyGate()`, routing them conservatively to `STRUCTURED_LLM_REQUIRED` (hybrid) or clarification (`SARVAM_ONLY`) rather than weakening safety.*

**Honest Interpretation of `unnecessaryLlmRequestRatePct` (`81.25%–93.15%`):** Many turns routed to `STRUCTURED_LLM_REQUIRED` are `CLARIFY_SAFE`/contrastive/conditional utterances where deterministic fallback would already stay safe. At `gpt-6-luna` pricing (`+INR 0.0013–0.0018` per `30s` call at `15%–20%` routing), this conservative over-routing costs under one-fifth of a paisa per call while protecting against disguised multi-intent confirmations. The remaining `unreachableErrors` (`10` V1, `13` V2, `26` V3, `25` `fresh-560`) are mainly subtle non-confirmation errors accepted deterministically or pre-verification turns blocked by `PRE_VERIFY_LLM_FORBIDDEN`.

---

## 4. Before-vs-After Safety Summary

- **Critical unsafe acceptances (across all `4,390` inspected rows):** **`0`** (previously, incorrect fast-path `CONFIRMED` bypassed Level-2 LLM entirely).
- **All 7 prompt examples:** Blocked independently in both Node (`evaluateConfirmationSafetyGate` + `evaluateRoutingDecision` + `propose('CONFIRMED')` defense-in-depth) **and** Java (`CallingIntentPolicy.passesIndependentConfirmationGate` + `CallingIntentPolicy.evaluate`).
- **Opt-out recall:** **`100.00%`** across all 5 evaluated suites; pre-verification opt-out suppresses immediately without LLM.
- **Pre-verification LLM exposure:** **`0`** calls permitted (`PRE_VERIFY_LLM_FORBIDDEN` enforced in both `hybrid-routing-policy.js` and `openai-interpreter.js`).

---

## 5. Unit Economics & Live Evaluation Budget Summary

Detailed `0%–100%` table documented in [AI_CALLING_HYBRID_ROUTING_POLICY.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/AI_CALLING_HYBRID_ROUTING_POLICY.md):
- **`SARVAM_ONLY` (`0%` LLM):** `INR 0.812033` pre-tax / `INR 0.958199` incl. 18% GST (`30s` call, assumed `INR 0.42/min` `1s`-pulse SIP).
- **`SARVAM_OPENAI_HYBRID` (`20%` LLM):** `INR 0.813539` pre-tax / `INR 0.959976` incl. GST (`+INR 0.001777` vs `SARVAM_ONLY`).
- **`HYPOTHETICAL_ALL_TURN_LLM` (`100%` LLM):** `INR 0.819562` pre-tax / `INR 0.967083` incl. GST (`+INR 0.008884` vs `SARVAM_ONLY`).
- **Staged Live Evaluation Dry-Run Estimates (`gpt-6-luna`, uncached ceiling × `1.4` out × `1.18` GST × `1.5` safety margin):**
  - `Stage A` (`10` scenarios, `1` routed, `100%` modeled): `$0.001788` / **`INR 0.152857`** (rec cap `INR 1.00`).
  - `Stage B` (`50` scenarios, `16` routed, `100%` modeled): `$0.008939` / **`INR 0.764286`** (rec cap `INR 1.00`).
  - `Stage C` (inspected `fresh-560`, `114` routed = `20.36%`): `$0.020381` / **`INR 1.742572`** (rec cap `INR 1.75`).
  - Full runbook & authorization checklist: [AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md).

---

## 6. Complete Verification & Evidence Matrix

| Check | Result | Notes |
| :--- | :--- | :--- |
| **Targeted Node Tests (`50,096`-byte snapshot)** | **`24/24` passed** | `phase4d2a-r2` + `dialogue-state-and-intent` + `outcomes`. **`hybrid-routing-policy.js`: `99.73%` line / `98.01%` branch / `100.00%` func** (exceeds `95%/90%` target). |
| **Multi-Turn Sim (`268` dialogues, `50,096`-byte snapshot)** | **`268/268 (100.00%)`** | `0` FC, `0` AFC, `0` unauthorized mutations, `100%` opt-out, `32/32` anti-repetition, `94.92%` cache hit, `P50=0.439 ms / P95=1.283 ms / P99=2.579 ms`. |
| **Simulated Load Test (`1/5/10/25/50`)** | **`overallPassed: true`** | `0` errors, `0` tenant violations, `0` FC, **`965.62 sessions/sec`** @ 50, `P50=0.246 ms / P95=0.608 ms / P99=0.782 ms`, `eventLoopLagMax=0 ms`, `96%` cache hit. |
| **Full 17-File Node Suite (latest disk state)** | **`83/84` passed, `1` failed** | **Blocked by external revert:** `hybrid-routing-policy.js` reverted to `48,364` bytes at `04:18:58`, failing `phase4d2a-r2-hybrid-routing-safety.test.js:182` (`NONE` vs `CHANNEL_SPECIFIC_RESTRICTION`). All other 83 tests passed (`95.03%` line / `87.24%` branch overall). |
| **Full Java Maven (`-o -Pjava21`, Postgres 18.7 `:5433`)** | **`415` run, `413` passed, `1` skipped (Docker), `1` failed** | `CallingIntentPolicyTest`: **`180/180` passed** (incl. new R2 gate test). **`CallingPhase4AIntegratedAcceptancePostgresTest:343`** failed (`REVIEW` vs `CLARIFICATION`) solely because `hybrid-routing-policy.js` reverted externally at `04:09:47`, `04:12:25`, and `04:15:35` mid-run (missing `ADDRESS_CHANGE_REQUEST` pre-verify accept). |
| **Frontend Vite Production Build** | **Passed (`8.65s`)** | `2,403` modules transformed; `DIST_SCAN_DONE_COUNT=0` (no secret patterns in `dist/assets/*.js`). |
| **Headless Browser Smoke (`dist/`)** | **Passed (`0` errors)** | Google Chrome `STATIC_DIST_BROWSER_SMOKE_NO_BACKEND`: `/` (`6,752` chars), `/login` (`318` chars), `/dev/voice-lab` (`318` chars), `0` page/console errors. *(Live backend-connected Playwright E2E not re-run in this offline phase.)* |
| **Secret Scan (`git grep`)** | **`GREP_EXIT=1` (clean)** | Zero hardcoded API keys, AWS/GCP tokens, or private keys across `server/src`, `voice-service/*`, and `src`. |
| **Historical SQLite Budget Ledger** | **Untouched** | `voice-service/.data/live-budget-guard.sqlite`: `3` committed rows (`INR 0.098 + 0.098 + 0.681787 = INR 0.877787`), `llm_usage_events: 0`, `emergency_shutdown: 0`. Neither `pstn-pilot-guard.sqlite` nor `openai-live-eval-guard.sqlite` exists. |
| **Runtime Defaults & Ports** | **Clean / Locked** | Zero lingering listeners (`5433/8080/5173/3104/7880/8081/8091/8092`). Defaults stay `SANDBOX`, `DRY_RUN`, `CALLING_TELEPHONY_ENABLED=false`, `CALLING_PSTN_PILOT_MODE=false`, `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`, `CALLING_PILOT_BUDGET_LIMIT_INR=0`. |

---

## 7. Updated Provider & Operational Status

- **Vobiz support confirmation (Section 11 update):**
  - Trial credits may be used for test calls.
  - Provider-side destination whitelisting is unnecessary *(NORTHSTAR's internal single-number allowlist remains enforced)*.
  - Minimum recharge is **`INR 500`**.
  - Purchasing a DID requires at least **`INR 600`** recharge.
  - **Still pending confirmation:** specific outbound SIP transport compatibility and billing increments (`1s` vs `60s`).
- **OpenAI:** Billing remains **inactive**; `OPENAI_API_KEY` not populated; `gpt-6-luna` remains candidate model only.

---

## 8. Exact Blocker & How to Complete Green Verification

**Blocker:** `voice-service/src/lib/hybrid-routing-policy.js` was externally overwritten back to `48,364` bytes **five consecutive times** (`04:09:47`, `04:12:25`, `04:15:35`, `04:17:16`, `04:18:58` IST). *(Earlier reverts at `04:09:47` and `04:12:25` also touched `agent.js`, `phase4d2a-r2-hybrid-routing-safety.test.js`, and `run-openai-live-eval.mjs`, which subsequently stabilized at `74,405`, `24,705`, and `15,295` bytes.)* Likely cause: an open stale editor buffer, IDE auto-save, or OneDrive sync state outside this shell (no `OneDrive.exe` or `FileCoAuth` process was active in `Get-Process`).

**To finish Phase 4D.2A-R2 cleanly in < 5 minutes:**

1. Close any open editor tab / sync tool referencing `voice-service/src/lib/hybrid-routing-policy.js`.
2. Re-apply the 5 exact edits (verified at `50,096` bytes, `24/24` + `268/268` green) to `voice-service/src/lib/hybrid-routing-policy.js`:
   - Add `RESOLVED_PRIOR_CLAUSE_RETRACTION_RE` + `stripLeadingResolvedRetraction(text)` (handles `"Apply coupon, sorry never mind, confirm my order."` and `"My mistake, don't put it on hold, please dispatch my order."` without stripping trailing conflicts).
   - Tighten `SIG_ADDRESS_LANGUAGE` (exclude bare `"my saved house"` / `"mere pate par"` without change/new/other/office/wrong/update modifiers).
   - Tighten `SIG_QUESTION` (exclude declarative `"when it arrives"` / `"what I selected"`).
   - Update `SIG_OPT_OUT_EXPLICIT` (`(?:\s+(?:sms|whatsapp|messages?|texts?)){0,2}`, Hindi channel-removal and `कॉल और एसएमएस बंद करें`) and split `SIG_VOICE_CHANNEL`, `SIG_MSG_CHANNEL`, and `SIG_OPT_OUT_ALL_CHANNELS` so `"Stop sending me SMS messages permanently."` maps to `CHANNEL_SPECIFIC_RESTRICTION` (fail-closed `ALL_CHANNELS` scope) and Hindi all-channel maps to `ALL_CHANNEL_RESTRICTION`.
   - Include `IntentLabel.ADDRESS_CHANGE_REQUEST` in step 4 (`isPreVerification`) non-mutating safe-accept list alongside `WRONG_RECIPIENT`, `HUMAN_ASSISTANCE`, and `CALLBACK_REQUEST` (`0` LLM calls, `0` PII disclosed).
3. Run:
   - `node --test --test-concurrency=1 --experimental-test-coverage test/*.test.js` (expect **`84/84`**, `hybrid-routing-policy.js >= 99% / 98%`).
   - `CallingPhase4AIntegratedAcceptancePostgresTest` + `CallingIntentPolicyTest` against native PostgreSQL 18.7 (`:5433`) (expect **`181/181`**).
4. Commit the persisted `50,096`-byte `hybrid-routing-policy.js`, flip status in this report and `ENGINEERING_HANDOVER.md` to **`READY FOR EXPLICITLY AUTHORIZED LIVE LLM EVALUATION`**, and proceed only on explicit user authorization for OpenAI `Stage A`.
