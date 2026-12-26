# NORTHSTAR — Phase 4D.3 Supervised Developer Mobile Pilot Preparation Report

**Date:** 27 December 2026 (Asia/Kolkata)  
**Workspace:** `C:\Projects\Northstar-v2-R2` (branch `feat/calling-r2-recovery`, base HEAD `0487bedef28095fd7a6de8ced45d18bd4e5af2db`)  
**Original Checkout (Preserved Untouched):** `C:\Users\kanav\OneDrive\Desktop\Northstar-v2` (`feat/calling-hybrid-routing-safety`, HEAD `4ae9b5c5e523d1e369c5f6e3c0e990453e5abc46`)  
**Architecture:** `SARVAM_ONLY` (OpenAI billing deferred; deterministic intelligence engine **frozen untouched**)  
**Safety Locks Maintained:** `CALLING_PROVIDER=SANDBOX` · `CALLING_DISPATCH_MODE=DRY_RUN` · `CALLING_TELEPHONY_ENABLED=false` · `CALLING_PSTN_PILOT_MODE=false` · `CALLING_PILOT_BUDGET_LIMIT_INR=0` · `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`  
**Paid Calls / Paid Inference / Remote Pushes:** **`0`**

> [!CAUTION]
> **HONEST VERDICT: `BLOCKED — EXACT REMAINING EXTERNAL OR TECHNICAL REQUIREMENTS`**
>
> All internal engineering, secure worktree credential referencing, supervised non-mutating pilot safety guards, emergency-stop room teardown fix, complete 17-stage offline rehearsal + 14 fault/edge scenarios, minimal operator readiness indicators, Node/Java/PostgreSQL/WebRTC/Vite verification, and deterministic `7/7` Playwright E2E are **100% implemented and verified**.
>
> However, originating the first real supervised mobile call remains externally blocked on:
> 1. **`VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED`** — Vobiz support confirmed trial credits may be used and provider destination whitelisting is unnecessary, but outbound domestic `+91` SIP eligibility for trial DID `+91******4631` over `16066629.sip.vobiz.ai` (`TLS 5061` + `SRTP SDES`) is not yet confirmed.
> 2. **Unverified carrier media & tariff parameters** — live `TLS + SRTP` (`SIP_MEDIA_ENCRYPT_REQUIRE`) handshake (`488` risk), LiveKit `us` data-region cross-region fallback (`hardRegionPinGuaranteed: false`), exact Vobiz `/min` tariff, and billing pulse (`1s` vs `60s`).
> 3. **Explicit spend authorization locked at `0`** — `CALLING_PILOT_BUDGET_LIMIT_INR=0` (raise both `CALLING_PILOT_BUDGET_LIMIT_INR` and `CALLING_PILOT_RESERVATION_INR` to **`INR 8.00`** to cover `90 s` GST-inclusive ceiling `INR 5.27–7.62`; default `INR 4.00` under-covers `90 s`).
>
> **Do not confuse supervised developer pilot readiness with production readiness.** Frozen `SARVAM_ONLY` Blind V5 accuracy remains **`76.43%`** (`69.14%` Hinglish, `5` false confirmations, `5` missed opt-outs).

---

## 1. Frozen Intelligence Engine & Benchmark Integrity

Per Phase 4D.3 strategy pivot, **no regex optimization or new benchmark authoring was performed**:

- `voice-service/src/lib/hybrid-routing-policy.js`: `2A79AA91539646F2D5B4E174243B65956B9101D49D235DF0D57C0D58AB089392` (unchanged)
- `voice-service/src/lib/intent-recognizer.js`: `0183ED8E355FC2733B02752CD58AE67D34AA266503F72463EF149AC018C0CE0A` (unchanged)
- `server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java`: `6C548082A45468AD6D4A5F40E7FFC177700CE7BCB6BE5763DB72A7CA0F845F08` (unchanged)
- All 6 frozen benchmark JSON SHA-256 hashes confirmed verbatim (`V1=8E9DC295...`, `V2=6D050479...`, `V3=9013879B...`, `fresh-560=8749C436...`, `Blind V4=7392FF45...`, `Blind V5=36709DA7...`).

