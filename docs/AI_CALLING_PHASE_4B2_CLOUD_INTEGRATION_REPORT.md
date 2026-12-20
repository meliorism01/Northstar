# NORTHSTAR — Phase 4B.2 LiveKit Cloud + Vobiz Integration and PSTN Preflight Report

**Date:** 20 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-livekit-vobiz-integration`  
**Parent Handover Baseline:** `969c9b16752dd24abb1e1fba04f2912fa1642586` (`969c9b1`, Phase 4B.1 implementation `7d6a95e1741eb8d15a7be86a20fad5099064f436`)  
**Runtime Safety Posture:** `CALLING_PROVIDER=SANDBOX` · `CALLING_DISPATCH_MODE=DRY_RUN` · `CALLING_TELEPHONY_ENABLED=false` (`TELEPHONY_DISABLED`) · `CALLING_PSTN_PILOT_MODE=false` · `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`  
**Paid Inference & Telephone Calls Placed in Phase 4B.2:** **`0`** (`INR 0.00` new spend; preserved `voice-service/.data/live-budget-guard.sqlite` untouched at `INR 0.877787 / INR 5.00`, `1/1` historical Voice Lab attempt)  
**Milestone Status:** **`PHASE 4B.2 ENGINEERING COMPLETE — PROVIDER VALIDATION PENDING`** *(not production-ready until live provider validation, Vobiz KYC/outbound eligibility, billing reconciliation, and explicit pilot authorization are established)*

---

## 1. Executive Summary

Phase 4B.2 connects NORTHSTAR's existing Java 21 + Spring Boot business authority and Node.js 24 + LiveKit WebRTC/SIP voice subsystem to LiveKit Cloud and Vobiz outbound SIP infrastructure through a strictly isolated, read-only, non-billable preflight and hardened telephony runtime:

1. **Four-Profile Environment Isolation (`env-loader.js`, `voice-lab-stack.ps1`, `telephony-ops.ps1`):** Cleanly separates `LOCAL_DEV`, `LOCAL_VOICE_LAB` (`ws://127.0.0.1:7880`), `CLOUD_PREFLIGHT`, and `AUTHORIZED_PSTN_PILOT`, preparing an NTFS ACL-protected private configuration file outside OneDrive at `%LOCALAPPDATA%\Northstar\voice-pilot.env` while automatically reusing `SARVAM_API_KEY` and internal HMAC secrets without duplication or local laboratory contamination.
2. **Read-Only LiveKit Cloud + Vobiz Preflight Engine (`cloud-preflight.js`, `livekit-vobiz-preflight.mjs`):** Validates LiveKit Cloud URL structure, local HS256 JWT compatibility, DNS resolution, authenticated `RoomServiceClient.listRooms` & `SipClient.listSipOutboundTrunk` permissions (`video.roomList`, `sip.admin`), exact project trunk ownership (`ST_...`), `*.vobiz.ai` SIP domain matching, caller-ID association, observable digest-auth username presence, transport/SRTP settings, `destinationCountry = "in"` routing, US data-region fallback constraints, and 7-state readiness classification without placing calls or mutating trunks.
3. **Eight Real Integration Defects Discovered & Remediated:** Fixed pilot webhook blackholing in `CallingWebhookController`, unmapped `ordexa.calling.pstn-pilot.*` properties in `application.yml`, missing gateway/room propagation on `PstnPilotService.triggerEmergencyShutdown`, `voice-lab-stack.ps1` cloud-credential contamination, LiveKit Cloud multi-label subdomain & suffix-spoofing URL validation, WebRTC `hasSubscribedInboundAudio` `undefined !== null` false-positive one-way audio checks, SIP `407`/`410` classification & pre-dial remote trunk verification, compound `PILOT-ORD-472951` spoken-reference normalization, worker pilot budget-ledger isolation, and failed-connect Voice Lab lease cleanup.
4. **Full-Stack Verification:** Verified across **`408/408` executed Java 21 + PostgreSQL 18.7 tests**, **`65/65` Node 24 + local WebRTC tests**, the **frozen `560`-scenario multilingual benchmark (`0` false confirmations)**, **Vite production build**, **Headless Edge Playwright E2E + `22/22` OCR browser smoke stages (`0` console/page/5xx errors)**, **`> 90%` branch coverage** across all newly implemented and updated critical modules, and **`0` secret leaks** across all changed files.

---

## 2. Repository and Git State

- **Repository:** `C:\Users\kanav\OneDrive\Desktop\Northstar-v2`
- **Verified Starting Branch & Commits:** `feat/calling-telephony-integration` at handover `969c9b16752dd24abb1e1fba04f2912fa1642586` (implementation `7d6a95e1741eb8d15a7be86a20fad5099064f436`).
- **Active Feature Branch Created:** `feat/calling-livekit-vobiz-integration`
- **Preserved Untracked Workspace Artifacts:** `docs/LOCAL_DEVELOPMENT_BASELINE_REPORT.md` and `docs/audit/*` (`13` Phase 1 audit reports), plus git-ignored `server/.env`, `voice-service/.env`, `server/target/phase0/voice-lab.env`, and `voice-service/.data/live-budget-guard.sqlite` — all preserved intact with zero resets or overwrites.
- **Database Migrations:** `V1` through `V15` verified on PostgreSQL `18.7` (`127.0.0.1:5433`, `northstar_phase0` & `ordexa_test_db`) with **`0` migration file diffs** and **`0` schema drift**.

