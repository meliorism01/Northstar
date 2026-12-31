# NORTHSTAR — Phase 4D.2A-R2 Hybrid Intelligence Routing & Independent Safety Report

**Date:** 26 December 2026 (Asia/Kolkata)  
**Isolated Recovery Worktree:** `C:\Projects\Northstar-v2-R2` (branch `feat/calling-r2-recovery`, branched from handover `4ae9b5c5e523d1e369c5f6e3c0e990453e5abc46`)  
**Original Checkout (Preserved Untouched):** `C:\Users\kanav\OneDrive\Desktop\Northstar-v2` (branch `feat/calling-hybrid-routing-safety`, HEAD `4ae9b5c5e523d1e369c5f6e3c0e990453e5abc46`, local uncommitted `agent.js` diff, `docs/LOCAL_DEVELOPMENT_BASELINE_REPORT.md`, `docs/audit/`, and historical SQLite ledger preserved untouched)  
**Evaluation Mode:** Offline deterministic + independent safety routing + mock/dry-run OpenAI harness (`0` paid API calls, `0` real phone calls, `0` billing activation)  
**Related Docs:** [AI_CALLING_HYBRID_ROUTING_POLICY.md](file:///C:/Projects/Northstar-v2-R2/docs/AI_CALLING_HYBRID_ROUTING_POLICY.md) · [AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md](file:///C:/Projects/Northstar-v2-R2/docs/AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md)

> [!IMPORTANT]
> **Status: `R2 RECOVERY COMPLETE — READY FOR EXPLICITLY AUTHORIZED LIVE LLM EVALUATION`**
>
> Recovered inside isolated Git worktree `C:\Projects\Northstar-v2-R2` (outside OneDrive and open editor buffers) with **zero external overwrites** across all verification suites:
> - **`hybrid-routing-policy.js` SHA-256 stable throughout:** CRLF raw `C00B455941197A2A1BA69D2D6962B15ED5E6692CEC48A8182E4594850A24531C` (`50,831` bytes) / LF-normalized `3F0221653C646C99D9E41E350D4C114CC9672268E188EA91C94C7AF6B6C6F7A3` (`50,096` bytes).
> - **Node.js Full Suite (17 files):** **`85/85` passed**, `0` failed, `0` skipped (`hybrid-routing-policy.js`: **`100.00%` line / `99.04%` branch / `100.00%` func**; `agent.js`: `96.43%` / `93.47%`; `all files`: `95.86%` line / `88.18%` branch / `96.10%` func).
> - **Java Maven `package` (isolated temporary PostgreSQL 18.7):** **`415` run, `414` passed, `0` failures, `0` errors, `1` skipped** (Docker `PostgresTestcontainersIntegrationTest`), `BUILD SUCCESS`, `ordexa-server-0.2.0-SNAPSHOT.jar` built cleanly.
> - **Safety across `4,390` inspected routing rows:** **`0` critical unsafe acceptances**, **`100%` confirmation precision**, **`100%` opt-out recall**, **`blindV4Accessed: false`**.
> - **Important:** This phase authorizes **NO** live OpenAI calls, **NO** paid Sarvam inference, and **NO** production readiness claim. Simulated/oracle metrics are strictly separated from real `gpt-6-luna` performance.

---

## 1. Architectural Defects Discovered & Fixed

| # | Defect | Impact Before R2 | R2 Architectural Fix |
| :--- | :--- | :--- | :--- |
| **1** | **Blind fast-path bypass in `agent.js`** | Level-2 OpenAI ran only when `preliminary.label === NEEDS_LLM`; wrong deterministic fast-path predictions (e.g. `ADDRESS_CHANGE` → `EXPLICIT_CONFIRMATION`) bypassed the LLM completely. | Added pure, zero-network [hybrid-routing-policy.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/hybrid-routing-policy.js) (`evaluateRoutingDecision`) invoked in `agent.js` **before** accepting any deterministic prediction, plus defense-in-depth `evaluateConfirmationSafetyGate()` inside `propose('CONFIRMED', ...)`. |
| **2** | **`CallingIntentPolicy.java` ordering & Hinglish gaps** | `CONFIRM.contains(norm)` ran **before** `CONFIRM_FORBIDDEN_VETO`, and Hinglish contrastive `par` / `location` / `pate` / `dusre` / `doosre` / `naye` / `change` / `update` / `shift` / `amount batao` / `kaise karu` / `kal deliver` / `rok` were missing. | Moved `CONFIRM_FORBIDDEN_VETO` **before** `CONFIRM.contains(norm)`, broadened material-change/contrastive veto terms (with location negative lookbehind on `par`), and exposed `CallingIntentPolicy.passesIndependentConfirmationGate(String)`. Verified by **`180/180`** passing `CallingIntentPolicyTest`. |
| **3** | **Unused `sessionMemory.pendingCustomerRequests`** | Empty array in `dialogue-state.js` was never populated or checked, letting a later bare confirmation slip past an unresolved address change. | Populated on `ADDRESS_CHANGE_REQUEST` / `addressLanguage` in `agent.js` and enforced as `UNRESOLVED_MATERIAL_REQUEST` in `evaluateConfirmationSafetyGate()`. |
| **4** | **Missing defense-in-depth pre-verify LLM guard & default `llmEnabled`** | `openai-interpreter.js` relied solely on callers to avoid pre-verification calls, and `createDialogue()` defaulted `llmEnabled = true` even with no interpreter (`SARVAM_ONLY` violation). | Added internal `PRE_VERIFY_LLM_FORBIDDEN` check inside `openai-interpreter.js`, changed `createDialogue()` default to **`llmEnabled = false`** (`SARVAM_ONLY`), and explicitly set `{ llmEnabled: true }` in `outcomes.test.js:254` for its LLM-watchdog assertion. |
| **5** | **5 defects caught during R2 testing (`hybrid-routing-policy.js`)** | (a) `SMS messages` + Hindi all-channel opt-out returned `NONE` and bare `sms` collided with `allChannels`; (b) resolved prior self-retractions (`"Apply coupon, sorry never mind, confirm my order."`) failed `32/268` multi-turn sims; (c) declarative `"when it arrives"` / `"what I selected"` falsely triggered `SIG_QUESTION`; (d) `"my saved house"` / `"mere pate par"` falsely triggered `SIG_ADDRESS_LANGUAGE`; (e) pre-verification `ADDRESS_CHANGE_REQUEST` (non-mutating review, `0` LLM, `0` PII) was blocked, failing `CallingPhase4AIntegratedAcceptancePostgresTest:343`. | **Recovered and verified in `C:\Projects\Northstar-v2-R2`** (`26 insertions(+), 11 deletions(-)`, LF SHA-256 `3F0221653C646C99D9E41E350D4C114CC9672268E188EA91C94C7AF6B6C6F7A3`, CRLF raw `C00B455941197A2A1BA69D2D6962B15ED5E6692CEC48A8182E4594850A24531C`). Dedicated regression test `Phase 4D.2A-R2 recovery regressions: all five hybrid-routing-policy fixes` added in `phase4d2a-r2-hybrid-routing-safety.test.js`. |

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
  - `Stage C` (inspected `fresh-560`, `111` routed = `19.82%`): `$0.019845` / **`INR 1.696715`** (rec cap `INR 1.70`).
  - Full runbook & authorization checklist: [AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md](file:///C:/Projects/Northstar-v2-R2/docs/AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md).

---

## 6. Complete Verification & Evidence Matrix (Isolated Worktree `C:\Projects\Northstar-v2-R2`)

| Check | Result | Notes |
| :--- | :--- | :--- |
| **Full 17-File Node Suite (`--test-concurrency=1`, coverage)** | **`85/85` passed, `0` failed, `0` skipped** | **`hybrid-routing-policy.js`: `100.00%` line / `99.04%` branch / `100.00%` func**; `agent.js`: `96.43%` / `93.47%`; `openai-interpreter.js`: `99.29%` / `92.38%`; `structured-interpreter.js`: `100.00%` / `95.53%`; `intent-recognizer.js`: `93.19%` / `90.74%`; `spoken-reference.js`: `97.11%` / `90.08%`; `sip-lifecycle.js`: `99.38%` / `91.74%`; `telephony-config.js`: `97.55%` / `92.93%`; `telephony-audio.js`: `100.00%` / `94.03%`; `tts-normalizer.js`: `100.00%` / `90.58%`; `all files`: `95.86%` line / `88.18%` branch / `96.10%` func. **`POLICY_STABLE_ALL=True`.** |
| **Full Java Maven `package` (isolated temp PG 18.7 `:5433`)** | **`415` run, `414` passed, `0` failed, `0` errors, `1` skipped** | `BUILD SUCCESS` (`ordexa-server-0.2.0-SNAPSHOT.jar` built). Docker `PostgresTestcontainersIntegrationTest` skipped (`1`). All `329` Calling tests passed incl. **`CallingPhase4AIntegratedAcceptancePostgresTest` (`1/1`)** and **`CallingIntentPolicyTest` (`180/180`)**. **`POLICY_STABLE_JAVA=True`.** |
| **Standalone WebRTC / Audio Subprocess (`phase3c2-r1`)** | **`3/3` passed (`16.4s`)** | `96` pkts, `21,137` bytes, `2.027s` Edge `<audio>` progression, `hungResumeSurvivedMs: 457`. *(Note: timed out once when competing with parallel Maven `package`; passed cleanly standalone.)* |
| **Benchmark V1 (`560`)** | **`96.79%`** (`macroF1 98.21%`) | `0` FC, `1` PFC, `fastPath 94.46%`, `hi-Devanagari 99.11%`, `hi-Hinglish 96.81%`, `en-IN 95.82%`. |
| **Benchmark V2 (`1,080`)** | **`97.13%`** (Ind. HO **`98.33%`**) | `0` FC, `0` AFC, `1` PFC (`HIST-P3A-19` evaluator stickiness). Slight `-0.37 pp` vs R1 `97.50%` from conservative R2 confirmation safety gate. |
| **Benchmark V3 (`2,130`, `--blind`)** | **`96.20%`** (Dev **`99.32%`**, HO **`91.97%`**) | `phase4CIndHeldOut: 99.00%`, `0` FC, `0` AFC, `1` PFC (`HIST-P3A-19`). Slight `-0.18 pp` vs R1 `96.38%` from conservative R2 confirmation safety gate. |
| **Routing Eval (`4,390` inspected rows)** | **`0` critical unsafe** | `100%` confirmation precision, `100%` opt-out recall, `blindV4Accessed: false`. |
| **Multi-Turn Sim (`268` dialogues)** | **`268/268 (100.00%)`** | `0` FC, `0` AFC, `0` unauthorized mutations, `100%` opt-out, `32/32` anti-repetition, `94.92%` cache hit, `P50=0.541 ms / P95=1.643 ms / P99=2.906 ms`. |
| **Simulated Load Test (`1/5/10/25/50`)** | **`overallPassed: true`** | `0` errors, `0` tenant violations, `0` FC, **`613.2 sessions/sec`** @ 50, `P50=0.35 ms / P95=1.045 ms / P99=1.374 ms`, `eventLoopLagMax=0 ms`, `96%` cache hit. |
| **Frontend Vite Production Build** | **Passed (`44.18s`)** | `2,403` modules transformed; `DIST_SECRET_COUNT=0`. |
| **Backend-Attached Playwright E2E (isolated PG + JAR + Vite)** | **`7/7` steps passed, `0` page errors, `0` `5xx`** | `landing`, `register`, `login`, `workspace_and_dashboard`, `create_cod_order_via_proxy` (`R2-MY44VKZH`), `calling_console` (`1,856` chars), `voice_lab` (`1,599` chars). Only HTTP `4xx` observed: two expected `404 GET /api/v1/dev/voice-lab/status` (Voice Lab backend endpoint disabled by default & `:3104` voice gateway not started). **`POLICY_STABLE_E2E=True`.** |
| **Secret Scan (`git grep`)** | **`GREP_EXIT=1` (clean)** | Zero hardcoded API keys, AWS/GCP tokens, or private keys across `server/src`, `voice-service/*`, and `src`. |
| **Historical SQLite Budget Ledger (original checkout)** | **Untouched** | `C:\Users\kanav\OneDrive\Desktop\Northstar-v2\voice-service\.data\live-budget-guard.sqlite`: `3` rows (`INR 0.877787`), `llm_usage_events: 0`, `emergency_shutdown: 0`. Neither `pstn-pilot-guard.sqlite` nor `openai-live-eval-guard.sqlite` exists. |
| **Frozen Benchmark Raw SHA-256 (after LF restore)** | **All 5 matched verbatim** | `V1=8E9DC295...`, `V2=6D050479...`, `V3=9013879B...`, `fresh-560=8749C436...`, `Blind V4=7392FF45...` (`git worktree add` initially materialized CRLF due to system `core.autocrlf=true`; LF bytes restored cleanly with zero content diff). |
| **Runtime Defaults & Ports** | **Clean / Locked** | Zero lingering listeners (`5433/8080/5173/3104/7880/8081/8091/8092`). Defaults stay `SANDBOX`, `DRY_RUN`, `CALLING_TELEPHONY_ENABLED=false`, `CALLING_PSTN_PILOT_MODE=false`, `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`, `CALLING_PILOT_BUDGET_LIMIT_INR=0`. |

**Remaining non-critical branch coverage gaps (honest disclosure):** `run-openai-live-eval.mjs` (`92.16%` line / `74.07%` branch), `usage-cost.js` (`97.89%` / `77.32%`), `livekit-worker.js` (`95.09%` / `77.75%`), `providers.js` (`96.90%` / `78.88%`), `sarvam-adapters.js` (`95.15%` / `85.35%`), and `voice-lab-gateway.js` (`75.31%` / `86.67%`).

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

## 8. Overwrite Root-Cause Investigation & Workspace Stability Evidence

**Investigation findings (original checkout `C:\Users\kanav\OneDrive\Desktop\Northstar-v2`):**
- `hybrid-routing-policy.js` was rewritten back to `48,364` bytes even **after** commit `4ae9b5c` (`LastWriteTime: 26-12-2026 04:22:23`), AND `agent.js` carried an uncommitted `30/30`-line diff reverting `llmEnabled = false` → `llmEnabled = true` plus re-indenting 29 continuation lines from 6 spaces to 4 spaces (characteristic of an open editor formatter/auto-save buffer).
- Zero repository scripts, tests, Git hooks, or Windows scheduled tasks reference writing `hybrid-routing-policy.js`.
- No `OneDrive.exe`, `FileCoAuth`, or `FileSync` process was running during inspection; active processes with workspace access were `Antigravity IDE` (17 processes, with `agent.js` and `phase4d2a-r2-hybrid-routing-safety.test.js` open as editor tabs), `codex` (PID `27416`), `java` (PID `43532`), and `node` (PIDs `8596`, `25408`).
- **Conclusion:** OneDrive is **not** conclusively established as the root cause; evidence points strongly toward an open stale editor/formatter auto-save buffer or external process touching the OneDrive checkout. Inside the isolated worktree `C:\Projects\Northstar-v2-R2`, **zero overwrites occurred**: `hybrid-routing-policy.js` remained byte-identical (`C00B455941197A2A1BA69D2D6962B15ED5E6692CEC48A8182E4594850A24531C` CRLF / `3F0221653C646C99D9E41E350D4C114CC9672268E188EA91C94C7AF6B6C6F7A3` LF) before and after every single verification suite (`POLICY_STABLE_NODE=True`, `POLICY_STABLE_JAVA=True`, `POLICY_STABLE_ALL=True`, `POLICY_STABLE_E2E=True`).

**Reproduction evidence (before applying the 5 fixes in `C:\Projects\Northstar-v2-R2`):**
- `phase4d2a-r2-hybrid-routing-safety.test.js:182` failed with `actual: 'NONE'`, `expected: 'CHANNEL_SPECIFIC_RESTRICTION'`.
- `CallingPhase4AIntegratedAcceptancePostgresTest:343` failed with `expected: "REVIEW"`, `but was: "CLARIFICATION"` (`evaluateRoutingDecision()` returned `INSUFFICIENT_IDENTITY_EVIDENCE` → `CLARIFY_IDENTITY` on `"Pin code galat dal gaya hai, address badalna hai."`).
- Both resolved cleanly without altering any test assertion or weakening Spring Boot authorization once the 5 corrections were applied.

**Exact next step:** With explicit operator approval and OpenAI billing active (`OPENAI_API_KEY` set only in `%LOCALAPPDATA%\Northstar\openai-hybrid.env`), execute **Stage A** (`10` scenarios, cap `INR 1.00`) per [AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md](file:///C:/Projects/Northstar-v2-R2/docs/AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md). Close stale editor tabs in the original `OneDrive` checkout before merging or switching back to it.