---

## 2. Runtime Recovery & Secure Credential Reference (No Copied Secrets)

- Added read-only linked-worktree credential resolution (`resolvePrimaryCheckoutRoot`, `resolveAuthorizedCredentialPaths`) in [env-loader.js](file:///C:/Projects/Northstar-v2-R2/voice-service/src/lib/env-loader.js) and mirrored `Resolve-AuthorizedEnvFile` in [telephony-ops.ps1](file:///C:/Projects/Northstar-v2-R2/scripts/telephony-ops.ps1).
- Precedence: explicit env override (`NORTHSTAR_*_ENV_PATH`) → worktree-local file → read-only linked-worktree primary checkout reference (opt-out via `NORTHSTAR_DISABLE_WORKTREE_CREDENTIAL_FALLBACK=true`).
- Verified live via read-only `telephony-ops.ps1 -Action preflight -Json` (`callsPlaced: 0`):
  - `voiceEnv`: `PRIMARY_CHECKOUT_REFERENCE` (`SARVAM_API_KEY` valid, zero files copied into worktree)
  - `serverEnv`: `PRIMARY_CHECKOUT_REFERENCE` (`CALLING_WEBHOOK_SECRET` valid)
  - `voiceLabEnv`: `PRIMARY_CHECKOUT_REFERENCE` (`CALLING_EVIDENCE_SECRET` valid)
  - `pilotEnv`: `LOCALAPPDATA_PRIVATE` (`%LOCALAPPDATA%\Northstar\voice-pilot.env`)
  - `openAiEnv`: `LOCALAPPDATA_PRIVATE` (deferred, untouched)
  - `LOCAL_DEV` and `LOCAL_VOICE_LAB` remain strictly isolated from `voice-pilot.env` and locked to `SANDBOX` / `DRY_RUN`.
- **Financial ledgers (read-only verified untouched):**
  - Original checkout `C:\Users\kanav\OneDrive\Desktop\Northstar-v2\voice-service\.data\live-budget-guard.sqlite`: `3` reservations, `INR 0.877787` committed, `0` LLM events.
  - Worktree `C:\Projects\Northstar-v2-R2\voice-service\.data\live-budget-guard.sqlite`: `0` reservations, `INR 0`, `0` LLM events.
  - Neither checkout contains `pstn-pilot-guard.sqlite` (`0` pilot calls ever originated).

---

## 3. Supervised Pilot Safety Upgrades & Real Bug Caught

1. **Zero Automatic Execution on Pilot Rooms ([OutcomeDecision.java](file:///C:/Projects/Northstar-v2-R2/server/src/main/java/com/ordexa/calling/dto/OutcomeDecision.java), [PstnPilotDtos.java](file:///C:/Projects/Northstar-v2-R2/server/src/main/java/com/ordexa/calling/pilot/PstnPilotDtos.java), [PstnPilotService.java](file:///C:/Projects/Northstar-v2-R2/server/src/main/java/com/ordexa/calling/pilot/PstnPilotService.java)):**
   - Added `OutcomeDecision.Reason.SUPERVISED_PILOT_REVIEW_ONLY` and `PilotOutcomeReviewRecord`.
   - `enforceSupervisedReviewOnly()` guarantees `applied = false` on every non-telephony pilot outcome: any confirmation/cancellation proposal is downgraded to `REQUIRES_HUMAN_REVIEW`, recorded separately with `canonicalMutationPrevented = true`, `automaticExecutionPrevented = true`, and `humanReviewRequired = true` (explicitly noting the `76.43%` Blind V5 caveat).
   - Opt-out immediately latches `pilotOptOutSuppressed = true` in-memory, blocking any subsequent admission (`422`).
   - Updated Phase 4B assertions in `CallingPstnPilotUnitTest.java` and `CallingPhase4B2CloudPilotWebhookTest.java` strictly to enforce the new Phase 4D.3 non-execution guarantee (`applied == false`, `REQUIRES_HUMAN_REVIEW / SUPERVISED_PILOT_REVIEW_ONLY`, raw proposal preserved in `reviewRecord`).
2. **Truthful Non-Completion Spoken Closing ([agent.js](file:///C:/Projects/Northstar-v2-R2/voice-service/profiles/northstar-cod-verify/agent.js)):**
   - `closing('REVIEW', lang, ActionType.COD_CONFIRMATION)` now explicitly states *"Your response has been saved for human review. No automatic order change was made. Thank you."* (and Hindi equivalent) — never claiming an unverified order was confirmed or cancelled.
3. **Manual Single-Call Termination ([PstnPilotController.java](file:///C:/Projects/Northstar-v2-R2/server/src/main/java/com/ordexa/calling/pilot/PstnPilotController.java), [server.js](file:///C:/Projects/Northstar-v2-R2/voice-service/src/server.js), [telephony-config.js](file:///C:/Projects/Northstar-v2-R2/voice-service/src/lib/telephony-config.js)):**
   - Added `POST /api/v1/dev/pstn-pilot/sessions/{sessionId}/terminate` (`ADMIN`-only) and HMAC-signed gateway `POST /v1/dev/pstn-pilot/terminate` + `markDialTerminatedByOperator()`. Terminates the active `northstar-pilot-*` room, releases concurrency, locks `0` redials, and avoids tripping global `emergency_shutdown`.
4. **Real Safety Bug Caught & Fixed During Rehearsal:**
   - `phase4d3-supervised-pilot-rehearsal.test.js` caught that `pstn_pilot_attempts` in `openPstnPilotGuard()` lacked a `room_name` column, so `POST /v1/dev/pstn-pilot/emergency-stop` could not automatically discover and terminate an active LiveKit pilot room when invoked without passing `roomName`. Fixed by adding `room_name TEXT` (+ safe `ALTER TABLE` migration) and persisting `roomName` during `reservePilotCall()`.
5. **Minimal Developer Readiness Indicators ([VoiceLabPage.jsx](file:///C:/Projects/Northstar-v2-R2/src/pages/dev/VoiceLabPage.jsx)):**
   - Expanded the existing read-only `Cloud Telephony & Vobiz Preflight` panel (no UI redesign) with explicit cards for all 11 indicators: `Backend`, `Gateway (:3104)`, `Sarvam Key`, `Emergency Stop`, `LiveKit Cloud`, `Voice Worker (:8081)`, `Vobiz SIP & Auth`, `Vobiz KYC / Trial`, `Caller ID (Masked)`, `Masked Destination`, `Remaining Attempts`, and `Pilot Budget Cap`, plus a 6-step operator workflow banner and explicit `76.43%` Blind V5 caveat.

---

## 4. Provider Readiness Matrix (Read-Only Preflight — `2026-12-26T19:21:09Z`)

| Capability | Status | Evidence / Note |
| :--- | :--- | :--- |
| **LiveKit Cloud Auth & Admin** | **Confirmed** | `northstar-btww10fa.livekit.cloud`, `roomList=true`, `sipAdmin=true`, `0` active rooms |
| **Outbound Trunk Discovery** | **Confirmed (Metadata Only)** | `Northstar-Vobiz-Outbound` (`16066629.sip.vobiz.ai`, `+91******4631`, `TLS`, `SIP_MEDIA_ENCRYPT_REQUIRE`, `destinationCountry="in"`) |
| **Vobiz KYC & Trial Policy** | **Confirmed (Support)** | `VOBIZ_KYC_STATUS=VERIFIED`; trial credits usable; no provider destination whitelist needed; min recharge `INR 500` / DID `INR 600` |
| **Internal Safety Allowlist** | **Confirmed** | Single consenting developer mobile `+91******1199` retained |
| **Runtime Secrets (Read-Only Ref)** | **Confirmed** | `sarvamApiKeyReady=true`, `internalWebhookSecretsReady=true` via `PRIMARY_CHECKOUT_REFERENCE` |
| **Local Worker (`:8081`)** | **Stopped by Design** | Starts only during authorized lab or pilot session |
| **Trial DID Outbound `+91` SIP** | **UNVERIFIED** | `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED` |
| **TLS (`5061`) + SRTP SDES** | **UNVERIFIED** | `SIP_MEDIA_ENCRYPT_REQUIRE` risks SIP `488` if Vobiz rejects SRTP |
| **Region / SBC IP Acceptance** | **UNVERIFIED** | LiveKit project region `us`; `hardRegionPinGuaranteed=false` |
| **Tariff & Billing Pulse** | **UNVERIFIED** | Exact `/min` rate, `1s` vs `60s` pulse, and ringing charge pending |
| **Pilot Spend Authorization** | **LOCKED (`INR 0`)** | Must raise limit & reservation to **`INR 8.00`** before 1 call |

---

## 5. Offline Rehearsal & Comprehensive Verification Results

| Suite | Result | Details / Notes |
| :--- | :--- | :--- |
| **Phase 4D.3 Offline Call Rehearsal** ([phase4d3-supervised-pilot-rehearsal.test.js](file:///C:/Projects/Northstar-v2-R2/voice-service/test/phase4d3-supervised-pilot-rehearsal.test.js)) | **`5/5` passed** | Zero `--test-force-exit`. Covers full 17-stage `SIP_PSTN` happy path (early-media suppression → single greeting → verify → Q&A → confirmation downgraded to `REVIEW` / never claims confirmed → closing → settlement → cleanup), 6 SIP failures (`480`, `486`, `603`/`USER_REJECTED`≠cancel, `401`, `488`, one-way audio), 5 dialogue edge cases (wrong ref, barge-in, address change, conditional, opt-out), `503`/timeout redial lock + manual `terminate` + `emergency-stop` auto room deletion, and linked-worktree env isolation. |
| **Full 20-File Node.js Suite + V8 Coverage** | **`95/95` passed (`0` fail, `0` skip)** | `all files`: **`95.89%` line / `88.30%` branch / `96.39%` func**. Critical modules `>= 90%` branch: `env-loader.js` (`99.17%`/`91.39%`), `cloud-preflight.js` (`99.59%`/`92.21%`), `telephony-config.js` (`99.53%`/`93.95%`), `sip-lifecycle.js` (`99.38%`/`92.04%`), `agent.js` (`96.44%`/`93.63%`), `hybrid-routing-policy.js` (`100%`/`95.20%`), `intent-recognizer.js` (`93.20%`/`90.94%`). Non-critical branch note: `server.js` `93.74%`/`87.24%`. |
| **Local WebRTC Audio (`real-webrtc-livekit.test.js`)** | **Passed (`27.8s`)** | `343` pkts, `74,735` bytes, `0` lost, `jitter=0.003`, `firstTurnAudible=436.522 ms`, `subsequentTurnAudible=152.439 ms`, `interruptionStop=1.663 ms` (under concurrent Maven CPU load; live cloud RTT remains `UNVERIFIED`). |
| **Multi-Turn Dialogue Sim (`268`)** | **`268/268 (100%)`** | `0` false confirmations, `100%` opt-out recall, `32/32` anti-repetition. |
| **Java 21 Maven + Native PostgreSQL `18.7`** | **Effective `414` passed, `0` fail, `0` err, `1` Docker skip** | Non-PG full run (`386` passed, `1` Docker skip; PG child died with starter shell Job Object); re-ran all **7 native PG test classes** inside a single Job Object with log outside `.pgdata-r2`: **`28/28` passed** (`CallingDispatchPostgresTest` `15`, `Phase3A` `1`, `Phase3D` `4`, `Phase4A` `1`, `Phase4B1` `1`, `Concurrency` `3`, `UnifiedEnrollment` `3`) + offline JAR repackage `BUILD SUCCESS`. |
| **Vite Production Build** | **Passed (`37.73s`)** | `2,403` modules transformed, `DIST_SECRET_COUNT=0`. |
| **Deterministic Playwright E2E** ([verify-e2e-stack.mjs](file:///C:/Projects/Northstar-v2-R2/scripts/verify-e2e-stack.mjs)) | **`7/7` passed (`ok: true`, exit `0`)** | Zero arbitrary sleeps; nonzero exit on failure. `landing`, `register` (`201`), `login`, `create_cod_order_via_proxy` (`201`, `P4D3-8K4IJZCW`), `workspace_and_dashboard` (`1,983` chars, real KPIs loaded), `calling_console` (`1,587` chars), `voice_lab` (`3,689` chars, operator workflow visible, fail-closed `404` on `/api/v1/dev/voice-lab/status`). `pageErrors: []`, `server5xx: []`. |
| **Secret Scan & Cleanup** | **Clean** | `DIST_SECRET_COUNT=0`, `GIT_GREP_EXIT=1` (`0` hits), `NO_LINGERING_DEV_PORTS`, PG stopped gracefully (`pg_ctl stop -m fast -s -w`). |

*(Workspace note: untracked `.pgdata-r2/` and stray `maven-repo/` remain excluded from Git staging, as do LF-restored frozen benchmark JSONs.)*

---

## 6. Minimal Instructions for One Future Authorized Mobile Test *(Do Not Run Yet)*

1. Confirm in `console.vobiz.ai`: trial DID `+91******4631` outbound `+91` SIP over `16066629.sip.vobiz.ai` (`TLS 5061` + `SRTP SDES`), exact `/min` tariff, and billing pulse.
2. Edit `%LOCALAPPDATA%\Northstar\voice-pilot.env`: set `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=ELIGIBLE`, `CALLING_PILOT_RESERVATION_INR=8.00`, `CALLING_PILOT_BUDGET_LIMIT_INR=8.00`, `CALLING_PROVIDER=LIVE`, `CALLING_DISPATCH_MODE=LIVE`, `CALLING_TELEPHONY_ENABLED=true`, `CALLING_PSTN_PILOT_MODE=true` (keep `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`, `CALLING_PILOT_MAX_ATTEMPTS=1`).
3. Confirm readiness: `.\scripts\telephony-ops.ps1 -Action preflight` must report `Overall Status : READY_FOR_AUTHORIZED_PILOT` (`0` blockers).
4. Start isolated pilot runtime: `.\scripts\telephony-ops.ps1 -Action start-pilot -AuthorizeSinglePilotCall` (reads primary checkout credentials securely without copying files).
5. Trigger **one** `ADMIN`-authenticated `POST /api/v1/dev/pstn-pilot/sessions` call (`+91******1199`, `confirmConsentingDeveloperDestination=true`, `maxDurationSeconds=90`, `reservationInr=8.00`). Observe that any confirmation/cancellation proposal is saved under `reviewRecord` as `REQUIRES_HUMAN_REVIEW / SUPERVISED_PILOT_REVIEW_ONLY` with zero canonical mutations.
6. End call / inspect diagnostics: call `POST /api/v1/dev/pstn-pilot/sessions/{sessionId}/terminate` or inspect `pstn-pilot-guard.sqlite`.

## 7. Emergency Stop & Recovery Procedure

- **Immediate halt (UI/API):** `POST /api/v1/dev/pstn-pilot/emergency-shutdown` (propagates to gateway `/v1/dev/pstn-pilot/emergency-stop`, which now auto-looks up `room_name` in `pstn_pilot_attempts` and deletes the LiveKit room).
- **Immediate halt (CLI):** `.\scripts\telephony-ops.ps1 -Action emergency-shutdown` (kills pilot worker/gateway PID trees and sets `emergency_shutdown=1` in isolated `pstn-pilot-guard.sqlite`; leaves `live-budget-guard.sqlite` untouched).
- **Return to safe local defaults:** `.\scripts\telephony-ops.ps1 -Action return-local` and reset `%LOCALAPPDATA%\Northstar\voice-pilot.env` to `CALLING_PROVIDER=SANDBOX`, `CALLING_DISPATCH_MODE=DRY_RUN`, `CALLING_TELEPHONY_ENABLED=false`, `CALLING_PSTN_PILOT_MODE=false`, `CALLING_PILOT_BUDGET_LIMIT_INR=0`.