---

## 3. Existing Architecture Audit

Audited the complete environment loading chain and provider contracts across:
- **Spring Boot (`server/`):** `OrdexaApplication.java`, `application.yml`, `CallingProperties.java`, `CallingWebhookController.java`, `DispatchCoordinator.java`, `CallingIntentPolicy.java`, `CallingOutcomeAuthorization.java`, `SpokenReferenceNormalizer.java`, `PstnPilotController.java`, `PstnPilotService.java`, `VoiceLabController.java`, and `VoiceLabService.java`.
- **Node Voice Gateway & Worker (`voice-service/`):** `src/server.js`, `src/livekit-worker.js`, `profiles/northstar-cod-verify/agent.js`, `src/lib/env-loader.js`, `src/lib/telephony-config.js`, `src/lib/sip-lifecycle.js`, `src/lib/spoken-reference.js`, `src/lib/usage-cost.js`, `src/lib/voice-lab-gateway.js`, `scripts/vobiz-livekit-trunk-setup.mjs`, and installed `livekit-server-sdk@2.15.1` (`SipClient.js`, `TwirpRPC.js`, `RoomServiceClient.d.ts`, `grants.d.ts`) + `@livekit/protocol` (`livekit_sip_pb.d.ts`).
- **Launchers & Frontend:** `scripts/voice-lab-stack.ps1`, `server/target/phase0/start-service.ps1`, `server/target/phase0/stop-service.ps1`, `src/services/api/voiceLabApi.js`, and `src/pages/dev/VoiceLabPage.jsx`.

Spring Boot remains the sole business authority for all canonical state transitions, `SARVAM_ONLY` (`saaras:v4` + `bulbul:v4-flash` + local 8 kHz Silero ONNX VAD) remains operational without OpenAI/Qwen/OCR in the live voice loop, and all Phase 2A–4B.1 protections remain active.

---

## 4. Defects Discovered and Corrected

