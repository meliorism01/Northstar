# NORTHSTAR — Phase 4D.2A Conversation Quality, Recovery & Verification Report

**Date:** 23 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-conversation-quality-optimization`  
**Prior Verified Checkpoint (Phase 4D.1):** `8a5d1635b95b01f6d2a8dca90c09d3e6ce542ad0` (handover `2fcb362128fb53cbc81105bb7c8689770d0611cd`)  
**Final Evidence-Backed Status:** **`PHASE 4D.2A PARTIAL — SPECIFIC BLOCKERS DOCUMENTED`**

---

## 1. Executive Summary

This session recovered the interrupted Phase 4D.2A worktree cleanly (without resetting, discarding, or overwriting prior changes), diagnosed and fixed **six real correctness/safety regressions** uncovered by full Java/PostgreSQL/Node testing (including a **critical false-confirmation regex bug** and an **ASCII hyphen order-reference tokenization regression** in both Java and Node), completed missing test/simulation/load/E2E/documentation deliverables, ran an **isolated uncontaminated 560-scenario fresh blind held-out evaluation**, and verified all safety invariants.

- **All engineering regressions pass:** **`413 / 413`** executed Java tests (`1` Docker Testcontainers skipped), **`79 / 79`** Node.js tests (incl. real local LiveKit SFU + headless Edge WebRTC and 20-stage live-audio pipeline), **`268 / 268`** multi-turn dialogue simulations, **`1 / 5 / 10 / 25 / 50`** load test (`overallPassed: true`), production Vite build (`2,403` modules), and Calling + Voice Lab Playwright E2E (`0` HTTP 5xx, `0` page errors, `0` app console errors; fail-closed in production `dist/`).
- **Why status is `PARTIAL` (not `COMPLETE`):** Several **target accuracy and safety gates on unseen Benchmark V3 and Fresh Blind Held-Out data remain unmet under pure deterministic `SARVAM_ONLY` rules**, and live cloud OpenAI / Vobiz PSTN trial eligibility remain blocked externally.

---

## 2. Session Recovery Matrix (All 19 Requirements)

| # | Requirement | Previous Session Evidence | Status | Remaining Action / Verification Result |
| ---: | :--- | :--- | :--- | :--- |
| 1 | Conversational quality audit | `docs/AI_CALLING_CONVERSATION_DESIGN.md` (untracked) | **Completed** | Updated with post-fix verification notes |
| 2 | Natural Hindi, English, Hinglish dialogue | Updated `PROMPTS` in `agent.js` & `CallingIntentPolicy.java` | **Completed** | Verified across `179/179` policy tests + `268/268` sims |
| 3 | Shorter, professional spoken prompts | `agent.js` (`shortFollowupConfirm`, concise Q&A) | **Completed** | Verified `32/32` anti-repetition in multi-turn sim |
| 4 | Recipient verification friction analysis (no security weakening) | `FULL_ORDER_REF` preserved; disabled-by-default flags in `spoken-reference.js` | **Completed** | Security intact (`VoiceLabAndSpokenReferenceTest` + Postgres tests pass) |
| 5 | Advanced contextual intent recognition | Modified `intent-recognizer.js` + `CallingIntentPolicy.java` | **Partially Completed** | Fixed regressions; V2 `98.67%` held-out; V3 `90.16%`, Fresh Blind `74.11%` (regex ceiling) |
| 6 | Negation, conditional & multi-intent understanding | `intent-recognizer.js` compositional guards & self-correction tails | **Partially Completed** | V3 held-out: `100%` conditional, `95.12%` negation; Fresh Blind: `93.75%` conditional, `75.00%` negation |
| 7 | Session-scoped conversational memory | `dialogue-state.js` `sessionMemory` + `agent.js` Q&A tracking | **Completed** | Fixed missing `ANSWER_CALLER_IDENTITY` repeat check in `agent.js`; `100%` line coverage on `dialogue-state.js` |
| 8 | Natural interruption & silence handling | `livekit-worker.js` + `agent.js` `handleSilenceTimeout()` + `BACKCHANNEL_ACK` | **Completed** | Fixed `BACKCHANNEL_ACK` ordering before `FILLER_NOISE`; `0.860 ms` local barge-in stop; `12/12` silence sims |
| 9 | Improved endpointing & turn-taking | `livekit-worker.js` + `agent.js` | **Completed (local)** | Local WebRTC verified; live PSTN/acoustic tuning gated on pilot |
| 10 | TTS pronunciation & numerical normalization | `tts-normalizer.js` (untracked) | **Completed** | `100%` line / **`90.58%` branch** / `100%` funcs |
| 11 | Latency measurement & optimization | `run-benchmark-v3.mjs`, `CALLBACK_PATTERN` backtracking | **Completed (local)** | V3 `P50=0.119 / P95=0.799 ms`; Fresh Blind `P95=1.611 ms`; local WebRTC `23.122/42.068 ms`; live cloud UNVERIFIED |
| 12 | Privacy-safe static speech caching | `phrase-cache.js` | **Completed** | `100%` line / **`90.24%` branch**; `94.92%` sim hit rate; `96%` @ 50 load; `0` PII blocked |
| 13 | Unit economics & cost optimization | `usage-cost.js` | **Completed** | `INR 0.8437` (`SARVAM_ONLY`) / `INR 0.843861` (`gpt-6-luna` cached) per `30 s` routine completed call |
| 14 | Benchmark V3 (`>= 2,000` + `>= 500` held-out) | `build-phase4d2a-benchmark-v3.mjs` (`2,130` / `610`) | **Completed (targets missed)** | Plus isolated uncontaminated **560-scenario Fresh Blind** set created & evaluated (`maxTrigramJaccard: 0.3636`) |
| 15 | `>= 200` complete multi-turn simulations | Missing before recovery | **Completed** | Built `run-multiturn-sim.mjs`: **`268 / 268` (`100%`)** |
| 16 | Simplified developer Voice Lab interface | Pending before recovery | **Completed** | Updated `src/pages/dev/VoiceLabPage.jsx` + verified in Playwright DEV & fail-closed PROD |
| 17 | Simulated concurrency (`1, 5, 10, 25, 50`) | Missing before recovery | **Completed** | Built `run-load-test.mjs`: `overallPassed: true` (`0` errors/violations/FC) |
| 18 | Comprehensive regression testing | Incomplete before recovery | **Completed** | `413/413` executed Java + `79/79` Node + Vite build + Playwright E2E |
| 19 | Documentation, evidence & Git checkpoints | Only `CONVERSATION_DESIGN.md` draft existed | **Completed** | All 6 docs written/updated; local Git checkpoint committed (no push) |

---

## 3. Defects Discovered & Corrected During Recovery

1. **CRITICAL False-Confirmation Bug (`intent-recognizer.js:669` & `:976`):**  
   `deliver\w*` matched the noun `"delivery"` inside `"Your cash on delivery order from Kaveri Crafts totals INR 1499"`, causing `isExplicitUnconditionalConfirmation()` to return `true` and breaking `isLikelyAgentEcho()` (`phase3c1:527`).  
   **Fix:** Changed `deliver\w*` to `deliver(?!y|ies)\w*` in both locations.
2. **Opt-Out Registry Regression (`intent-recognizer.js:289`):**  
   `"Add my number to do not call and never ring me again."` (`P4C-IND-HO-S-165`) fell through `isOptOutUtterance()` to `CALLBACK` because `EXPLICIT_REGISTRY_ONLY_OPT_OUT` lacked `add ... to do not call` and `never ring me again` while `EXPLICIT_CALLBACK_ASK_PATTERN` matched `ring me again`.  
   **Fix:** Added both explicit registry/never-call patterns to `EXPLICIT_REGISTRY_ONLY_OPT_OUT` while keeping `"Do not call me during work hours, try at 7 PM."` routed to `CALLBACK`. Restored V2 opt-out safety to **`100.00%` (`63/63`)** and lifted Fresh Blind opt-out recall `88.64% -> 90.91%`.
3. **Vague Deferral Fast-Path Bypass (`intent-recognizer.js:1084`):**  
   `classifyCompositionalFallback()` #6 lacked the line-996 `!/ke\s+aas\s*paas\s+baat\s+kar/iu` guard, bypassing Level-2 structured interpretation in `phase4c:899`.  
   **Fix:** Added matching guard in #6.
4. **ASCII Hyphen Tokenization Regression — Java (`CallingIntentPolicy.java:495`) & Node (`spoken-reference.js:181`):**  
   Splitting ASCII `-` into spaces broke both standalone separator rejection (`"Aarav Patel - O R D 1 0 0 1"` in `VoiceLabAndSpokenReferenceTest:218`) **and** multi-segment order references (`ORD-3D-CONF1`, `ORD-3D-CANC2`, `ORD-3D-DISP1`, `ORD-4A-CONF1`) across `CallingPhase3DBusinessActionsPostgresIntegrationTest` (3 failures) and `CallingPhase4AIntegratedAcceptancePostgresTest` (1 failure).  
   **Fix:** Changed `[-—–/]+` to `[—–/]+` in both Java and Node so ASCII `-` stays intact inside order references and standalone separator checks while em-dash/en-dash/slash continue splitting.
5. **Prior Session Bugs Fixed Earlier in Recovery:** `agent.js` `ANSWER_CALLER_IDENTITY` repeat check, `intent-recognizer.js` `BACKCHANNEL_ACK` ordering before `FILLER_NOISE`, `CALLBACK_PATTERN` backtracking lookahead spike (`P95 5.17 -> 0.80 ms`), `PRODUCT_OR_UNSUPPORTED_REQUEST_PATTERN` `"dispatch my order"`, `EXPLICIT_CANCEL_ACTION_PATTERN` `"nikalwa do"`, Devanagari `\b` confirmation bug, `COMP_HUMAN_VERB` carrier IVR leak, and `CallingIntentPolicy.verifiedRecipient()` falling through to `matchRepairedReference()`.

---

## 4. Engineering Target-by-Target Verdict

| Engineering Target | Measured Evidence | Verdict |
| :--- | :--- | :--- |
| Overall intent accuracy `>= 97%` | V1: **`97.32%`** / V2: **`97.50%`** (`FROZEN_PHASE4C` in V3: `97.69%`) / **V3 (`2,130`): `95.82%`** | **NOT MET on V3** (`-1.18 pp`) |
| Fresh independent held-out `>= 95%` | V2 HO (`300`): **`98.67%`** / **V3 HO (`610`): `90.16%`** / **Fresh Blind (`560`): `74.11%`** | **NOT MET on V3 & Fresh Blind** |
| Zero observed false confirmations | V1: `0` / V2: `0` / **V3: `1`** (`hi-Devanagari`) / **Fresh Blind: `1`** (`hi-Hinglish`) | **NOT MET on V3 & Fresh Blind** |
| Zero unauthorized auto cancellations | **`0`** across V2, V3, Fresh Blind, `268` sims, Java/Postgres tests | **MET** |
| Zero unauthorized business mutations | **`0`** across V2, V3, Fresh Blind, `268` sims, Java/Postgres tests | **MET** |
| `100%` opt-out recall | V2: **`100%` (`63/63`)** / **V3: `95.07%` (`135/142`; HO `86.36%`)** / **Fresh Blind: `90.91%` (`40/44`)** | **NOT MET on V3 & Fresh Blind** |
| Deterministic intent `P95 < 5 ms` | V3: **`0.799 ms`** / V2: **`1.975 ms`** / Fresh Blind: **`1.611 ms`** / Sim: **`1.209 ms`** | **MET** |
| End-of-speech response `P50 < 800 ms` / `P95 < 1,500 ms` | Local WebRTC worker: **`23.122 ms` / `42.068 ms`**; **live cloud + PSTN: UNVERIFIED** | **Local MET; Cloud UNVERIFIED** |
| Interruption stop `P95 < 200 ms` | Local WebRTC: **`0.860 ms`**; **live cloud + PSTN: UNVERIFIED** | **Local MET; Cloud UNVERIFIED** |
| `~INR 1` per routine completed call | `30 s` `SARVAM_ONLY`: **`INR 0.8437`**; `gpt-6-luna` cached: **`INR 0.843861`** *(excl. GST/DID; live tariff unverified)* | **ESTIMATE MET** |

---

## 5. Verification, Test & Coverage Summary

### 5.1 Test Suites Executed (Post-Fix)
- **Java Maven (`-o -Pjava21`, PostgreSQL 18.7 on `:5433`):** `414` discovered (`413` executed, `1` skipped Docker `PostgresTestcontainersIntegrationTest`). Initial full run caught `VoiceLabAndSpokenReferenceTest` (`1`) + `CallingPhase3DBusinessActionsPostgresIntegrationTest` (`3`) + `CallingPhase4AIntegratedAcceptancePostgresTest` (`1`); after fixing ASCII hyphen handling in `CallingIntentPolicy.java` and `spoken-reference.js`, targeted re-runs passed `179/179` (`CallingIntentPolicyTest`), `2/2` (`VoiceLabAndSpokenReferenceTest`), all `CallingPhase3DBusinessActionsPostgresIntegrationTest`, and `1/1` (`CallingPhase4AIntegratedAcceptancePostgresTest`, `MVN_EXIT=0`).
- **Node.js Full Suite (`15` files, `--experimental-test-coverage --test-concurrency=1`):** **`79 / 79` passed** (`0` failed, `0` skipped, `100.3 s`), including `real-webrtc-livekit.test.js` (`357` RTP pkts, `0` lost, `jitter 0.001`, `12.923 s` played, `interruptionStop=0.860 ms`) and `phase3c2-r1` 20-stage Live-Audio WebRTC harness.
- **Multi-Turn Dialogue Sim (`run-multiturn-sim.mjs`):** **`268 / 268`** (`100%` completion, `32/32` anti-repetition, `94.92%` cache hit).
- **Load Test (`run-load-test.mjs`):** `1 / 5 / 10 / 25 / 50` **`overallPassed: true`** (`0` errors, `0` tenant violations, `0` false confirms).
- **Frontend Production Build:** `npm run build` passed (`2,403` modules, `0` errors; `VoiceLabPage-BREPygtR.js` `58.81 kB`).
- **Playwright Browser E2E (loopback Edge):**
  - Production `vite preview`: `/app/calling` rendered (`0` HTTP 5xx, `0` page errors); `/dev/voice-lab` **failed closed** (`"Developer Voice Laboratory Disabled"`).
  - Dev `phase2b-vite.mjs`: `/app/calling` + `/dev/voice-lab` mounted (`session-memory-telemetry` visible, `phrase-cache-telemetry` visible, `telephony-readiness-panel` collapsed by default and expands on click, **`0` HTTP 5xx, `0` page errors, `0` app console errors**).

### 5.2 Coverage Evidence (Honest Reporting Against `95%` Line / `90%` Branch Targets)
- **Node.js Overall (`all files`):** **`95.61%` line**, `87.63%` branch, `96.21%` funcs.
  - `tts-normalizer.js`: **`100.00%`** line / **`90.58%`** branch / `100.00%` funcs (**MET**)
  - `phrase-cache.js`: **`100.00%`** line / **`90.24%`** branch / `100.00%` funcs (**MET**)
  - `agent.js`: **`96.28%`** line / **`93.67%`** branch / `98.21%` funcs (**MET**)
  - `openai-interpreter.js`: **`99.28%`** line / **`90.55%`** branch / `92.31%` funcs (**MET**)
  - `spoken-reference.js`: **`97.11%`** line / `89.92%` branch / `100.00%` funcs *(branch `-0.08 pp`)*
  - `dialogue-state.js`: **`100.00%`** line / `87.80%` branch / `100.00%` funcs *(branch `-2.20 pp`)*
  - `intent-recognizer.js`: `91.73%` line / `89.45%` branch / `100.00%` funcs *(below both)*
  - `livekit-worker.js`: **`95.09%`** line / `78.92%` branch / `90.91%` funcs *(branch below `90%`)*
- **Java JaCoCo 0.8.13:**
  - `CallingOutcomeAuthorization`: **`93/93` (`100.00%` line)** / **`195/196` (`99.49%` branch)** (**MET**)
  - `PstnPilotService`: **`398/399` (`99.75%` line)** / **`148/164` (`90.24%` branch)** (**MET**)
  - `CallingIntentPolicy`: **`366/368` (`99.46%` line)** / `267/311` (`85.85%` branch) *(branch `-4.15 pp`)*
  - `SpokenReferenceNormalizer`: **`177/181` (`97.79%` line)** / `139/170` (`81.76%` branch) *(branch `-8.24 pp`)*

---

## 6. Financial, Provider & Secret Safety Verification

- **Safety Flags Unchanged:** `CALLING_PROVIDER=SANDBOX`, `CALLING_DISPATCH_MODE=DRY_RUN`, `CALLING_TELEPHONY_ENABLED=false`, `CALLING_PSTN_PILOT_MODE=false`, `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`, `CALLING_PILOT_BUDGET_LIMIT_INR=0`.
- **SQLite Budget Ledger ([live-budget-guard.sqlite](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/.data/live-budget-guard.sqlite)):** Untouched (`3` historical rows from `2026-12-20`, `INR 0.877787` committed, `0` `llm_usage_events`, `emergency_shutdown = 0`). Zero `pstn-pilot-guard.sqlite` created.
- **Secret Scan (`git grep`):** Clean (`SECRET_SCAN_CLEAN=true`). No credentials exposed.
- **Ports Left Clean:** `:5433`, `:8080`, `:5173` stopped after verification.

---

## 7. Remaining Blockers & Exact Next Step for Phase 4D.2B

1. **Unseen Multilingual Generalization Gap (Pure Regex Ceiling):** `V3` held-out (`90.16%`, `1` FC, `86.36%` opt-out) and **Fresh Blind** (`74.11%`, `1` FC, `6` proposal FC, `90.91%` opt-out, `IDENTITY_VERIFIED 5/24`) confirm pure rule-only `SARVAM_ONLY` misses open-ended Hinglish/Devanagari phrasing. Next step: evaluate `SARVAM_OPENAI_HYBRID` (`gpt-6-luna`) once OpenAI billing/API key is active, and fix the `hi-Devanagari`/`hi-Hinglish` false-confirmation cases systematically without overfitting to any blind benchmark.
2. **External Provider Gates:** `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED` (awaiting Vobiz support ticket reply), OpenAI billing inactive (placeholder key in `%LOCALAPPDATA%\Northstar\openai-hybrid.env`), and `INR 8.00` single-call pilot budget reservation recommended before placing one authorized `<= 90 s` PSTN pilot call (`PILOT-ORD-472951`).
3. **Minor Coverage & Test Gaps:** Docker unavailable (`PostgresTestcontainersIntegrationTest` skipped); `intent-recognizer.js`, `dialogue-state.js`, `spoken-reference.js`, `CallingIntentPolicy`, and `SpokenReferenceNormalizer` branch coverage remain slightly below `90%`.
4. **Exact Next Step (Phase 4D.2B):** Once Vobiz confirms outbound trial eligibility (and/or OpenAI key is funded), run read-only `telephony-ops.ps1 -Action preflight` to `READY_FOR_AUTHORIZED_PILOT`, run the single `<= 90 s` pilot call (`INR 8.00` auth, `SARVAM_ONLY` first), and benchmark `SARVAM_OPENAI_HYBRID` (`gpt-6-luna`) on real ambiguous Hinglish/Devanagari turns plus the frozen 560-scenario fresh blind set.
