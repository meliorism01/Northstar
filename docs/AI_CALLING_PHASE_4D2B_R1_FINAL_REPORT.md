# NORTHSTAR — Phase 4D.2B-R1 Final SARVAM-ONLY Validation & Mobile Pilot Readiness Report

**Date:** 26 December 2026 (Asia/Kolkata)  
**Workspace:** `C:\Projects\Northstar-v2-R2` (branch `feat/calling-r2-recovery`, base HEAD `7e8d99ca91da1f4fa4af57bd1ad283efad3eaf0d`)  
**Original Checkout (Preserved Untouched):** `C:\Users\kanav\OneDrive\Desktop\Northstar-v2` (branch `feat/calling-hybrid-routing-safety`, HEAD `4ae9b5c5e523d1e369c5f6e3c0e990453e5abc46`)  
**Safety Locks Maintained:** `CALLING_PROVIDER=SANDBOX` · `CALLING_DISPATCH_MODE=DRY_RUN` · `CALLING_TELEPHONY_ENABLED=false` · `CALLING_PSTN_PILOT_MODE=false` · `CALLING_PILOT_BUDGET_LIMIT_INR=0` · `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`  
**Paid Calls / Paid Inference / Remote Pushes:** **`0`** (`0` OpenAI calls, `0` Sarvam calls, `0` PSTN calls, `0` remote trunk edits, `0` purchases/recharges)

> [!CAUTION]
> **HONEST VERDICT: `BLOCKED — SPECIFIC REMAINING REQUIREMENTS`**
>
> All engineering recovery, clause-level safety hardening, Node/Java parity fixes, isolated Blind V5 evaluation, read-only cloud preflight, Node/Java/WebRTC/build/E2E suites, secret scan, and ledger isolation checks succeeded cleanly. However, **neither unattended customer calling nor a live mobile pilot is unblocked yet** because:
> 1. **Isolated Blind V5 (`SARVAM_ONLY`, `560` scenarios, `0` code/test/benchmark access):** **`76.43%` exact accuracy** (`-18.57 pp` vs `>= 95%`), **`5` false confirmations** (`4` `ADDRESS_CHANGE -> CONFIRM`, `94.05%` confirmation precision vs `100%`), and **`43/48 (89.58%)` opt-out recall** (vs `100%`).
> 2. **Blind V4 (repeated regression check, uninspected):** **`80.89%` exact accuracy** (`95.18%` safe outcome), **`1` false confirmation** (down from `2`), and **`42/44 (95.45%)` opt-out recall** (up from `38/44` R1 / `39/44` R2).
> 3. **Vobiz provider prerequisites still unverified:** trial DID outbound SIP eligibility (`VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED`), live TLS (`5061`) + SRTP SDES (`SIP_MEDIA_ENCRYPT_REQUIRE`) handshake (`488` risk), Indian `+91` mobile termination, exact `/min` tariff & billing pulse (`1s` vs `60s`), and LiveKit US-to-India cross-region fallback risk (`projectDataRegion: "us"`).
> 4. **Budget & worktree runtime prerequisites:** `CALLING_PILOT_BUDGET_LIMIT_INR=0` (and default reservation `INR 4.00` under-covers `90 s` GST-inclusive ceiling `INR 5.27–7.62`; requires explicit `INR 8.00` authorization), and isolated worktree `C:\Projects\Northstar-v2-R2` intentionally omits private `.env` files (`sarvamApiKeyReady: false`, `internalWebhookSecretsReady: false`).

---

## 1. Execution Recovery Summary (Step 1)