| # | Severity | Component | Defect Discovered | Engineering Fix & Regression Test |
|---|---|---|---|---|
| **1** | **Critical** | `CallingWebhookController.java` + `PstnPilotService.java` | **Pilot Webhook Blackhole:** `CallingWebhookController` checked `voiceLabService.isLabRoom("voice-lab-*")` and routed all other rooms—including `northstar-pilot-*`—to `CallingWorkflowService` against PostgreSQL `call_sessions`, where synthetic pilot sessions do not exist (causing recipient verification `/context` and outcome `/provider` to fail on any real pilot call). | Added in-memory `isPilotRoom`, `handlePilotRecipientContext`, and `handlePilotOutcomeProposal` to `PstnPilotService` and wired `Optional<PstnPilotService>` into `CallingWebhookController` (fail-closed `BINDING_MISMATCH` if disabled; zero canonical DB queries/writes). Verified in `CallingPhase4B2CloudPilotWebhookTest`. |
| **2** | **High** | `scripts/voice-lab-stack.ps1` + `env-loader.js` | **Cloud-to-Local Lab Contamination:** `voice-lab-stack.ps1` iterated over all keys in `voice-service/.env` and overwrote `voice-lab.env`, meaning any cloud `LIVEKIT_*` or `CALLING_TELEPHONY_ENABLED` entries would overwrite local `ws://127.0.0.1:7880` and corrupt `livekit-local.yaml`. | Restricted `voice-lab-stack.ps1` to `VOICE_DOTENV_AUTHORITATIVE_KEYS` (`SARVAM_*` / model / lab budget only) and implemented `buildIsolatedProfileEnv` + `LOCAL_VOICE_LAB` key blocking in `env-loader.js`. Verified in `phase4b2-cloud-preflight-and-hardening.test.js`. |
| **3** | **Critical** | `voice-service/src/lib/sip-lifecycle.js` | **False-Positive One-Way Audio Check (`undefined !== null`):** `hasSubscribedInboundAudio` checked `pub.subscribed !== false && pub.track !== null`. On real `@livekit/rtc-node` unsubscribed `RemoteTrackPublication` objects where `pub.track === undefined`, `undefined !== null` evaluated to `true`, bypassing one-way audio detection! | Updated `hasSubscribedInboundAudio` to require non-nullish `pub.track !== null && pub.track !== undefined` whenever `'track'` exists on the publication. Verified in `phase4b2-cloud-preflight-and-hardening.test.js`. |
| **4** | **High** | `voice-service/src/livekit-worker.js` + `agent.js` | **Pilot Session Blocked by Historical Voice Lab Ledger:** `dispatchMetadata` omitted `pilotSession`, and `runWorkerEntry` checked `live-budget-guard.sqlite` (`1/1` attempt already used in Phase 3C.2-R1) instead of `pstn-pilot-guard.sqlite`, which would immediately reject an authorized pilot session while touching the preserved lab ledger. | Bound `pilotSession` into signed `dispatchMetadata`/`readDispatch` (`northstar-pilot-*` only) and routed pilot sessions exclusively to `openWorkerPilotGuard` (`pstn-pilot-guard.sqlite`), proving byte-for-byte immutability of `live-budget-guard.sqlite`. |
| **5** | **High** | `spoken-reference.js` + `SpokenReferenceNormalizer.java` | **Spoken `PILOT-ORD-472951` Prefix Rejection:** `SHORT_PREFIX_TOKEN` broke whenever a second alphabetic prefix (`"ord"`) followed `"pilot"`, rejecting natural spoken ASR transcripts like `"Rohan Verma pilot ord 472951"` or `"pilot dash ord dash four seven two nine five one"`. | Added exact compound `"pilot"`/`"पायलट"` + `"ord"`/`"order"`/`"ऑर्डर"` normalization in both Node and Java with zero fuzzy matching and zero change to the 560-case benchmark. Verified in Node & Java suites. |
| **6** | **High** | `env-loader.js` + `telephony-config.js` + `livekit-worker.js` | **LiveKit Cloud URL Suffix-Spoofing / Subdomain Regex Bug & Incomplete Redaction:** `/^wss:\/\/[a-z0-9-]+\.livekit\.cloud\b/i` rejected multi-label `.india.rtc.livekit.cloud` hosts AND matched spoofed `wss://foo.livekit.cloud.attacker.example` via `\b`; worker error redaction omitted `LIVEKIT_API_SECRET`, `VOBIZ_SIP_PASSWORD`, and raw E.164 numbers. | Replaced regex with strict `new URL()` hostname label validation (`isValidLiveKitCloudUrl`) and centralized `redactSensitiveText` + `maskPhoneForDisplay`. |
| **7** | **Medium–High** | `server.js` + `sip-lifecycle.js` + `PstnPilotService.java` + `application.yml` | **Pre-Dial Trunk Checks, SIP `407` Auth, Emergency Room Teardown & Spring Env Mapping:** Missing pre-dial `listSipOutboundTrunk` validation before room creation; missing SIP `407 Proxy Auth Required` & `410 Gone` mapping; `PstnPilotService.triggerEmergencyShutdown` did not notify gateway or delete active LiveKit rooms; `application.yml` lacked `ordexa.calling.pstn-pilot.*` bindings; `TwirpRpc` used 60s default timeout and case-sensitive `ws` check; concurrency leases lacked TTL expiry. | Added pre-dial trunk/domain/caller-ID/country verification in `liveKitProvider.originate`, `8s` Twirp timeouts, case-insensitive `normalizeLiveKitHttpUrl`, SIP `407`/`410` classification, concurrency lease TTL reaping, active room teardown on emergency stop, and `application.yml` property bindings. |
| **8** | **Medium** | `src/pages/dev/VoiceLabPage.jsx` | **Stuck 90s Voice Lab Lease on WebRTC Connect Failure:** If `room.connect()` failed after `POST /dev/voice-lab/sessions`, the catch block cleared `activeSessionIdRef` without calling `stopVoiceLabSession`, locking the lab for 90s. | Added immediate best-effort `stopVoiceLabSession(failedSid)` in `startConversationInternal`'s error handler. Verified in Playwright E2E. |

---

## 5. Implementation Changes

- **Environment Isolation & Private Config:**
  - Created ACL-restricted `%LOCALAPPDATA%\Northstar\voice-pilot.env` (`C:\Users\kanav\AppData\Local\Northstar\voice-pilot.env`) outside OneDrive and updated [.gitignore](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/.gitignore).
  - Updated [env-loader.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/env-loader.js) with `VoiceEnvironmentProfile`, `buildIsolatedProfileEnv`, `isValidLiveKitCloudUrl`, `isValidLocalLiveKitUrl`, `normalizeLiveKitHttpUrl`, `maskPhoneForDisplay`, and `redactSensitiveText`.
- **Read-Only LiveKit Cloud + Vobiz Preflight:**
  - Created [cloud-preflight.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/cloud-preflight.js) and CLI [livekit-vobiz-preflight.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/scripts/livekit-vobiz-preflight.mjs) (`npm run preflight:config` and `npm run preflight:cloud` in [voice-service/package.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/package.json)).
- **Telephony Runtime & Spring Boot Hardening:**
  - Hardened [telephony-config.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/telephony-config.js), [sip-lifecycle.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/sip-lifecycle.js), [server.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/server.js), [livekit-worker.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/livekit-worker.js), [agent.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/profiles/northstar-cod-verify/agent.js), and [spoken-reference.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/spoken-reference.js).
  - Updated [CallingWebhookController.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/controller/CallingWebhookController.java), [PstnPilotService.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/pilot/PstnPilotService.java), [SpokenReferenceNormalizer.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/SpokenReferenceNormalizer.java), and [application.yml](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/resources/application.yml).
