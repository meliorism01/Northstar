# NORTHSTAR — Phase 4D.1: Production Telephony Preflight, Runtime Restoration & Controlled PSTN Pilot Readiness Report

**Date:** 22 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-pstn-pilot-readiness`  
**Verified Baseline:** `ee737dbc75e0e365a02f4b7f99cafc0b9b025713` (Phase 4C handover `ee737db` / implementation `e3840cf26e47e024cdd722770f43c94ec56d4689`)  
**Runtime Safety Posture:** `CALLING_PROVIDER=SANDBOX` · `CALLING_DISPATCH_MODE=DRY_RUN` · `CALLING_TELEPHONY_ENABLED=false` (`TELEPHONY_DISABLED`) · `CALLING_PSTN_PILOT_MODE=false` · `VOICE_PROVIDER_PROFILE=SARVAM_ONLY` · `CALLING_PILOT_BUDGET_LIMIT_INR=0`  
**Paid API Inference & Real Telephone Calls Placed in Phase 4D.1:** **`0`** (`INR 0.00` new spend; `live-budget-guard.sqlite` untouched at `1/1` attempt / `INR 0.877787`; `pstn-pilot-guard.sqlite` absent)  
**Gate Verdict:** **`BLOCKED — SPECIFIC CORRECTIVE ACTION REQUIRED`** *(local runtime and all engineered software gates are verified green, but Vobiz trial domestic outbound PSTN eligibility remains `UNVERIFIED`, configured `CALLING_PILOT_BUDGET_LIMIT_INR=0`, and default `INR 4.00` reservation under-covers `90 s` GST-inclusive exposure)*

---

## 1. Current Git State and Checkpoints

- **Repository:** `C:\Users\kanav\OneDrive\Desktop\Northstar-v2`
- **Resumed Verified Commit Chain:**
  - `ee737dbc75e0e365a02f4b7f99cafc0b9b025713` — `docs(handover): record Phase 4C verified hybrid conversational intelligence checkpoint`
  - `e3840cf26e47e024cdd722770f43c94ec56d4689` — `feat(calling): implement Phase 4C OpenAI hybrid conversational intelligence and benchmark v2`
  - `d5977295b6bb2491dbc354d8402c96e20b23f001` — `docs(handover): record Phase 4B.2 verified cloud preflight and hardening checkpoint`
  - `7d6a95e1741eb8d15a7be86a20fad5099064f436` — `feat(calling): implement Phase 4B.1 telephony integration and controlled PSTN pilot readiness`
- **Active Feature Branch:** `feat/calling-pstn-pilot-readiness` (created cleanly from `ee737db`; Phase 4D.1 implementation checkpoint `8a5d1635b95b01f6d2a8dca90c09d3e6ce542ad0`; no remote push performed).
- **Preserved Workspace Work:** All existing untracked baseline/audit reports (`docs/LOCAL_DEVELOPMENT_BASELINE_REPORT.md` and `13` files under `docs/audit/`), local `.env` files, `.pgdata/phase0`, and historical SQLite ledger (`voice-service/.data/live-budget-guard.sqlite`) were preserved intact.

---

## 2. Verified Runtime Health

Restored the complete 7-service local environment after reboot, verified Flyway (`15/15` migrations through `V15`, `flyway_schema_history` `installed_rank = 15` validated cleanly against `PostgreSQL 18.7`) and Hibernate `6.6.8.Final` schema validation, confirmed zero unintended active dispatches or sessions (`call_dispatches` & `call_sessions` `max(updated_at)` unchanged since `2026-12-20 16:42+05:30`), and verified continuous stability across **`102` seconds (`T0 06:22:30Z` -> `T2 06:24:12Z`)** with identical single-process PID ownership per port (and refreshed Spring Boot `:8080` cleanly on the repackaged JAR afterward):

| Service | Port | Owner / State | Verification Summary |
|---|---|---|---|
| **Isolated PostgreSQL `18.7`** | `5433` | `postgres` (`1` PID) | `northstar_phase0` (`180007`), `ordexa_test_db` clean |
| **Spring Boot (`OrdexaApplication`)** | `8080` | `java` (`1` PID) | `actuator/health = UP`, `SANDBOX` / `DRY_RUN`, Flyway `V1`–`V15` + Hibernate `validate` |
| **React / Vite (`ordexa-frontend`)** | `5173` | `node` (`1` PID) | Listening, strict loopback `127.0.0.1` |
| **CPU PaddleOCR Service** | `8091` | `python` (`1` PID) | `PP-OCRv5_mobile_det+en_PP-OCRv5_mobile_rec`, `/health = UP` |
| **Node.js `v24.19.0` Voice Gateway** | `3104` | `node` (`1` PID) | `DRY_RUN`, `TELEPHONY_DISABLED`, `pstnPilotMode=false`, `SARVAM_ONLY` |
| **Local LiveKit SFU (`v1.14.1`)** | `7880` | `livekit-server` (`1` PID) | Loopback WebRTC SFU listening |
| **Local LiveKit Worker (`@livekit/agents@1.2.6`)** | `8081` | `node` (`1` PID) | `GET / = 200 UP`, `LOCAL_WEBRTC_FAKE_PROVIDERS`, `SARVAM_ONLY` |
| **Cloud PSTN Pilot Worker / Gateway** | — | **STOPPED** | `PilotGatewayRunning=false`, `PilotWorkerRunning=false` |
| **AI Qwen3-VL Service** | `8092` | **STOPPED** | Left offline (outside voice loop; workstation CPU FP32 RAM constraint) |

*(An unrelated pre-existing OS PostgreSQL instance on port `5432` was left untouched.)*

---

## 3. Architecture and Execution-Path Findings

Traced the complete PSTN call execution flow stage-by-stage across [PstnPilotController.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/pilot/PstnPilotController.java), [PstnPilotService.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/pilot/PstnPilotService.java), [DispatchCoordinator.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/DispatchCoordinator.java), [CallingWebhookController.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/controller/CallingWebhookController.java), [server.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/server.js), [sip-lifecycle.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/sip-lifecycle.js), [livekit-worker.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/livekit-worker.js), and [agent.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/profiles/northstar-cod-verify/agent.js):

1. **Ingress & Authorization:** `PstnPilotController` requires `ADMIN` RBAC and delegates to `PstnPilotService.admitPilotCall`, which rejects `prod`/`production` profiles, enforces consenting-destination boolean, validates exact 1-number `+91[6-9]\d{9}` allowlist, enforces merchant DND quiet-hours and permanent/provisional opt-outs, bounds duration `<= 90 s`, blocks concurrent calls (`1/1`) and redials (`consumedAttempts >= 1`), and enforces `budgetLimitInr > 0` + reservation coverage (`403` currently while `budgetLimitInr = 0`). General merchant calling dispatches are cancelled (`PSTN_PILOT_MODE_BLOCKS_GENERAL_DISPATCH`) in `DispatchCoordinator` whenever pilot mode is active.
2. **Gateway Pre-Dial & Origination:** `liveKitProvider.originate` validates `resolveOutboundTelephonyPlan`, executes `verifyRemoteTrunkPreDial` (`listSipOutboundTrunk`: trunk existence, `*.vobiz.ai` domain match, `fromNumber` association, `destinationCountry === "in"`), creates signed `AgentDispatchClient` metadata (`pilotSession=true`, `transport=SIP_PSTN`, `sipTrunkId`), enforces pre-SIP deadline expiration cleanup, and invokes `sipClient.createSipParticipant(..., { playDialtone: false, ringingTimeout: 20, maxCallDuration: 90, waitUntilAnswered: false })`.
3. **Worker Ringing -> Answer -> Media -> Greeting -> Cleanup:** `awaitSipSessionReadiness` holds before speaking while `sip.callStatus` is `'dialing'` / `'ringing'` / `'automation'`, while `shouldSuppressAudioFrame` and `onUserTurnCompleted` suppress 100% of carrier early-media / caller-tune audio prior to `sip.callStatus === 'active'`. Only after answer + verified unmuted subscribed inbound RTP audio (`hasSubscribedInboundAudio`, detecting one-way audio) + `80 ms` settle does `greetingGate.claim()` speak the greeting once.
4. **Safety Invariants Verified (Simulated / Harness + Local WebRTC):**
   - Zero speech during dialing/ringing and zero early-media intent leakage (`phase4b1-telephony-and-pilot.test.js`).
   - Exact single greeting (`createSingleGreetingGate`) despite duplicate `participantAttributesChanged` events.
   - Barge-in speech stop measured at `0.855 ms` in local WebRTC (`real-webrtc-livekit.test.js`).
   - Handset declines (`USER_REJECTED`, SIP `486`/`603`), `NO_ANSWER`, SIP `401`/`402`/`403`/`404`/`407`/`410`/`488`/`503`, and one-way audio map strictly to `BUSY`/`NO_ANSWER`/`INVALID_NUMBER`/`CALL_FAILED`/`UNCERTAIN` — **never** auto-cancelling orders.
   - Emergency shutdown aborts active/ambiguous Spring Boot pilot state, propagates signed `/v1/dev/pstn-pilot/emergency-stop` with `roomName` to delete the LiveKit Cloud room, and persists `emergency_shutdown = 1` in `pstn-pilot-guard.sqlite`.

---

## 4. Provider Readiness Matrix

| Layer | Provider / Model | Mode / Configuration | Verification Status |
|---|---|---|---|
| **VAD** | Silero ONNX (`@livekit/agents-plugin-silero@1.2.6`) | `8 kHz`, `minSilenceDuration=0.32s` (live) | **VERIFIED LOCALLY** |
| **STT** | Sarvam `saaras:v4` (`mode=codemix`, `hi-IN`/`en-IN`) | `SARVAM_ONLY` default; WS v4 adapter | **IMPLEMENTED (0 paid calls in 4D.1)** |
| **Dialogue & Intent** | NORTHSTAR Level-1 + `CallingIntentPolicy` | Deterministic fast path (`< 1 ms`) | **VERIFIED (`1,080` & `560` benchmarks)** |
| **Optional Hybrid LLM** | OpenAI `gpt-6-luna` | Disabled (`VOICE_PROVIDER_PROFILE=SARVAM_ONLY`) | **UNVERIFIED (Billing inactive)** |
| **TTS** | Sarvam `bulbul:v4-flash` (`simran_enhi_customer`) | `24 kHz` WS + spoken normalization | **IMPLEMENTED (0 paid calls in 4D.1)** |
| **Cloud Control Plane** | LiveKit Cloud (`northstar-btww10fa.livekit.cloud`) | Project data region `"us"`, BYOC SIP | **AUTHENTICATED (READ-ONLY)** |
| **SIP Carrier / PSTN** | Vobiz (`16066629.sip.vobiz.ai`) | Trial number `+91******4631`, TLS + SRTP | **`PROVIDER_ELIGIBILITY_UNVERIFIED`** |

---

## 5. Authentication and Configuration Verification

Audited `.gitignore`, NTFS ACLs (`icacls`), secret reuse, and read-only preflight variable readiness across `server/.env`, `voice-service/.env`, `server/target/phase0/voice-lab.env`, `%LOCALAPPDATA%\Northstar\voice-pilot.env`, and `%LOCALAPPDATA%\Northstar\openai-hybrid.env` (`0` credential values exposed):

- **Private Config Isolation & ACLs:** `%LOCALAPPDATA%\Northstar\voice-pilot.env` and `%LOCALAPPDATA%\Northstar\openai-hybrid.env` reside outside OneDrive with NTFS permissions restricted strictly to `NT AUTHORITY\SYSTEM`, `BUILTIN\Administrators`, and `KANAV-PC18\kanav` (no `Users` or `Everyone` ACLs). Local `.env` files (`server/.env`, `voice-service/.env`, `server/target/phase0/voice-lab.env`, `.data/*.sqlite`) are verified gitignored by `.gitignore`.
- **Reused Keys:** `SARVAM_API_KEY`, `CALLING_WEBHOOK_SECRET`, and `CALLING_EVIDENCE_SECRET` are valid (`present=true valid=true`) and automatically reused without duplication.
- **Pilot Variables Verified Valid (`9/9`):** `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_SIP_TRUNK_ID_VOBIZ`, `CALLING_SIP_CALLER_ID` (`+91******4631`), `CALLING_PROVISIONED_CALLER_IDS`, `CALLING_PILOT_ALLOWLIST_E164` (`+91******1199`), `VOBIZ_SIP_DOMAIN` (`16066629.sip.vobiz.ai`), and `SARVAM_API_KEY`.
- **Environment Separation:** Browser Voice Lab uses `ws://127.0.0.1:7880` (`LOCAL_VOICE_LAB`), while `CALLING_PROVIDER=SANDBOX`, `CALLING_DISPATCH_MODE=DRY_RUN`, `CALLING_TELEPHONY_ENABLED=false`, `CALLING_PSTN_PILOT_MODE=false`, `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`, and `CALLING_PILOT_BUDGET_LIMIT_INR=0` remain locked. `SARVAM_ONLY` requires zero OpenAI keys.

---

## 6. SIP Trunk Verification

Executed `.\scripts\telephony-ops.ps1 -Action validate-pilot-config` and `.\scripts\telephony-ops.ps1 -Action preflight` (`2026-12-22T06:57:30.283Z`, `Calls Placed: 0`, exit `0`):

- **LiveKit Cloud Project Auth:** Authenticated (`video.roomList=true`, `sip.admin=true`), `activeRoomsTotal=0`, `activePilotRooms=0`, DNS resolution `true` for both `northstar-btww10fa.livekit.cloud` and `16066629.sip.vobiz.ai`.
- **Discovered Outbound SIP Trunk:** `Northstar-Vobiz-Outbound` (`projectOutboundTrunkCount=1`), `trunkIdMatched=true`, `sipDomainHost="16066629.sip.vobiz.ai"`, `callerIdAssociatedOnTrunk=true` (`+91******4631`), `authUsernamePresent=true`.
- **Transport, Encryption & Routing:** `transport=SIP_TRANSPORT_TLS` (`tlsSignalingConfigured=true`) and `srtpEncryption=SIP_MEDIA_ENCRYPT_REQUIRE` with `destinationCountry="in"`. Official Vobiz SIP documentation (`vobiz.ai`) confirms Vobiz supports TLS signaling on port `5061` with `*.sip.vobiz.ai` and dynamically negotiates SRTP SDES (`AES_CM_128_HMAC_SHA1_80`) matching the client SDP offer — however, live SIP `INVITE` TLS/SRTP handshake against Vobiz SBC remains **UNVERIFIED** (`SRTP_REQUIRED_CARRIER_COMPATIBILITY_CHECK`: if mismatched, calls will fail with SIP `488 Not Acceptable Here`).
- **US Region Pinning & Fallback Analysis:** LiveKit official documentation clarifies that `destination_country="in"` requests an India SIP edge, but with project data region `"us"` (`hardRegionPinGuaranteed=false`), LiveKit can fall back to nearby regions if the preferred POP is unavailable (unless strict region pinning blocks fallback entirely). Vobiz SBC IP/region acceptance and live SIP/RTP RTT remain **UNVERIFIED**.

---

## 7. Vobiz Trial and KYC Eligibility Evidence

- **Observed Account State:** `VOBIZ_KYC_STATUS=VERIFIED` (user-completed KYC), `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED`, historical trial balance `~INR 25`, active trial DID `+91******4631`, and LiveKit outbound trunk metadata `vobizRemoteDigestAuthVerified=false`.
- **Official Vobiz Documentation Findings (`vobiz.ai`):**
  1. New Vobiz trial accounts receive starter credit (e.g., `₹25`) and restrict trial numbers from inbound configuration; outbound domestic calling and specialized Indian series (`140`/`160`/`92`) require completed hosted KYC / TRAI-DLT binding and account-level outbound activation.
  2. India outbound SIP termination rates are **quote-on-request** (`vobiz.ai`) rather than fixed public tariffs; `INR 0.42/min` in NORTHSTAR's rate card is an **assumed public AI voice reference estimate** pending direct console tariff confirmation.
  3. **LiveKit Trunk Discovery Does Not Prove Carrier Eligibility:** Listing `Northstar-Vobiz-Outbound` proves LiveKit Cloud metadata only; it cannot verify Vobiz SIP digest credentials, wallet solvency, carrier CLI acceptance, or Indian PSTN termination permissions without placing a call or confirming inside the Vobiz Console.
- **Required User Confirmation With Vobiz:** Log into `console.vobiz.ai` and confirm explicitly that (a) trial/KYC account permits outbound SIP calls to Indian `+91` mobile numbers on trunk `16066629.sip.vobiz.ai` using caller ID `+91******4631`, (b) Vobiz trunk TLS (`5061`) + SRTP (`SDES`) matches `SIP_MEDIA_ENCRYPT_REQUIRE`, and (c) verify exact `/min` tariff, billing pulse (`1s` vs `60s`), and whether ringing incurs charges.

---

## 8. Defects Discovered and Corrected

All five discovered defects followed reproducing failing test -> root-cause isolation -> minimal fix -> targeted & full regression verification:

| # | Severity | Location | Root Cause | Fix & Verified Regression Evidence |
|---|---|---|---|---|
| **1** | **High** | [livekit-vobiz-preflight.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/scripts/livekit-vobiz-preflight.mjs) | Calling `process.exit(exitCode)` forced immediate Node.js `v24.19.0` exit while TLS/async handles from LiveKit Cloud RPCs were closing, crashing Windows libuv with `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` (`exit -1073740791`). | Replaced with `process.exitCode = exitCode` so async handles drain naturally. Verified live `telephony-ops.ps1 -Action preflight` now exits **`0`** plus new regression in [phase4b2-cloud-preflight-and-hardening.test.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/test/phase4b2-cloud-preflight-and-hardening.test.js). |
| **2** | **Critical** | [telephony-ops.ps1](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/scripts/telephony-ops.ps1) | `-Action start-pilot` stopped Voice Lab (`:7880`/`:8081`) and started `pilot-worker`, **never stopping** the local `DRY_RUN` gateway on `:3104` and **never starting** `pilot-gateway` (`src/server.js`) into `$pilotGatewayPidFile` — leaving Spring Boot talking to a `DRY_RUN` local gateway on pilot activation. | Updated `start-pilot` to stop existing `:3104` gateway cleanly, start isolated `AUTHORIZED_PSTN_PILOT` `src/server.js` (verifying `pstnPilotMode === true` before starting worker + rollback on failure), and expose `PilotGatewayRunning` in `Get-StackHealth`. Verified `Parser::ParseFile` (`0` errors). |
| **3** | **Critical** | [PstnPilotService.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/pilot/PstnPilotService.java) | `forwardPilotOriginateToGateway` ran before `consumedAttempts++` / `currentSession` assignment. On HTTP `503` (`AMBIGUOUS_PILOT_ORIGINATION`) or post-connect socket reset/timeout after gateway started dialing, Spring Boot left `consumedAttempts = 0` and `currentSession = null`, permitting forbidden retries and blinding emergency stop. | Separated clean pre-dial rejections (`preDialReleased=true` / `4xx != 408` / `ConnectException`) from ambiguous post-connect/503/timeout failures; ambiguous failures now record `consumedAttempts = 1` + `AMBIGUOUS_ORIGINATION` session room (`triggerEmergencyShutdown` aborts it too). Verified in [CallingPhase4B2CloudPilotWebhookTest.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/test/java/com/ordexa/calling/CallingPhase4B2CloudPilotWebhookTest.java) (`99.75%` line / `90.24%` branch JaCoCo). |
| **4** | **High** | [livekit-worker.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/livekit-worker.js) | `usageTracker.addTelephonySeconds()` was never invoked in `livekit-worker.js`, causing `telephonySeconds` & `telephonyInr` to settle as `0` for answered `SIP_PSTN` sessions. | Tracked `sipAnsweredAtMs` on SIP answer (`participantAttributesChanged` + `awaitSipSessionReadiness`) and flushed `addTelephonySeconds()` in `cleanupResources()` prior to SQLite settlement. Verified in [phase4b1-telephony-and-pilot.test.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/test/phase4b1-telephony-and-pilot.test.js). |
| **5** | **Medium** | [intent-recognizer.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/intent-recognizer.js) | `"Kal tak aa jayega kya?"` missed `DELIVERY_Q_PATTERN` (did not match `tak` or `aa jayega`), hitting trailing `?` -> `CONTRADICTORY_INTENT` and aborting the call instead of answering delivery policy. | Extended Hinglish & Devanagari `DELIVERY_Q_PATTERN` (`kal/parso + tak + aa jayega/pahunch/mil`) without altering `CONDITIONAL_PATTERN` (`"Kal tak aa jaye toh bhej dena"`) or `NEGATED_CONFIRM_PATTERN` (`"Kal tak ruk jao"`). Verified in [dialogue-state-and-intent.test.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/test/dialogue-state-and-intent.test.js). |

---

## 9. Audio and Conversational Readiness

### A. Evaluation of All 14 Section 7 Utterances (`SARVAM_ONLY`, Post-Fix Probe)
Verified against `PILOT-ORD-472951` (`Rohan Verma`, `Kaveri Crafts`, `Handwoven Cotton Kurta Set`, `INR 1,499` -> TTS `"1,499 रुपये"`):

| # | Utterance | Pre-Verification Behavior | Post-Verification (`BACKEND_VERIFIED`) Behavior |
|---|---|---|---|
| 1 | `"Haan ji boliye."` | `CLARIFY_IDENTITY` (asks full name + ref) | `CLARIFY_INTENT` (safely prompts explicit decision) |
| 2 | `"Main Rohan bol raha hoon."` | `CLARIFY_IDENTITY` (rejects partial name) | `CLARIFY_INTENT` |
| 3 | `"Kaunsa order?"` | `PRE_VERIFY_CALLER_INFO` (zero detail leak) | `ANSWER_ORDER_DETAIL` (`Kaveri Crafts`, `1,499 रुपये`, resumes COD ask) |
| 4 | `"Kitne ka tha?"` | `PRE_VERIFY_CALLER_INFO` (zero detail leak) | `ANSWER_ORDER_DETAIL` (`1,499 रुपये`, resumes COD ask) |
| 5 | `"Kal tak aa jayega kya?"` | `CLARIFY_IDENTITY` (safe) | **`ANSWER_DELIVERY`** (states cannot promise fixed date, resumes COD ask) |
| 6 | `"Kal tak aa jaye toh bhej dena."` | `CLARIFY_IDENTITY` (safe) | `CLARIFY_CONDITIONAL` (never confirms conditionally) |
| 7 | `"Nahi nahi, cancel mat karna."` | `CLARIFY_IDENTITY` (safe) | `CLARIFY_NEGATED_CANCEL` (reassures zero cancel, asks explicit confirm/review) |
| 8 | `"Haan, order confirm hai."` | `CLARIFY_IDENTITY` (never confirms pre-verify) | `EXPLICIT_CONFIRMATION` -> `CONFIRMED` (`APPLIED`) |
| 9 | `"Abhi paise nahi hain."` | `WRONG_RECIPIENT` (opposing claim safety) | `EXPLICIT_CANCELLATION` -> `CANCELLATION_REQUESTED` (`REVIEW`, no auto-cancel) |
| 10 | `"Shaam ko phone karna."` | `CALLBACK_REQUESTED (EVENING)` (`REVIEW`) | `CALLBACK_REQUESTED (EVENING)` (`REVIEW`) |
| 11 | `"Address change karwana hai."` | `ADDRESS_CHANGE_REQUESTED` (`REVIEW`) | `ADDRESS_CHANGE_REQUESTED` (`REVIEW`) |
| 12 | `"Main uska bhai bol raha hoon."` | `WRONG_RECIPIENT` (`REVIEW`) | `WRONG_RECIPIENT` (`REVIEW`) |
| 13 | `"Mujhe dobara call mat karna."` | `OPT_OUT` -> `HUMAN_ESCALATION` (`OPT_OUT`) | `OPT_OUT` -> `HUMAN_ESCALATION` (`OPT_OUT` suppression) |
| 14 | `"Ek minute rukna."` | `CLARIFY_IDENTITY` (bounded) | `CLARIFY_INTENT` (keeps call open cleanly without cancelling/confirming) |

### B. Customer Verification Friction Assessment (`PILOT-ORD-472951`)
Currently both [spoken-reference.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/spoken-reference.js) and [SpokenReferenceNormalizer.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/SpokenReferenceNormalizer.java) require the buyer's exact full name (`Rohan Verma`) **plus** the complete alphanumeric reference (`PILOT-ORD-472951`, supporting `"pilot order four seven two nine five one"`). Saying only `"Main Rohan bol raha hoon"` or `"order 472951"` is rejected (`verified=false`).  
- **Safer Alternatives & Trade-Offs (Documented Only — Verification Not Weakened):**
  - *Full Name + Full Order Reference (Current):* Strongest PII privacy guarantee (1 in 1M+ digit+prefix entropy, zero unauthorized disclosure) at higher caller friction on long `PILOT-ORD-...` IDs.
  - *Full Name + Delivery Pincode / Last-4 Order Digits:* Lower caller friction on voice calls; slightly higher brute-force surface (`10^4`) if full name is leaked alongside local address. Should only be considered with explicit product/security sign-off and rate-limited retries (`<= 2`).

---

## 10. Latency Measurements and Limitations

- **Deterministic Intent Classifier (`recognizeFastPathIntent`, 14 Section 7 utterances, Node v24):**
  - **Cold (`n = 14`, JIT/regex compile):** `P50 = 0.275 ms`, `P95 = 177.103 ms`, `P99 = 177.103 ms`
  - **Warm (`n = 700` across 50 rounds):** **`P50 = 0.063 ms`**, **`P95 = 0.278 ms`**, **`P99 = 0.647 ms`** (well below `< 10 ms` target)
- **Measured Real Local Bidirectional WebRTC (`real-webrtc-livekit.test.js` -> local LiveKit SFU `v1.14.1` + Silero VAD + Edge headless):**
  - Transport: `358` RTP packets received (`75,393` B), `0` lost, `0.001` jitter, peak output energy `0.16091`, `12.88 s` playback progressed.
  - `sttFinalLatencyMs` (`n=3`): `P50 = 3.317 ms`, `P95 = 3.558 ms`, `P99 = 3.558 ms` *(simulated local STT)*
  - `intentClassificationMs` (`n=3`): `P50 = 4.864 ms`, `P95 = 5.495 ms`, `P99 = 5.495 ms`
  - `ttsFirstFrameMs` (`n=3`): `P50 = 16.67 ms`, `P95 = 44.924 ms`, `P99 = 44.924 ms` *(simulated local TTS)*
  - `audibleResponseLatencyMs` (`n=2`): `P50 = 22.299 ms`, `P95 = 49.981 ms` (`firstTurn`), `P99 = 49.981 ms`
  - `interruptionStopLatencyMs` (`n=1`): **`0.855 ms`** (`< 200 ms` target)
  - `backendContextAckMs` (`n=1`): `34.352 ms`; `backendOutcomeAckMs` (`n=1`): `7.986 ms`
  - **Playwright Live Browser Stage B (`verify-phase4d1-e2e.mjs`):** `50` packets, energy `0.1569`, played `1.02 s` cleanly with `0` console/page errors.
- **Explicit Limitation:** Live Sarvam `saaras:v4`/`bulbul:v4-flash` cloud RTT, LiveKit US-to-India cross-region media setup delay, carrier PDD (post-dial delay), and PSTN E2E P50 `< 800 ms` / P95 `< 1,500 ms` remain **UNVERIFIED** until an explicitly authorized single-call pilot executes.

---

## 11. Updated Cost Calculations

### Verified vs Assumed Rates (`USD/INR = 85.50`, `18%` Indian GST, `2026-12-22`)
- **Sarvam Streaming STT (`saaras:v4` Pay-as-you-go — Verified Published):** `INR 0.49 / min` (billed per second = `INR 0.008167 / sec`).
- **Sarvam Streaming TTS (`bulbul:v4-flash` Pay-as-you-go — Verified Published):** `INR 2.00 / 1,000 chars` (`INR 0.0020 / char`).
- **LiveKit Cloud Telephony + Agent Media (Official Docs `livekit.io/pricing`):**
  - *Build Tier ($0/mo):* `1,000` Agent Session mins + `1,000` 3rd-party BYOC SIP mins included (`INR 0.00` while inside free tier).
  - *Paid Overage (`Ship $50/mo` / `Scale $500/mo`):* Agent Session `$0.01/min` + BYOC SIP `$0.004/min` (`$0.014/min` = `INR 1.197/min`; 10s minimum, 1s increments thereafter). Historical model uses `INR 0.87/min` (`~$0.01/min`).
- **Vobiz Outbound SIP (`vobiz.ai` — Assumed Unverified Account Rate):** Official site quotes India termination **on request** (`INR` billing + GST invoices + per-second options). Calculations below show **Assumed `INR 0.42/min` (`1s` pulse)** vs **Conservative `INR 0.65/min` (`60s` pulse ceiling)**, DID amortization `INR 250 / 3,000 calls = INR 0.083333 / call`, and assumed unanswered rate `22%` / `72%` connected verification yield. *(Ringing assumed `INR 0.00` carrier fee unless Vobiz account specifies otherwise.)*

### Unit Economics Matrix Across Scenarios (`totalInclTaxInr` w/ `18%` GST)

| Scenario | Connected / Ring | Self-Hosted + Vobiz `0.42/m` (`1s`) Incl. GST | LiveKit Cloud (`0.87/m`) + Vobiz `0.42/m` (`1s`) Incl. GST | Conservative Max Cloud Paid (`1.197/m`) + Vobiz `0.65/m` (`60s` pulse) Incl. GST | Cost per Verified Order *(Row 2 / Row 3, Incl. GST)* |
|---|---:|---:|---:|---:|---|
| **Failed (`3 s` ring)** | `0 s / 3 s` | `0.1031` | `0.0995` | `0.1031` | `N/A` *(attempt fee)* |
| **Busy (`8 s` ring)** | `0 s / 8 s` | `0.1109` | `0.1015` | `0.1109` | `N/A` *(attempt fee)* |
| **Unanswered (`20 s` ring)** | `0 s / 20 s` | `0.1298` | `0.1062` | `0.1298` | `N/A` *(attempt fee)* |
| **`20 s` Completed** | `20 s / 10 s` | `0.7833` | `1.0901` | `1.8559` | `1.5553` / `2.6273` |
| **`30 s` Completed** | `30 s / 10 s` | `0.9739` | `1.4400` | `2.1994` | `2.0413` / `3.1043` |
| **`45 s` Completed** | `45 s / 12 s` | `1.5463` | `2.2489` | `3.0009` | `3.1648` / `4.2175` |
| **`60 s` Completed** | `60 s / 15 s` | `2.2004` | `3.1385` | `3.8842` | `4.4003` / `5.4444` |
| **`90 s` Pilot Cap (`75 s` STT, `900` TTS chars)** | `90 s / 20 s` | `3.8616` | **`5.2717`** | `6.7708` | `7.3630` / `9.4536` |
| **`90 s` Hard Limit (`90 s` STT, `1,200` TTS chars)** | `90 s / 20 s` | `4.7141` | `6.1242` | **`7.6234`** | `8.5471` / `10.6377` |

*(Long-term `<= INR 1.00 / routine completed call` target is achievable on Self-Hosted SFU + 1s-pulse Indian SIP (`INR 0.78`–`0.97` incl. GST for `20–30 s`), whereas optional `gpt-6-luna` hybrid fallback adds only **`+INR 0.000227`** per `30 s` completed call (`INR 0.8439` excl. GST/DID).)*

---

## 12. Recommended Single-Call Budget (Under-Reservation Audit)

- **Under-Reservation Defect Quantified:** The current code/env default reservation (`CALLING_PILOT_RESERVATION_INR=4.00` in `PstnPilotService.java`, `telephony-config.js`, `server.js`, and `%LOCALAPPDATA%\Northstar\voice-pilot.env`) is **`INR 4.00`**, which **under-reserves**:
  - by **`INR 1.27`** against the modeled `90 s` pilot cap (`INR 5.2717` incl. 18% GST),
  - by **`INR 2.12`** against the full `90 s` STT + `1,200`-char TTS worker limit (`INR 6.1242` incl. GST),
  - by **`INR 3.62`** against conservative `60 s`-pulse paid cloud overage (`INR 7.6234` incl. GST).
- Additionally, `PstnPilotService.java` statically books `committedSpendInr += INR 0.95` on outcome settlement (though `consumedAttempts >= 1` independently prevents a second call).
- **Recommended Conservative Single-Call Authorization:** Keep `CALLING_PILOT_BUDGET_LIMIT_INR=0` untouched now; when authorizing the first single pilot call, set **both `CALLING_PILOT_RESERVATION_INR=8.00` and `CALLING_PILOT_BUDGET_LIMIT_INR=8.00`** (minimum `INR 6.50` only if Build-tier free minutes and `1s` Vobiz pulse are verified). Remember application reservations do not enforce a hard telecom invoice cap if a carrier bills fixed minimum charges or setup fees.

---

## 13. Complete Test and Coverage Evidence

| Suite / Check | Executed Scope | Freshly Observed Result |
|---|---|---|
| **Java Full Maven + JaCoCo Suite** | Full Phase 1–4D.1 unit + native PostgreSQL `18.7` (`:5433`) suite + `jacoco:0.8.12:report` | **`412 / 412` executed PASSED** (`413` discovered, `1` Testcontainers Docker test skipped, `0` failed) |
| **Java Calling Regression & JaCoCo** | All `24` Calling test classes (`Calling**`, `VoiceDispatchContract`, `VoiceLab*`) | **`330 / 330` PASSED** (`0` failed/skipped); `PstnPilotService` **`99.75%` (`398/399`) line / `90.24%` (`148/164`) branch**, `PstnPilotController` **`100% / 100%`**, `CallingWebhookController` **`100% / 91.89%`** |
| **Node.js `v24.19.0` Full Suite + V8 Coverage** | All `14` test files (`dialogue`, `dispatch`, `outcomes`, `phase3b`–`4c`, `real-webrtc-livekit`, `restart`, `simulator`, `worker-e2e`) w/ `--test-concurrency=1` | **`74 / 74` PASSED** (`0` failed, `0` skipped, `143.99 s`); overall **`96.07%` line / `96.36%` funcs** (`livekit-vobiz-preflight.mjs`: **`100% / 96.55%`**, `intent-recognizer.js`: **`97.60% / 92.48%`**, `cloud-preflight.js`: **`99.59% / 92.58%`**, `sip-lifecycle.js`: **`99.38% / 91.74%`**, `telephony-config.js`: **`97.55% / 92.93%`**) |
| **Multilingual Benchmark V2** | `1,080` scenarios (incl. `300` fresh ind. held-out, `0` dupes, max Jaccard `0.4444`) | **`97.69%` overall**, **`96.00%` independent held-out**, `0` false confirmations, `0` auto false cancellations, `100%` opt-out (`63/63`) |
| **Frozen Phase 4A Benchmark** | `560` preserved scenarios (SHA-256 unchanged `8e9dc295...`) | **`98.57%` overall**, `97.81%` held-out (`0` false confirmations) |
| **Frontend Vite Build** | `npm.cmd run build` (`vite v6.4.6`, `2,403` modules) | **PASSED** (`29.27 s`, `0` errors) |
| **Browser E2E + Live CPU OCR (`browser-smoke.mjs --ocr`)** | `22` stages across auth, orders, RTO V2, NBIE, CSV, Calling, real `:8091` OCR -> Java persistence, logout | **`22 / 22` PASSED** (`0` browser errors) |
| **Calling & Voice Lab Playwright E2E** | `/app/calling` + Action Queue + `/dev/voice-lab` preflight panel + masking + Stage B WebRTC (`50` pkts, `1.02 s`) + Stage C checkbox lock + API `404` | **PASSED** (`0` pageerrors, `0` console errors, `0` HTTP 5xx, zero unmasked phones) |
| **Secret & PII Scan** | All changed & untracked files scanned against env secrets & full `+91` phone numbers | **`0` credential or phone leaks** across all modified/created deliverables |

---

## 14. Emergency Shutdown Procedure

1. **Immediate Operator CLI Kill Switch (Fastest):**
   ```powershell
   cd C:\Users\kanav\OneDrive\Desktop\Northstar-v2
   .\scripts\telephony-ops.ps1 -Action emergency-shutdown
   ```
   Stops `pilot-worker` & `pilot-gateway` process trees, deletes PID lock files, and sets `emergency_shutdown = 1` in `pstn-pilot-guard.sqlite` without disturbing local Browser Voice Lab ledgers.
2. **Spring Boot / Gateway HTTP API Kill Switch (While Server Is Up):**
   Invoke `POST /api/v1/dev/pstn-pilot/emergency-stop` as `ADMIN`, which atomically locks `PstnPilotService` (`ADMITTED` & `AMBIGUOUS_ORIGINATION` -> `ABORTED_EMERGENCY_SHUTDOWN`) and forwards signed `POST /v1/dev/pstn-pilot/emergency-stop` with `roomName` to delete any active LiveKit Cloud room.
3. **Return Safely to Local Sandbox Mode:**
   ```powershell
   .\scripts\telephony-ops.ps1 -Action return-local
   ```

---

## 15. Exact First-Call Test Procedure (Only After Blockers Clear)

1. Confirm Vobiz trial outbound eligibility in `console.vobiz.ai` (`VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=ELIGIBLE` -> update `%LOCALAPPDATA%\Northstar\voice-pilot.env`) and set `CALLING_PILOT_RESERVATION_INR=8.00` + `CALLING_PILOT_BUDGET_LIMIT_INR=8.00` along with `CALLING_PROVIDER=LIVE`, `CALLING_DISPATCH_MODE=LIVE`, `CALLING_TELEPHONY_ENABLED=true`, `CALLING_PSTN_PILOT_MODE=true`.
2. Run `.\scripts\telephony-ops.ps1 -Action preflight` and verify `Overall Status : READY_FOR_AUTHORIZED_PILOT` (`0` blockers).
3. Start the isolated pilot stack explicitly: `.\scripts\telephony-ops.ps1 -Action start-pilot -AuthorizeSinglePilotCall`, and start Spring Boot with matching `ORDEXA_CALLING_PSTN_PILOT_*` bindings (`budget-limit-inr=8.00`, `default-reservation-inr=8.00`, `forward-to-gateway=true`).
4. Trigger **one** `ADMIN`-authenticated call to `POST /api/v1/dev/pstn-pilot/sessions` with `confirmConsentingDeveloperDestination=true`, the single allowlisted developer `+91` mobile (`+91******1199`), `language="hi-IN"`, `maxDurationSeconds=90`, `reservationInr=8.00`.
5. Answer the phone call, complete the synthetic conversation (Section 16), inspect `GET /api/v1/dev/pstn-pilot/readiness` and `pstn-pilot-guard.sqlite` (`1/1` used, zero canonical DB mutations), then immediately run `.\scripts\telephony-ops.ps1 -Action stop-pilot` followed by `.\scripts\telephony-ops.ps1 -Action return-local`, and restore safe locks in `voice-pilot.env`.

---

## 16. Expected Customer Conversation (Synthetic Fixture `PILOT-ORD-472951`)

- **Fixture:** Customer `Rohan Verma` · Merchant `Kaveri Crafts` · Product `Handwoven Cotton Kurta Set` · Amount `INR 1,499` (`1,499 रुपये`) · Payment `Cash on Delivery` · Reference `PILOT-ORD-472951` · Delivery Date `Unconfirmed`.
- **Expected Dialogue Flow (`hi-IN`):**
  1. **Agent (after PSTN answer + inbound RTP ready):** *"नमस्ते, मैं नॉर्थस्टार की स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। कृपया अपना पूरा नाम और ऑर्डर नंबर बताइए। ओटीपी न बताएँ।"*
  2. **Customer:** *"मेरा नाम रोहन वर्मा है, ऑर्डर पायलट डैश ओ आर डी चार सात दो नौ पाँच एक।"* *(or `"Rohan Verma PILOT-ORD-472951"`)*
  3. **Agent (backend-verified synthetic context -> grounded TTS):** *"धन्यवाद। Kaveri Crafts से Handwoven Cotton Kurta Set का आपका कैश-ऑन-डिलीवरी ऑर्डर 1,499 रुपये का है। क्या आप यह ऑर्डर कन्फर्म करना चाहते हैं?"*
  4. **Customer (optional delivery query):** *"कल तक आ जाएगा क्या?"* -> **Agent:** *"डिलीवरी समय डिस्पैच के बाद ट्रैकिंग अपडेट में मिलेगा; मैं इस कॉल पर निश्चित तारीख़ का वादा नहीं कर सकती। क्या आप यह ऑर्डर कन्फर्म करना चाहते हैं?"*
  5. **Customer (confirmation):** *"हाँ, ऑर्डर कन्फर्म है।"* -> **Agent Closing:** *"आपका ऑर्डर कन्फर्म हो गया है। धन्यवाद।"* -> Session closes with `CONFIRMED / AUTHORIZED` in-memory (`0` PostgreSQL `orders` mutations).

---

## 17. Remaining Production Blockers

1. **Vobiz Outbound Trial Eligibility Unverified (`PROVIDER_ELIGIBILITY_UNVERIFIED`):** Even with `VOBIZ_KYC_STATUS=VERIFIED`, domestic `+91` mobile termination on the trial number, Vobiz digest auth acceptance, and SIP `TLS/SRTP (5061)` handshake (`SIP_MEDIA_ENCRYPT_REQUIRE`) remain unverified against Vobiz SBC.
2. **Pilot Authorization Budget Locked at `INR 0.00` & `INR 4.00` Under-Reservation:** `CALLING_PILOT_BUDGET_LIMIT_INR=0` intentionally blocks dialing; default reservation `INR 4.00` must be raised to `INR 8.00` before `90 s` pilot authorization.
3. **US LiveKit Data Region (`"us"`):** May introduce cross-region signaling/fallback risk vs India POPs and unverified real PSTN RTT/jitter.
4. **Live Provider Media & Latency Unverified:** Live Sarvam STT/TTS + Vobiz PSTN E2E P50/P95, barge-in echo behavior, and OpenAI `gpt-6-luna` remain unverified until authorized live testing.
5. **Commercial Regulatory Gates:** Full TRAI/DLT PE/Header/CLI registration, verified per-second Vobiz contract tariff, cloud audio storage, and horizontal shared idempotency stores remain required prior to merchant production rollout.

---

## 18. Exact Actions Required From the User

1. Confirm in `console.vobiz.ai` whether your trial account + `INR 25` balance permits outbound `+91` mobile SIP calls using `+91******4631` over trunk `16066629.sip.vobiz.ai`, and confirm **TLS (`5061`) + SRTP SDES (`AES_CM_128_HMAC_SHA1_80`)** + per-second/per-minute India SIP rate & pulse (`1s` vs `60s`).
2. Explicitly authorize a conservative **`INR 8.00`** single-call pilot cap (recommended over `INR 4.00` to cover full `90 s` + GST ceiling) and decide when to transition `%LOCALAPPDATA%\Northstar\voice-pilot.env` into the single-call test following Section 15.