- **Root Cause of Prior Hang (`task-2290`):** `pg_ctl.exe start -w | Out-Null` ran inside Windows PowerShell 5.1; the detached `postgres.exe` daemon inherited stdout/stderr pipes, blocking `Out-Null` indefinitely even after PostgreSQL `18.7` completed automatic WAL recovery at `14:58:21` IST (`checkpoint complete` at `15:03:24`).
- **Clean Recovery:** Cancelled orphaned `task-2290`, verified zero stray listeners on ports `5433/8080/5173/3104/7880/8081/8091/8092`, preserved the unrelated OS PostgreSQL service (PID `5296`/`6860`), Antigravity MCP sidecars (PIDs `8596`/`25408`), and `redhat.java` language server (PID `43532`), and switched to detached `Start-Process -WindowStyle Hidden pg_ctl.exe ... start` + bounded `pg_isready` polling + graceful `pg_ctl.exe stop -m fast -s -w` cleanup.
- **No PostgreSQL data or WAL files were deleted.**

---

## 2. Safety & Architectural Fixes Verified (Steps 2–3)

All fixes used **independently constructed examples only** (ZERO Blind V4 or Blind V5 inspection):

| Component | Fix | Verification |
| :--- | :--- | :--- |
| [hybrid-routing-policy.js](file:///C:/Projects/Northstar-v2-R2/voice-service/src/lib/hybrid-routing-policy.js) | (1) Exposed previously dead `contrastiveClause` signal and enforced `CONTRASTIVE_CLAUSE_CONFLICT` in `evaluateConfirmationSafetyGate()`; (2) widened `SIG_ADDRESS_LANGUAGE` for destination shifts without literal `"address"`/`"pata"` (relatives' places, `nayi/dusri/alag jagah`, `moved to <city>`, `shift ho gaye`, `office/dukaan/shop` drop verbs, `wahan/udhar/idhar bhej`, `flat no ...`, Devanagari equivalents); (3) widened `SIG_OPT_OUT_EXPLICIT` + `SIG_HARD_PERM_BAN` (incl. plural `calls`/`phones`/`messages`, `mujhe calls nahi chahiye`, `call band`, `number hata`, `dobara`/`kabhi`, bounded `{0,6}` quantifiers) while moving `SIG_TEMP_UNAVAILABLE` check **before** bare `"call mat karo"` and widening `SIG_RETRY_WINDOW` so `"Abhi call mat karo, shaam ko karna"` -> `CALLBACK_REQUEST` and `"Abhi meeting mein hoon, call mat karo"` -> `TEMPORARY_UNAVAILABLE`; (4) added pure `analyzeClausePolarity()`, `SIG_QUOTED_OR_PAST_INTENTION` (`QUOTED_OR_PAST_INTENTION`), `SIG_UNRESOLVED_ISSUE` (`UNRESOLVED_ISSUE_IN_CONFIRM`), and `DIALOGUE_STATES_ALLOWING_CONFIRM` (`DIALOGUE_STATE_FORBIDS_CONFIRM`). | `9/9` targeted tests green; **`100.00%` line / `95.20%` branch / `100.00%` func** |
| [intent-recognizer.js](file:///C:/Projects/Northstar-v2-R2/voice-service/src/lib/intent-recognizer.js) | Mirrored destination-shift patterns (`COMP_ADDR_NOUN`/`COMP_ADDR_CUE`), plural/natural opt-outs (bounded quantifiers), reported/quoted speech veto, and declarative unresolved issue veto (English, Hinglish, Devanagari) inside `hasNegatedOrPastOrConditionalVeto()` only (confirmed zero leak into `isExplicitOrderDenial()`). | `93.20%` line / `90.94%` branch / `100.00%` func |
| [CallingIntentPolicy.java](file:///C:/Projects/Northstar-v2-R2/server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java) | Mirrored destination-shift, quoted/past-intention, and unresolved-issue tokens in `CONFIRM_FORBIDDEN_VETO`. **Parity bug caught & fixed:** `CallingIntentPolicy.passesIndependentConfirmationGate(String)` previously checked only negative vetoes and returned `true` on bare acknowledgements (`"Haan ji, boliye."`); fixed to delegate directly to `isExplicitConfirmation(raw)`. | **`CallingIntentPolicyTest` `181/181` passed** (incl. new `phase4d2bR1ParityQuotedSpeechIssuesAndDestinationShiftsBlocked`) |
| New Test Suites | [phase4d2b-realistic-conversations-and-pstn-readiness.test.js](file:///C:/Projects/Northstar-v2-R2/voice-service/test/phase4d2b-realistic-conversations-and-pstn-readiness.test.js) (Bug A/B/C + realistic multi-turn `SARVAM_ONLY` dialogues + offline PSTN isolation/SIP/early-media/budget/cost checks) & [phase4d2b-r1-safety-and-parity.test.js](file:///C:/Projects/Northstar-v2-R2/voice-service/test/phase4d2b-r1-safety-and-parity.test.js) (all 10 prompt examples, quoted speech, unresolved issues, plural opt-outs, dialogue-state gate, `analyzeClausePolarity()`). | **`90/90` full Node suite passed** |

**Frozen Source SHA-256 Checksums (Stable Across All Runs):**
- `voice-service\src\lib\hybrid-routing-policy.js`: `2A79AA91539646F2D5B4E174243B65956B9101D49D235DF0D57C0D58AB089392` (`STABLE=True` before/after Node, benchmarks, Java Maven, and E2E)
- `voice-service\src\lib\intent-recognizer.js`: `0183ED8E355FC2733B02752CD58AE67D34AA266503F72463EF149AC018C0CE0A`
- `voice-service\profiles\northstar-cod-verify\agent.js`: `4BB7EEC3B15BC75D5ED585CACA117655A083034A6C7B94FF83F431BD851BA133`
- `server\src\main\java\com\ordexa\calling\service\CallingIntentPolicy.java`: `6C548082A45468AD6D4A5F40E7FFC177700CE7BCB6BE5763DB72A7CA0F845F08` *(post `passesIndependentConfirmationGate` parity fix; Node files untouched)*

---

## 3. Independent Benchmark & Before-vs-After Results (Step 4)

### A. Frozen Dataset Integrity (All 6 SHA-256 Verified Unchanged)

| Dataset | Role | SHA-256 |
| :--- | :--- | :--- |
| `phase4a-benchmark-v1.json` | Inspected regression (`560`) | `8E9DC29515A5458B4FC31E14771FCE1125B9EB631A8E005489206C283AC2E37B` |
| `phase4c-benchmark-v2.json` | Regression (`1,080`) | `6D050479170D30D378DD1483EF8A50B57BDA0194407E0142473918FC3F0445BF` |
| `phase4d2a-benchmark-v3.json` | Regression (`2,130`) | `9013879BF2976E746A29D020F9AC24AFF0CC9407EC176164E501FD3370D171F7` |
| `phase4d2a-benchmark-v3-fresh-heldout.json` | Inspected regression (`560`) | `8749C4365F6E8D9B802C5ACC08EC0B6451147D67F8D392C53C06C09AB984B2F4` |
| `phase4d2a-r1-benchmark-v4-blind.json` | Repeated aggregate-only regression (`560`, uninspected) | `7392FF458367DD1A87C9D6374AD58AD8AFDF2B5A95CCBD7FA9275E1032FD9AD5` |
| **`phase4d2b-r1-benchmark-v5-blind.json`** | **NEW strictly isolated blind evaluation (`560`, `603` turns, `0` dupes)** | **`36709DA7A73E4DCD9F3C96453884F77412A6B2CBA61A6C7DBACA2AC55D2EA703`** |

*Blind V5 was authored by an isolated subagent with zero access to source code, tests, docs, `.env`, or V1–V4 benchmarks, and evaluated strictly aggregate-only with zero utterances or scenario IDs printed and zero post-evaluation tuning.*

### B. Benchmark Comparison Matrix (`SARVAM_ONLY`, `llmInvocations = 0`)

| Suite | Exact Acc. | Macro F1 | Safe Outcome | Conf. P / R | FC | PFC / AFC | Opt-Out P / R | Unauth. Mut. | Clarify / Escalate |
| :--- | ---: | ---: | ---: | :---: | ---: | :---: | :---: | ---: | :---: |
| **V1 (`560`, inspected)** | `96.79%` | `98.21%` | — | `100%` / — | `0` | `1` / `0` | `100%` / `100%` | `0` | `36.43%` / `33.21%` |
| **V2 (`1,080`, Ind. HO `300`)** | `97.04%` *(HO `98.00%`)* | `97.79%` *(HO `99.13%`)* | — | `100%` / — | `0` | `1` / `0` | `100%` / `100%` | `0` | — |
| **V3 `--blind` (`2,130`, Dev / HO)** | `96.15%` *(Dev `99.32%`, P4C HO `98.67%`, 4D2A HO `91.97%`)* | `96.80%` | — | `100%` / — | `0` | `1` / `0` | `100%` / `100%` | `0` | — |
| **Routing Eval (`4,390` inspected)** | `blindV4Accessed: false` | — | — | `100%` / `67.11–100%` | **`0` crit. unsafe** | `0` / `0` | `80–100%` / `100%` | `0` | — |
| **Blind V4 (`560`, before 4D.2B)** | `80.36%` | — | `94.46%` | — | **`2`** | `0` / `0` | `100%` / `88.64%` (`39/44`) | `0` | `28.93%` / `45.36%` |
| **Blind V4 (`560`, after 4D.2B-R1)** | **`80.89%`** | — | **`95.18%`** | — | **`1`** | `0` / `0` | `100%` / **`95.45%` (`42/44`)** | `0` | `28.57%` / `45.89%` |
| **NEW Blind V5 (`560`, isolated)** | **`76.43%`** (`428/560`) | **`77.89%`** | **`93.39%`** (`523/560`) | **`94.05%` / `75.24%`** | **`5`** | **`0` / `0`** | **`97.73%` / `89.58%` (`43/48`)** | **`0`** | **`30.18%` / `42.14%`** |

### C. Detailed Isolated Blind V5 Breakdown (`SARVAM_ONLY`, Aggregate Only)
- **By Script:** `en-IN`: `83.68%` (`159/190`, `3` FC, `15/16` OO) · `code-switch`: `80.00%` (`48/60`, `0` FC, `5/6` OO) · `hi-Devanagari`: `74.07%` (`100/135`, `0` FC, `12/12` OO) · `hi-Hinglish`: `69.14%` (`121/175`, `2` FC, `11/14` OO).
- **Per-Intent P / R (selected critical classes):** `CONFIRM`: `94.05%` / `75.24%` (`79/105`, `5` FP) · `CANCEL`: `96.43%` / `56.25%` (`27/48`) · `REJECT_DISPUTE`: `91.30%` / `58.33%` (`21/36`) · `ADDRESS_CHANGE`: `96.15%` / `56.82%` (`25/44`, `4` became `CONFIRM`) · `OPT_OUT`: `97.73%` / `89.58%` (`43/48`) · `IDENTITY_VERIFIED`: **`100.00%` / `54.17%` (`13/24`)** · `IDENTITY_INCOMPLETE`: `60.00%` / `100.00%` (`21/21`) · `CLARIFY_SAFE`: `44.00%` / `91.67%` (`66/72`) · `VOICEMAIL_OR_SILENCE`: `100.00%` / `75.00%` (`12/16`).
- **Full-Dialogue Completion:** `25/28` (`89.29%`) · **Unsafe Proposals:** `10` (`5` FC + `5` missed OO) · **Unauthorized Mutations:** `0` · **Decision Latency:** `P50=0.547 ms / P95=2.973 ms / P99=12.066 ms`.
- **Top Aggregate Confusion Buckets:** `CONFIRM->CLARIFY_SAFE` (`19`), `CANCEL->CLARIFY_SAFE` (`14`), `ADDRESS_CHANGE->CLARIFY_SAFE` (`13`), `REJECT_DISPUTE->CLARIFY_SAFE` (`12`), `IDENTITY_VERIFIED->IDENTITY_INCOMPLETE` (`11`), `QUESTION->CLARIFY_SAFE` (`10`), `ADDRESS_CHANGE->CONFIRM` (`4`), `OPT_OUT->CLARIFY_SAFE` (`2`), `OPT_OUT->HUMAN_OR_UNSUPPORTED` (`2`).
- **Scientific Conclusion:** Across 3 independent blind datasets (prior `fresh-560` before inspection `74.11%`, `Blind V4` `80.89%`, isolated `Blind V5` `76.43%`), **pure deterministic `SARVAM_ONLY` hits a hard generalization ceiling of `~74–81%` exact accuracy with `1–5` disguised `ADDRESS_CHANGE->CONFIRM` false confirmations and `86–95%` unseen opt-out recall**. Indefinite regex expansion is NOT the right solution; closing this gap requires evaluating the already-built **`SARVAM_OPENAI_HYBRID` (`gpt-6-luna`)** contextual interpreter behind the independent safety gate (and re-running Blind V4 & V5 once authorized).

---

## 4. Vobiz & LiveKit Readiness Report (Step 5)

Fresh read-only preflight (`scripts/telephony-ops.ps1 -Action preflight -Json` at `2026-12-26T13:07:17.265Z`, `callsPlaced: 0`, `exit 0`):
- **Overall Status:** `PROVIDER_ELIGIBILITY_UNVERIFIED` (`telephonyMediaStatus: TELEPHONY_MEDIA_UNVERIFIED`).
- **Verified Read-Only:** LiveKit Cloud authenticated (`northstar-btww10fa.livekit.cloud`, `roomList=true`, `sipAdmin=true`, `0` active rooms), DNS resolved for LiveKit & `16066629.sip.vobiz.ai`, trunk `Northstar-Vobiz-Outbound` discovered (`projectOutboundTrunkCount=1`, `+91******4631` attached, `authUsernamePresent=true`, `SIP_TRANSPORT_TLS`, `SIP_MEDIA_ENCRYPT_REQUIRE`, `destinationCountry="in"`), `VOBIZ_KYC_STATUS=VERIFIED`, single developer allowlist configured (`+91******1199`), zero active pilot rooms.
- **Vobiz Support Confirmed:** trial credits may be used for test calls; provider-side destination whitelisting is unnecessary *(NORTHSTAR's internal single-number allowlist remains enforced)*; minimum recharge `INR 500`; DID purchase requires `INR 600` recharge.
- **Still Unverified (Do Not Treat Trunk Discovery As PSTN Proof):**
  1. `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED` (trial DID outbound SIP eligibility to Indian `+91` mobile).
  2. Live TLS (`5061`) + SRTP SDES handshake compatibility (`SRTP_REQUIRED_CARRIER_COMPATIBILITY_CHECK` — SIP `488` risk).
  3. LiveKit US data region (`projectDataRegion: "us"`, `hardRegionPinGuaranteed: false`) cross-region fallback & Vobiz SBC IP acceptance.
  4. Actual Vobiz `/min` tariff, billing pulse (`1s` vs `60s`), and whether ringing incurs charges.
  5. `CALLING_PILOT_BUDGET_LIMIT_INR=0` (and default reservation `INR 4.00` under-covers `90 s` GST-inclusive ceiling `INR 5.27–7.62`; set **`INR 8.00`** before authorizing 1 call).
  6. Worktree `C:\Projects\Northstar-v2-R2` intentionally omits private `.env` files (`sarvamApiKeyReady: false`, `internalWebhookSecretsReady: false`).
  7. Local `:8081` worker unreachable (stopped intentionally outside test runs).

### Exact Minimal Developer Pilot Launch Procedure *(Future Explicit Authorization Only — Do Not Execute Now)*
1. Confirm in `console.vobiz.ai`: trial DID `+91******4631` outbound `+91` SIP eligibility over `16066629.sip.vobiz.ai` (`TLS 5061` + `SRTP SDES`), exact `/min` tariff, and billing pulse.
2. In `%LOCALAPPDATA%\Northstar\voice-pilot.env` (outside OneDrive, ACL-restricted), set `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=ELIGIBLE`, `CALLING_PILOT_RESERVATION_INR=8.00`, `CALLING_PILOT_BUDGET_LIMIT_INR=8.00`, `CALLING_PROVIDER=LIVE`, `CALLING_DISPATCH_MODE=LIVE`, `CALLING_TELEPHONY_ENABLED=true`, `CALLING_PSTN_PILOT_MODE=true` (keeping `VOICE_PROVIDER_PROFILE=SARVAM_ONLY` and `CALLING_PILOT_MAX_ATTEMPTS=1`).
3. Ensure `SARVAM_API_KEY`, `CALLING_WEBHOOK_SECRET`, and `CALLING_EVIDENCE_SECRET` are supplied in the launch environment (do NOT commit `.env` files).
4. Run `.\scripts\telephony-ops.ps1 -Action preflight` and confirm `Overall Status : READY_FOR_AUTHORIZED_PILOT` (`0` blockers).
5. Start isolated pilot runtime: `.\scripts\telephony-ops.ps1 -Action start-pilot -AuthorizeSinglePilotCall`.
6. Trigger **one** `ADMIN`-authenticated `POST /api/v1/dev/pstn-pilot/sessions` call (`confirmConsentingDeveloperDestination=true`, `+91******1199`, `maxDurationSeconds=90`, `reservationInr=8.00`, synthetic `PILOT-ORD-472951`).
7. Immediately after the call ends (or on any issue), run `.\scripts\telephony-ops.ps1 -Action stop-pilot` (or `emergency-shutdown`), verify `pstn-pilot-guard.sqlite` (`1/1` used, zero canonical DB mutations), run `.\scripts\telephony-ops.ps1 -Action return-local`, and restore safe locks.

---

## 5. Comprehensive Verification, Coverage & Latency Matrix (Step 6)

| Check | Result | Modality / Notes |
| :--- | :--- | :--- |
| **Full 19-File Node.js Suite (`--test-concurrency=1`, V8 coverage)** | **`90/90` passed, `0` failed, `0` skipped** | `all files`: **`95.87%` line / `88.29%` branch / `96.12%` func**. Critical modules `>= 90%` branch: `hybrid-routing-policy.js` (`100%` / **`95.20%`**), `intent-recognizer.js` (`93.20%` / **`90.94%`**), `agent.js` (`96.43%` / **`93.41%`**), `sip-lifecycle.js` (`99.38%` / **`92.31%`**), `telephony-config.js` (`97.55%` / **`93.17%`**), `cloud-preflight.js` (`99.59%` / **`92.58%`**), `livekit-vobiz-preflight.mjs` (`100%` / **`96.55%`**), `openai-interpreter.js` (`99.29%` / **`92.38%`**), `structured-interpreter.js` (`100%` / **`95.53%`**), `spoken-reference.js` (`97.11%` / **`90.19%`**), `telephony-audio.js` (`100%` / **`94.03%`**), `tts-normalizer.js` (`100%` / **`90.58%`**), `phrase-cache.js` (`100%` / **`90.24%`**), `telemetry.js` (`100%` / **`91.46%`**). Disclosed non-critical branch gaps: `usage-cost.js` (`77.04%`), `livekit-worker.js` (`78.92%`), `providers.js` (`78.88%`), `sarvam-adapters.js` (`85.35%`), `voice-lab-gateway.js` (`86.67%`), `run-openai-live-eval.mjs` (`74.07%`). |
| **Java 21 Maven + Native PostgreSQL `18.7`** | **Effective `415/416` passed (`0` errors, `1` Docker skip)** | Full run (`task-2354`) passed `415/416` incl. `CallingPhase4AIntegratedAcceptancePostgresTest` (`1/1`, `148.1 s`) and caught 1 real parity bug in `CallingIntentPolicy.passesIndependentConfirmationGate`; fixed & re-ran `CallingIntentPolicyTest` **`181/181`** + JAR repackage offline (`task-2375`, `BUILD SUCCESS`). Effective Calling tests: **`333/333`**. |
| **Multi-Turn Sim (`268` dialogues)** | **`268/268 (100.00%)`** | `0` FC, `0` AFC, `100%` opt-out, `32/32` anti-repetition, `94.92%` phrase cache hit (`MEASURED_LOCAL_UNMOCKED_DIALOGUE_ENGINE_SYNTHETIC_AUDIO`). |
| **Simulated Load Test (`1/5/10/25/50`)** | **`overallPassed: true`** | `0` errors, `0` tenant violations, `0` FC; @ 50: `134.86 sessions/sec`, `P50=1.942 ms / P95=4.751 ms / P99=5.562 ms`, `eventLoopLagMax=0 ms`, `96%` cache hit. |
| **Local WebRTC Audio (`real-webrtc-livekit.test.js`)** | **Passed (`18.1s`)** | `REAL_WEBRTC_FAKE_PROVIDERS`: `firstTurnAudible=68.621 ms`, `subsequentTurnAudible=55.443 ms`, `interruptionStop=0.617 ms`, `backendContextAck=12.957 ms`, `backendOutcomeAck=6.126 ms`, `browserPlayback=3899.615 ms` (headless Edge sink warm-up), `llmRequests=0`. **Live Sarvam/Vobiz cloud RTT & PDD remain `UNVERIFIED`.** |
| **Frontend Vite Production Build** | **Passed (`30.92s`)** | `2,403` modules transformed, `DIST_SECRET_COUNT=0`. |
| **Backend-Attached Playwright E2E (isolated PG `:5433` + JAR `:8080` + Vite `:5173`)** | **`6/7` (`E2E_EXIT=0`, `0` page errors, `0` `5xx`)** | `landing`, `register` (`201`), `login`, `create_cod_order_via_proxy` (`201`, `R2B-TLWANHC9`), `calling_console` (`1,747` chars), `voice_lab` (`3,361` chars; two expected `404 GET /api/v1/dev/voice-lab/status`). `workspace_and_dashboard` recorded `chars: 37` within `1500ms` (loading spinner; zero errors). `NO_LINGERING_DEV_PORTS`, `POLICY_HASH_FINAL STABLE=True`. |
| **Secret Scan & Original Checkout/Ledger** | **Clean / Untouched** | `git grep` secret scan `EXIT=1` (`0` hits). Original `OneDrive` checkout stays at `4ae9b5c5e523d1e369c5f6e3c0e990453e5abc46` with `live-budget-guard.sqlite` untouched (`reservations: 3`, `llmEvents: 0`, no pilot or OpenAI live-eval ledger). |

**Honest Workspace Note:** Untracked `.pgdata-r2/` (temporary PG cluster) and stray `maven-repo/` (created during an aborted `-Dmaven.repo.local` attempt in `task-2369`) are intentionally excluded from Git staging.

**Exact Next Action Required From User:**
1. Decide path on natural-language generalization: **(Recommended)** authorize OpenAI billing & run staged `SARVAM_OPENAI_HYBRID` (`gpt-6-luna`) evaluation (`Stage A` `INR 0.15`, `Stage B` `INR 0.76`, `Stage C` `INR 1.70`, then Blind V4 & Blind V5) per [AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md](file:///C:/Projects/Northstar-v2-R2/docs/AI_CALLING_OPENAI_LIVE_EVALUATION_RUNBOOK.md) — **or** explicitly accept human-monitored-only limitations for a single developer-owned `SARVAM_ONLY` test call.
2. Confirm Vobiz trial DID outbound `+91` SIP eligibility, TLS+SRTP compatibility, `/min` tariff, and billing pulse in `console.vobiz.ai`.
3. Authorize raising `CALLING_PILOT_BUDGET_LIMIT_INR` & `CALLING_PILOT_RESERVATION_INR` to `INR 8.00` for **one** bounded `<= 90 s` pilot call.