- **Developer Operations & Voice Laboratory Readiness UI:**
  - Created [scripts/telephony-ops.ps1](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/scripts/telephony-ops.ps1) and hardened [scripts/voice-lab-stack.ps1](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/scripts/voice-lab-stack.ps1).
  - Extended [voice-lab-gateway.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/voice-lab-gateway.js), [VoiceLabService.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/lab/VoiceLabService.java), [VoiceLabController.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/lab/VoiceLabController.java), [voiceLabApi.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/src/services/api/voiceLabApi.js), and [VoiceLabPage.jsx](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/src/pages/dev/VoiceLabPage.jsx) with the read-only **Cloud Telephony & Vobiz Preflight Readiness** panel.

---

## 6. Credential Readiness (Variable Names Only — Zero Values)

Audited via `scripts/telephony-ops.ps1 -Action preflight` across `%LOCALAPPDATA%\Northstar\voice-pilot.env`, `voice-service/.env`, `server/.env`, and `server/target/phase0/voice-lab.env`:

| Variable Name | Source Location | Present | Valid | Status / Notes |
|---|---|---|---|---|
| `SARVAM_API_KEY` | `voice-service/.env` (reused) | **Yes** | **Yes** | Automatically reused without duplication |
| `CALLING_WEBHOOK_SECRET` | `server/.env` (reused) | **Yes** | **Yes** | `>= 32` chars, distinct from evidence secret |
| `CALLING_EVIDENCE_SECRET` | `voice-lab.env` (reused) | **Yes** | **Yes** | `>= 32` chars, distinct from webhook secret |
| `LIVEKIT_URL` (Local Lab) | `voice-lab.env` | **Yes** | **Yes** | `ws://127.0.0.1:7880` (isolated for Browser Voice Lab) |
| `LIVEKIT_URL` (Cloud Pilot) | `%LOCALAPPDATA%\Northstar\voice-pilot.env` | **No** | **No** | Placeholder prepared & opened in IDE for manual entry |
| `LIVEKIT_API_KEY` (Cloud Pilot) | `%LOCALAPPDATA%\Northstar\voice-pilot.env` | **No** | **No** | Placeholder prepared & opened in IDE for manual entry |
| `LIVEKIT_API_SECRET` (Cloud Pilot) | `%LOCALAPPDATA%\Northstar\voice-pilot.env` | **No** | **No** | Placeholder prepared & opened in IDE for manual entry |
| `LIVEKIT_SIP_TRUNK_ID_VOBIZ` | `%LOCALAPPDATA%\Northstar\voice-pilot.env` | **No** | **No** | Placeholder prepared & opened in IDE for manual entry |
| `CALLING_SIP_CALLER_ID` | `%LOCALAPPDATA%\Northstar\voice-pilot.env` | **No** | **No** | Placeholder prepared for active Vobiz `+91` number |
| `CALLING_PROVISIONED_CALLER_IDS` | `%LOCALAPPDATA%\Northstar\voice-pilot.env` | **No** | **No** | Placeholder prepared for anti-spoofing allowlist |
| `CALLING_PILOT_ALLOWLIST_E164` | `%LOCALAPPDATA%\Northstar\voice-pilot.env` | **No** | **No** | Placeholder prepared for single consenting `+91` mobile |
| `VOBIZ_SIP_DOMAIN` | `%LOCALAPPDATA%\Northstar\voice-pilot.env` | Optional | **Yes** | Optional exact `*.vobiz.ai` domain verification hint |

---

## 7. LiveKit Cloud Authentication Evidence

- **Offline / Mocked SDK Verification:** Executed real `livekit-server-sdk@2.15.1` `AccessToken` HS256 JWT minting, `TwirpRpc` request serialization, and mocked authenticated `RoomServiceClient.listRooms` / `SipClient.listSipOutboundTrunk` checks across all success, `401 unauthenticated`, `403 permission_denied` (`video.roomList` & `sip.admin`), DNS `ENOTFOUND`, and `TimeoutError` branches (`phase4b2-cloud-preflight-and-hardening.test.js`).
- **Live Cloud Preflight Execution Status:** `scripts/telephony-ops.ps1 -Action preflight` executed cleanly (`2026-12-20T08:08:46.029Z`, `Calls Placed: 0`) and reported `Overall Status: BLOCKED` solely because the manual placeholders in `%LOCALAPPDATA%\Northstar\voice-pilot.env` have not yet been populated by the user (`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_SIP_TRUNK_ID_VOBIZ`, `CALLING_SIP_CALLER_ID`). As soon as the user saves those values in `voice-pilot.env` and runs `powershell -File scripts/telephony-ops.ps1 -Action preflight`, live read-only cloud authentication executes immediately.

---

## 8. SIP Trunk Configuration Evidence

- **SDK Contract Verified Against `livekit-server-sdk@2.15.1` & `@livekit/protocol`:**
  - `SipClient.listSipOutboundTrunk()` invokes Twirp `POST /twirp/livekit.SIP/ListSIPOutboundTrunk` with JWT grant `sip: { admin: true }` and deserializes `SIPOutboundTrunkInfo` (`sipTrunkId`, `name`, `address`, `destinationCountry`, `transport`, `numbers`, `authUsername`, `mediaEncryption`, `media.encryption`).
  - Zero trunk-creation or trunk-mutation calls exist in `cloud-preflight.js` or `livekit-vobiz-preflight.mjs`; `vobiz-livekit-trunk-setup.mjs --apply` was **never** executed.
  - Pre-dial remote trunk verification in `liveKitProvider.originate()` (`server.js`) confirms trunk existence, `*.vobiz.ai` domain match, caller-ID membership in `trunk.numbers`, and `destinationCountry === "in"` **before** creating any room or SIP participant.

---

## 9. Vobiz Trial and KYC Eligibility Status

- **Current Status:** `VOBIZ_KYC_STATUS=UNVERIFIED` · `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED` (`Provider Eligibility: PROVIDER_ELIGIBILITY_UNVERIFIED`).
- **Engineering Enforcement:** Per Section 3 & Section 6 requirements, NORTHSTAR **never** infers Vobiz account eligibility or SIP digest acceptance from LiveKit Cloud's trunk metadata:
  - Even after LiveKit Cloud authenticates and discovers `LIVEKIT_SIP_TRUNK_ID_VOBIZ`, `runLiveKitVobizPreflight` caps `overallStatus` at `PROVIDER_ELIGIBILITY_UNVERIFIED` (and blocks `telephony-ops.ps1 -Action start-pilot`) until the user verifies in the Vobiz console that the previous DigiLocker KYC rejection is resolved (`VOBIZ_KYC_STATUS=VERIFIED`) and that the Indian trial number + `INR 25` trial balance are permitted to originate real domestic `+91` SIP calls (`VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=ELIGIBLE`).

---

## 10. India Routing and Fallback Assessment

- **Destination Country Pinning:** Both NORTHSTAR's local configuration (`CALLING_SIP_DESTINATION_COUNTRY=in`), `resolveOutboundTelephonyPlan` (`destinationCountry: 'in'`), and `cloud-preflight.js` (`trunk.destinationCountry === 'in'`) strictly require ISO 3166-1 alpha-2 `"in"`. Any other country value fails closed (`INVALID_TRUNK_INDIA_ROUTING` / `INVALID_TRUNK_COUNTRY_ROUTING`).
- **LiveKit Project Data Region (`us`) Assessment:**
  1. The user's LiveKit Cloud project data region is **United States (`LIVEKIT_CLOUD_DATA_REGION=us`)**.
  2. In LiveKit Cloud, `destination_country = "in"` on an outbound SIP trunk requests regional SIP edge selection near India (`ap-south` / Mumbai POP) for carrier SIP/RTP legs; **however**, LiveKit Cloud does **not** provide a hard no-fallback guarantee if regional edge capacity is unavailable (`hardRegionPinGuaranteed: false`, `crossRegionFallbackPossible: true`).
  3. **Operational Implications Surfaced in Preflight Warnings (`US_DATA_REGION_INDIA_SIP_FALLBACK_RISK`):**
     - *Latency:* Control-plane room/dispatch coordination traverses the US project region, and if media anchors outside India, round-trip RTP latency increases by `~180–260 ms` compared to a Mumbai-pinned media path.
     - *Carrier IP / Geo-Restriction:* Some Indian SIP providers / SBCs restrict signaling/RTP to Indian source IP ranges or whitelisted CIDR blocks; whether Vobiz's outbound trunk accepts LiveKit Cloud's selected egress POP IP can only be confirmed during Vobiz console review and an explicitly authorized test call.

---

## 11. Security Verification

1. **Private Pilot File Isolation:** `%LOCALAPPDATA%\Northstar\voice-pilot.env` resides outside the OneDrive-synchronized workspace, is protected by explicit Windows NTFS ACLs (`FullControl` restricted to current Windows user, `NT AUTHORITY\SYSTEM`, and `BUILTIN\Administrators`), and `*.pilot.env` / `*voice-pilot*.env` are git-ignored.
2. **Automated Secret Scan Against Real Local Secrets:** Scanned all `26` modified/untracked Phase 4B.2 files against all `8` real secret values stored in `server/.env`, `server/target/phase0/voice-lab.env`, `voice-service/.env`, and `voice-pilot.env` — **`0` matches (`REAL_SECRET_HITS=0`)**.
3. **Log & UI Redaction:** `redactSensitiveText` and `maskPhoneForDisplay` (`+91******3210`) scrub API keys, secrets, Bearer/Basic tokens, SIP passwords, and full E.164 phone numbers across `cloud-preflight.js`, `livekit-worker.js`, `server.js`, and `VoiceLabPage.jsx` (verified in unit tests and Playwright DOM assertions).
4. **Historical Spend Ledger Integrity:** Verified read-only that `voice-service/.data/live-budget-guard.sqlite` remains untouched (`totalAttemptsUsed: 1`, `committedSpendInr: 0.877787`, `emergencyShutdown: false`).

---

## 12. Complete Test Results

| Verification Suite | Scope | Result |
|---|---|---|
| **Java 21 + Native PostgreSQL 18.7 (`:5433`) Full Suite (`mvnw package`)** | All Phase 2A–4B.2 unit, RBAC, tenant isolation, durable dispatch concurrency, unified enrollment, business action, budget/emergency-shutdown, and pilot webhook suites | **`408 / 408` Executed PASSED** (`409` discovered, `1` Docker Testcontainers skipped — Docker not installed locally; `0` failures, `0` errors) |
| **Node.js 24 Voice Service Complete Suite (`npm test`)** | All `14` test files (`65` tests): dialogue, fast-path, structured interpreter, Sarvam v4 WS adapters, local LiveKit SFU + headless Edge WebRTC + barge-in, 8 kHz G.711 audio, SIP lifecycle, and Phase 4B.2 cloud preflight/isolation/hardening | **`65 / 65` PASSED** (`0` failures, `0` skipped) |
| **Conversation Intelligence Frozen Benchmark (`560` Scenarios)** | `phase4a-benchmark-v1.json` (`377` Dev + `183` blind Held-Out) & 36-miss taxonomy (`analyze-phase4a-heldout-errors.mjs`) | **PASSED — Zero Regression** (`92.86%` overall, `94.76%` Macro F1, `80.33%` held-out, **`0` false confirmations**, SHA-256 `8e9dc295...` & `1cf74d3e...` unchanged) |
| **Frontend Production Build (`npm.cmd run build`)** | Vite `6.4.6` production bundle (`2,403` modules) | **PASSED** (`0` errors) |
| **Playwright Headless Edge E2E (`verify-phase4b2-e2e.mjs`)** | Registration/login, `/app/calling` console, `/calling/actions/summary` (`200`), disabled `/dev/pstn-pilot/readiness` (`404`), `/dev/voice-lab` telephony preflight panel, Stage B real local WebRTC audio (`48` pkts, `11,709` B, `0` lost, `1.15s` played), unauthorized Stage C error banner | **PASSED** (`0` page errors, `0` console errors, `0` HTTP 5xx) |
| **22-Stage Phase 0 + Real CPU OCR Browser Smoke (`browser-smoke.mjs --ocr`)** | Landing, auth, workspace RBAC, orders, customers, graph, RTO V2, NBIE, CSV intake, Calling sandbox, real PaddleOCR CPU (`:8091`) -> Java bridge | **`22 / 22` Stages PASSED** (`0` browser errors) |
| **Unavailable Infrastructure-Dependent Tests** | 1) `PostgresTestcontainersIntegrationTest` (Docker daemon not installed on workstation; covered by `25+` native PostgreSQL 18.7 `:5433` integration tests). 2) Live authenticated LiveKit Cloud + Vobiz PSTN call/preflight (awaiting user manual credential entry in `%LOCALAPPDATA%\Northstar\voice-pilot.env` and Vobiz eligibility confirmation). | Explicitly reported; never faked or weakened |

---

## 13. Coverage Measurements (`>= 90%` Critical Branch Target Exceeded)

### A. Node.js 24 (`node --test --experimental-test-coverage`)
| Module | Line Coverage | Branch Coverage | Status vs `>= 90%` Target |
|---|---:|---:|---|
| `voice-service/src/lib/cloud-preflight.js` *(new Phase 4B.2)* | **`99.59%`** | **`93.36%`** | **Exceeds (`+3.36 pp`)** |
| `voice-service/src/lib/env-loader.js` *(updated Phase 4B.2)* | **`99.20%`** | **`95.36%`** | **Exceeds (`+5.36 pp`)** |
| `voice-service/src/lib/spoken-reference.js` *(updated Phase 4B.2)* | **`99.45%`** | **`93.46%`** | **Exceeds (`+3.46 pp`)** |
| `voice-service/src/lib/telephony-config.js` *(updated Phase 4B.2)* | **`97.55%`** | **`92.93%`** | **Exceeds (`+2.93 pp`)** |
| `voice-service/src/lib/sip-lifecycle.js` *(updated Phase 4B.2)* | **`99.38%`** | **`91.74%`** | **Exceeds (`+1.74 pp`)** |
| `voice-service/src/lib/telephony-audio.js` | **`100.00%`** | **`94.03%`** | **Exceeds (`+4.03 pp`)** |
| `voice-service/profiles/northstar-cod-verify/agent.js` *(updated Phase 4B.2)* | **`99.00%`** | **`94.23%`** | **Exceeds (`+4.23 pp`)** |

### B. Java 21 (`JaCoCo 0.8.13`)
| Class | Line Coverage | Branch Coverage | Status vs `>= 90%` Target |
|---|---:|---:|---|
| `com.ordexa.calling.pilot.PstnPilotController` | **`100.00% (20/20)`** | **`100.00% (2/2)`** | **Exceeds (`+10.00 pp`)** |
| `com.ordexa.calling.pilot.PstnPilotService` *(updated Phase 4B.2)* | **`99.73% (367/368)`** | **`90.85% (129/142)`** | **Exceeds (`+0.85 pp`)** |
| `com.ordexa.calling.controller.CallingWebhookController` *(updated Phase 4B.2)* | **`100.00% (95/95)`** | **`91.89% (68/74)`** | **Exceeds (`+1.89 pp`)** |
| `com.ordexa.calling.service.DispatchCoordinator` | **`100.00% (118/118)`** | **`90.91% (120/132)`** | **Exceeds (`+0.91 pp`)** |
| `com.ordexa.calling.service.CallingOutcomeAuthorization` | **`100.00% (93/93)`** | **`99.49% (195/196)`** | **Exceeds (`+9.49 pp`)** |
| `com.ordexa.calling.service.CallingSimulatorService` | **`100.00% (61/61)`** | **`100.00% (39/39)`** | **Exceeds (`+10.00 pp`)** |

---

## 14. Real-Time Pipeline Latency Integrity & Itemized Cost Assessment

### A. Zero Real-Time Speech Pipeline Overhead
- All LiveKit Cloud + Vobiz preflight RPCs (`listRooms`, `listSipOutboundTrunk`) execute **strictly out-of-band** (manual CLI / UI preflight) or **pre-dial** prior to room/SIP origination (`verifyRemoteTrunkPreDial` in `server.js`).
- **Zero** additional network requests, LLM calls, or middleware hops were added inside the active real-time conversational speech loop (`Silero ONNX VAD` -> `Sarvam saaras:v4` -> `Deterministic Fast-Path` -> `Sarvam bulbul:v4-flash`).
- *Latency Honesty Note:* Local WebRTC loopback latency (`110.04 ms` first turn / `43.86 ms` subsequent turn on `127.0.0.1:7880`) is **local WebRTC laboratory evidence only** and is **not** presented as real LiveKit Cloud US/India + Vobiz PSTN telephone latency.

### B. Separate Component & Per-Outcome Cost Estimates (`USD/INR = 85.50`, `18%` Indian GST Shown Separately)

| Cost Component | Unit Rate | Provenance | Routine `35s` Connected Call (`10s` ring, `30.1s` STT, `260` TTS chars, Excl. GST) | Worst-Case `90s` Pilot Cap (`20s` ring, `75s` STT, `900` TTS chars, Excl. GST) |
|---|---|---|---|---|
| **1. Sarvam `saaras:v4` Streaming STT** | `INR 0.49 / min` (`INR 0.008167 / s`, per-second) | **VERIFIED** (`sarvam.ai/api-pricing`) | **`INR 0.246`** | **`INR 0.613`** |
| **2. Sarvam `bulbul:v4-flash` Streaming TTS** | `INR 2.00 / 1,000 chars` (`SARVAM_ONLY`, `0` LLM cost) | **VERIFIED** (`sarvam.ai/api-pricing`) | **`INR 0.520`** *(uncached pilot)* / `INR 0.268` *(warm cache)* | **`INR 1.800`** |
| **3. LiveKit Cloud SIP + WebRTC Media** | `~USD 0.01 / connected min` (`~INR 0.870 / min`; free tier credits may offset pilot) | **ASSUMED ESTIMATE** *(verify LiveKit Cloud plan console; `INR 0` on self-hosted Option A)* | **`INR 0.508`** | **`INR 1.305`** |
| **4. Vobiz Outbound Domestic India SIP** | `INR 0.42 / min` (`1s` pulse) vs `INR 0.42` min (`60s` pulse); `INR 0` unanswered ring | **ASSUMED ESTIMATE** *(account-specific Vobiz trial/contract tariff & `1s` vs `60s` pulse unverified)* | **`INR 0.245`** (`1s` pulse) / **`INR 0.420`** (`60s` pulse) | **`INR 0.630`** (`1s` pulse) / **`INR 0.840`** (`60s` pulse) |
| **5. Indian Voice Number (DID) Rental** | `INR 250 / month` (`INR 0.083 / call` amortized at `3,000` calls/mo; `INR 0` incremental if included in trial) | **ASSUMED ESTIMATE** *(verify Vobiz DID renewal rate after trial)* | **`INR 0.083`** *(commercial amortized)* | **`INR 0.083`** *(commercial amortized)* |
| **6. Worker / Infra Compute Allocation** | `INR 0.02 / hold min` (Cloud Option B) | **ASSUMED ESTIMATE** | **`INR 0.015`** | **`INR 0.037`** |

### C. Summary Unit Metrics (LiveKit Cloud + Vobiz Option B)
- **Cost per Unanswered / Declined Attempt (`20s` ring, `0s` connected):**
  - Variable usage (Sarvam STT + TTS + LiveKit SIP + Vobiz talk): **`INR 0.000`**
  - With amortized commercial DID + hold infra: **`INR 0.089` excl. GST** (**`INR 0.105` incl. 18% GST**)
- **Cost per Completed `35s` Connected Call:**
  - *Single uncached pilot call (`1s` pulse, excl. DID rental):* **`INR 1.534` excl. GST** (**`INR 1.810` incl. 18% GST**) — well within the user's `INR 25` Vobiz trial credit if trial outbound PSTN is permitted.
  - *Commercial steady-state (`1s` pulse, warm static phrase cache, incl. DID amortization):* **`INR 1.365` excl. GST** (**`INR 1.611` incl. 18% GST**); under `60s` carrier pulse: **`INR 1.540` excl. GST** (**`INR 1.817` incl. 18% GST**).
- **Cost per Attempted Call (Blended across `22%` unanswered + `78%` connected `35s` calls):**
  - *Commercial steady-state (`1s` pulse, LiveKit Cloud):* **`INR 1.084` excl. GST** (**`INR 1.279` incl. 18% GST**). *(Drops to **`INR 0.668` excl. GST** on self-hosted Mumbai LiveKit SIP Option A.)*
- **Cost per Successfully Verified COD Order (`72%` connected verification yield, `22%` unanswered rate):**
  - *LiveKit Cloud + Vobiz (`1s` pulse):* **`INR 1.931` excl. GST** (**`INR 2.278` incl. 18% GST**; single-pilot uncached projection in `usage-cost.js`: `INR 2.299` excl. GST / `INR 2.713` incl. GST).
  - *Self-Hosted Mumbai VM + Vobiz (`1s` pulse):* **`INR 1.216` excl. GST** (**`INR 1.435` incl. 18% GST**).

---

## 15. Remaining Blockers Before Any Outbound PSTN Pilot Call

1. **Manual Credential Entry Pending in `%LOCALAPPDATA%\Northstar\voice-pilot.env`:** `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_SIP_TRUNK_ID_VOBIZ`, `CALLING_SIP_CALLER_ID`, `CALLING_PROVISIONED_CALLER_IDS`, and `CALLING_PILOT_ALLOWLIST_E164` are currently empty placeholders.
2. **Vobiz KYC Verification Unresolved (`VOBIZ_KYC_STATUS=UNVERIFIED`):** Previous DigiLocker verification rejection must be confirmed resolved (`VERIFIED`) in the Vobiz console.
3. **Vobiz Trial Number Outbound PSTN Eligibility Unestablished (`VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED`):** Must confirm whether Vobiz permits real Indian `+91` outbound SIP termination on the trial number and `INR 25` trial credit.
4. **US Project Data Region vs India SIP Routing Unverified Live:** Must confirm `destination_country = "in"` on the LiveKit Cloud trunk via read-only preflight and verify Vobiz SBC IP/region acceptance.
5. **No Paid Calling Allowance Authorized Yet:** `CALLING_TELEPHONY_ENABLED=false`, `CALLING_PSTN_PILOT_MODE=false`, and `CALLING_PILOT_BUDGET_LIMIT_INR=0` remain enforced.

---

## 16. Exact User Actions Required

1. In the `%LOCALAPPDATA%\Northstar\voice-pilot.env` file already opened in your IDE (`C:\Users\kanav\AppData\Local\Northstar\voice-pilot.env`), manually fill:
   - `LIVEKIT_URL` (`wss://<your-project>.livekit.cloud`)
   - `LIVEKIT_API_KEY`
   - `LIVEKIT_API_SECRET`
   - `LIVEKIT_SIP_TRUNK_ID_VOBIZ` (`ST_...`)
   - `CALLING_SIP_CALLER_ID` (`+91...` active Vobiz trial number)
   - `CALLING_PROVISIONED_CALLER_IDS` (same `+91...` number)
   - `CALLING_PILOT_ALLOWLIST_E164` (your single consenting `+91[6-9]...` developer mobile number)
   - *(Optional)* `VOBIZ_SIP_DOMAIN` (`<your-trunk>.sip.vobiz.ai`)
2. Run the read-only, non-billable cloud preflight from PowerShell (or click **Run LiveKit Cloud Preflight** in `http://127.0.0.1:5173/dev/voice-lab`):
   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/telephony-ops.ps1 -Action preflight
   ```
3. Check your Vobiz dashboard to confirm whether DigiLocker/account KYC is `VERIFIED` and whether your Indian trial number is permitted to place domestic `+91` outbound SIP calls (updating `VOBIZ_KYC_STATUS` and `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE` in `voice-pilot.env` once confirmed).

---

## 17. Exact Next Development Phase

**Phase 4B.3 — Authenticated Provider Preflight Sign-Off & Single Explicitly Authorized PSTN Pilot Call:**
1. Execute read-only `scripts/telephony-ops.ps1 -Action preflight` with populated `voice-pilot.env`, remediate any remote LiveKit trunk metadata discrepancies (e.g., `destination_country = "in"` or caller-ID array), and confirm Vobiz KYC/trial outbound eligibility.
2. Upon explicit user spend & call authorization, run **one** bounded (`<= 90s`, `0` redials, `1` concurrency, synthetic order `PILOT-ORD-472951`, zero canonical DB mutations) PSTN call to the single allowlisted developer mobile number, capture real PSTN round-trip audio/STT/TTS latency and carrier disconnect/CDR reconciliation, and return immediately to `SANDBOX` / `DRY_RUN`.
3. Proceed afterward to **Phase 4C (Optional Contextual Tier-2 Structured LLM Fallback Evaluation & Commercial Launch Readiness)**.
