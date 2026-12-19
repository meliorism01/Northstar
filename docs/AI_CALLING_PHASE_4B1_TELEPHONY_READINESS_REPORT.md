# NORTHSTAR — Phase 4B.1 Production Telephony Integration and PSTN Pilot Readiness Report

**Date:** 19 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-telephony-integration`  
**Parent Baseline:** `42b06247388cb5dd0b2fa7ceb454c51df80e602a` (Phase 4A code checkpoint `81696986a16b0b837c90c9cdfb7b2d9f32270658` on `feat/calling-intelligence-optimization`)  
**Runtime Safety Posture:** `CALLING_PROVIDER=SANDBOX` · `CALLING_DISPATCH_MODE=DRY_RUN` · `CALLING_TELEPHONY_ENABLED=false` (`TELEPHONY_DISABLED`) · `CALLING_PSTN_PILOT_MODE=false` · `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`  
**Paid Inference & External Calls Executed in Phase 4B.1:** `0` (`INR 0.00` new spend; preserved `.data/live-budget-guard.sqlite` untouched at `INR 0.877787 / INR 5.00`, `1/1` historical Voice Lab attempt)

---

## 1. Existing Telephony Implementation Audit

Every telephony component present on the Phase 4A baseline was inspected against the installed SDKs (`livekit-server-sdk@2.15.1`, `@livekit/protocol`, `@livekit/rtc-node@0.13.25`, `@livekit/agents@1.2.6`) and current LiveKit SIP / Vobiz documentation:

| Component | Baseline File | Classification Before Phase 4B.1 | Defect / Gap Discovered & Resolved |
|---|---|---|---|
| **Gateway SIP Origination (`liveKitProvider`)** | `voice-service/src/server.js` | **Partially Implemented / Unverified** | Called `sip.createSipParticipant(trunk, cmd.phone, roomName, { participantIdentity, waitUntilAnswered: false, playRingtone: true })`. Passed deprecated `playRingtone` instead of `playDialtone: false`; omitted `fromNumber` (outbound caller ID), `ringingTimeout`, `maxCallDuration`, and `krispEnabled`; lacked caller-ID anti-spoofing, concurrency caps, and emergency shutdown. |
| **Outbound Trunk Selection** | `voice-service/src/server.js` | **Incomplete** | Basic regex routing (`+91` -> `LIVEKIT_SIP_TRUNK_ID_VOBIZ`, else `LIVEKIT_SIP_TRUNK_ID_TWILIO`). Did not validate Indian mobile E.164 structure (`+91[6-9]\d{9}`), did not enforce `CALLING_PROVISIONED_CALLER_IDS`, and did not expose regional routing (`destinationCountry: 'in'`). |
| **Worker Transport Readiness** | `voice-service/src/livekit-worker.js` | **Critical Defect for PSTN** | Browser Voice Lab used `CLIENT_AUDIO_READY` over WebRTC data channel, while non-lab rooms immediately synthesized and published the greeting right after `waitForParticipant`. Because `waitUntilAnswered: false` joins the SIP participant in `sip.callStatus = 'dialing'`, the worker would speak into an unanswered ringing PSTN line and feed carrier caller-tunes / early media into STT! |
| **Dialogue & Outcome Authorization Mapping** | `voice-service/profiles/northstar-cod-verify/agent.js` & `CallingOutcomeAuthorization.java` | **Contract Bug Discovered** | `agent.js` only treated `NO_ANSWER` as a direct telephony outcome; proposing `BUSY`, `CALL_FAILED`, or `INVALID_NUMBER` was either rejected locally in `propose()` or attached `actionProposal: { actionType: 'UNCERTAIN_OUTCOME' }`, which Java `CallingOutcomeAuthorization.java:158` rejected as `INVALID_EVENT` (`actionProposal == null` required on telephony results). |
| **Gateway Idempotency & Ambiguous Origination** | `voice-service/src/lib/dispatch-ledger.js` & `DispatchCoordinator.java` | **Implemented & Verified** | Durable SQLite WAL reservation before external RPC, `503 AMBIGUOUS` on post-send RPC error, positive-only `listParticipants` recovery, and bounded `CHECKING -> REVIEW` without automatic redial. Retained intact. |
| **Local LiveKit SIP Bridge (`livekit-sip`)** | Workstation (`server/target/phase0/livekit/`) | **Missing Locally** | Native `livekit-server.exe` (`v1.14.1`) runs on loopback `127.0.0.1:7880`, but no `livekit-sip` service, Redis instance, or SIP trunk existed. |

---

## 2. Functionality Implemented in Phase 4B.1

1. **Provider-Independent Telephony Policy, Anti-Spoofing & Concurrency Engine (`voice-service/src/lib/telephony-config.js`):**
   - Prioritizes **Vobiz** (`VOBIZ_INDIA`, `destinationCountry: 'in'`) for Indian mobile destinations (`+91[6-9]\d{9}`), while preserving international trunk abstraction (`TWILIO_GLOBAL`).
   - Strictly validates Indian E.164 numbers (rejecting landlines/shortcodes/malformed digits with `INVALID_INDIAN_E164`), enforces caller-ID anti-spoofing (`CALLING_SIP_CALLER_ID` must be an exact member of `CALLING_PROVISIONED_CALLER_IDS`), binds `CALLING_PROVIDER_ACCOUNT`, bounds `ringingTimeoutSeconds` (`10s–45s`) and `maxConnectedSeconds` (`15s–180s` general, `<= 90s` in pilot mode), enforces global & per-merchant concurrency leases (`TelephonyConcurrencyLimiter`), and provides a persistent SQLite WAL pilot guard (`openPstnPilotGuard`).
2. **Transport-Aware Session Readiness & 16-Scenario SIP Lifecycle Engine (`voice-service/src/lib/sip-lifecycle.js`, `voice-service/src/livekit-worker.js`):**
   - Cleanly separates **Browser WebRTC** (`SessionTransportKind.BROWSER_VOICE_LAB`, preserving `CLIENT_AUDIO_READY` for `voice-lab-*` rooms) from **SIP/PSTN** (`SessionTransportKind.SIP_PSTN`).
   - For SIP/PSTN calls, `awaitSipSessionReadiness`:
     - Verifies exact `participant.identity === ctx.providerCallId` and optional `sip.trunkID` binding.
     - Observes `sip.callStatus` (`dialing` / `ringing` -> `active`), **never waiting for `CLIENT_AUDIO_READY`** and **never speaking during ringing**.
     - Suppresses pre-answer carrier early media / caller-tunes in both `shouldSuppressAudioFrame` and `onUserTurnCompleted` until `sip.callStatus === 'active'`.
     - Verifies inbound RTP audio track subscription after answer (`ONE_WAY_AUDIO_NO_INBOUND_TRACK` bounded timeout) and enforces a single-greeting latch (`createSingleGreetingGate`).
   - Maps all 16 telephony disconnect/failure modes safely to existing Spring Boot contracts (`BUSY`, `NO_ANSWER`, `INVALID_NUMBER`, `CALL_FAILED`, `UNCERTAIN`) and fixes `agent.js` (`TELEPHONY_DIRECT_OUTCOMES`) so telephony outcomes omit `actionProposal` as required by `CallingOutcomeAuthorization`. **Handset rejection (`USER_REJECTED` / SIP `603` / `486`) maps strictly to `BUSY` and never cancels a canonical order.**
3. **8 kHz Narrowband Telephony Audio & PSTN Impairment Simulation (`voice-service/src/lib/telephony-audio.js`):**
   - Implements ITU-T G.711 `PCMU` ($\mu$-law) and `PCMA` ($A$-law) 8-bit codecs, `300–3400 Hz` PSTN bandpass filtering, windowed-sinc `24 kHz -> 8 kHz` TTS downsampling and `8 kHz -> 16 kHz` STT upsampling, and a deterministic impairment harness (codec quantization, traffic noise, low-volume speech above the `0.0005` RMS floor, hard clipping, burst packet-loss PLC, jitter, and delayed speech onset). All local tests are explicitly labeled `SYNTHETIC_TELEPHONY_AUDIO_SIMULATION` rather than live carrier PSTN MOS.
4. **Controlled Developer PSTN Pilot Coordinator (`server/src/main/java/com/ordexa/calling/pilot/*`, `DispatchCoordinator.java`, `voice-service/src/server.js`):**
   - Disabled by default (`@ConditionalOnProperty(prefix = "ordexa.calling.pstn-pilot", name = "enabled", havingValue = "true")` — endpoints return `404` when disabled) and hard-blocked in `prod`/`production` profiles.
   - When enabled, `DispatchCoordinator` immediately blocks all general merchant COD queue dispatches (`CANCELLED` / `PSTN_PILOT_MODE_BLOCKS_GENERAL_DISPATCH`) and `voice-service` returns `403 GENERAL_DISPATCH_BLOCKED_IN_PILOT_MODE` on `/v1/calls/dispatch`.
   - Enforces `ADMIN` RBAC, explicit consent confirmation, single Indian E.164 developer allowlist, merchant quiet-hours DND check, customer permanent/provisional opt-out check, isolated synthetic order `PILOT-ORD-472951` (**zero canonical DB rows created or mutated**), `1` concurrent call, `1` authorized attempt, `0` automatic redials, `<= 90s` duration cap, configurable budget reservation, and immediate `/emergency-shutdown`.
5. **Configurable Telephony Rate Cards, Pulse Billing & Tax Accounting (`voice-service/src/lib/usage-cost.js`):**
   - Separates setup fee, ringing duration (`INR 0` carrier talk charge while unanswered), connected duration rounded by configurable billing pulse (`1s` vs `15s` vs `60s`), monthly DID rental amortization, LiveKit SIP minute charges, `VERIFIED` Sarvam STT/TTS rates, `18%` GST, failed-call overhead, and cost per verified order, tagging every component's provenance (`VERIFIED_*` vs `ASSUMED_*`).
6. **Reproducible Deployment & Provisioning Assets (`deploy/telephony/*`, `voice-service/scripts/vobiz-livekit-trunk-setup.mjs`, `.env.telephony.example`):**
   - Secret-free templates for Option A (`docker-compose.india-sip.yml`, `livekit-server-sip.yaml`, `livekit-sip.yaml`), Option B (`vobiz-livekit-trunk-setup.mjs` dry-run & live trunk creation CLI), `voice-service/.env.telephony.example`, and `server/.env.telephony.example`.

---

## 3. Selected Provider & LiveKit SIP Infrastructure Comparison (Option A vs Option B)

**Selected Initial Domestic SIP Provider:** **Vobiz** (Indian SIP trunk + `+91` DID with `destinationCountry: 'in'`), behind NORTHSTAR's provider-neutral trunk resolver.

| Dimension | Option A: Self-Hosted LiveKit + `livekit-sip` + Redis (India VM) | Option B: LiveKit Cloud (India Region) + Vobiz Outbound Trunk *(Recommended for Immediate Developer Pilot)* |
|---|---|---|
| **Signaling & Media Path** | `voice-service` -> Mumbai VM `livekit-server` (`:7880`) <-> Redis <-> `livekit-sip` (`5060/udp`, `5061/tls`, RTP `10000-20000/udp`) <-> Vobiz India SBC | Local Windows `voice-service` & worker (outbound TLS `443`/WSS + WebRTC UDP) -> LiveKit Cloud India (`*.india.rtc.livekit.cloud` / `region="in"`) <-> Vobiz India SBC |
| **Redis Requirement** | **Mandatory** (Redis 7+ required for `livekit-server` <-> `livekit-sip` RPC coordination) | **Managed by LiveKit Cloud** (zero self-hosted Redis operational burden) |
| **Network Reachability & NAT** | Requires a Linux VM in India (`ap-south-1` Mumbai) with a **public static IPv4** and open inbound/outbound UDP `5060` + RTP `10000-20000` | Works directly from the developer's Windows laptop behind home/office NAT with **zero inbound port forwarding or firewall exposure** |
| **Region Pinning & Latency** | Full control by deploying VM in Mumbai (`ap-south-1`); `< 15 ms` domestic RTP to Indian carriers | Pin outbound SIP trunk `destination_country = "in"` and LiveKit Cloud India POP; low domestic PSTN media latency while keeping Node worker local or in Mumbai |
| **Supported Codecs** | `G.711 PCMU` ($\mu$-law, 8 kHz), `G.711 PCMA` ($A$-law, 8 kHz), `G.722` transcoded by `livekit-sip` to WebRTC Opus | `G.711 PCMU` / `PCMA` / `G.722` transcoded by LiveKit Cloud SIP edge to WebRTC Opus |
| **Concurrency Scaling** | Bounded by VM vCPU (`~25–40` concurrent transcoded SIP calls per 4 vCPU node) | Elastic cloud SIP concurrency (subject to project quota andNORTHSTAR `CALLING_MAX_CONCURRENT_TELEPHONY_CALLS`) |
| **Expected Infra Cost** | Mumbai 4 vCPU / 8 GB Linux VM + static IPv4: `~INR 2,800–4,200/month` (`ASSUMED` cloud VM rate), `INR 0` per-minute LiveKit SIP surcharge | `INR 0` fixed VM cost on Ship/Build tier; LiveKit Cloud SIP media `~USD 0.01/min` (`~INR 0.855/min`, `ASSUMED` — verify current plan console) |

---

## 4. Local Windows Workstation Constraints vs Deployment Prerequisites

- **Verified on This Windows Workstation (`15.73 GiB` RAM, Intel Core i7-13700H, Windows PowerShell 5.1):**
  - Native `livekit-server.exe` (`v1.14.1`) runs on loopback `127.0.0.1:7880` for WebRTC signaling/media.
  - Docker is **not installed** on this workstation (`docker` / `docker-machine` absent).
  - Official `livekit-sip` builds require CGO (`libopus`, `libsoxr`, `opusfile`) distributed for Linux/macOS containers rather than a standalone Windows `.exe`, and carrier SIP trunks cannot deliver inbound RTP media to an unexposed laptop behind residential NAT without unsafe port-forwarding/tunneling.
- **Architectural Consequence:**
  - **For the single developer mobile PSTN pilot:** Use **Option B (LiveKit Cloud India SIP + Vobiz outbound trunk)**. The local Spring Boot (`:8080`), Voice Gateway (`:3104`), and Node LiveKit worker connect outbound over TLS/WebRTC to LiveKit Cloud without exposing any port on the laptop.
  - **For self-hosted production staging:** Deploy **Option A** on a Mumbai (`ap-south-1`) Ubuntu 24.04 VM using [docker-compose.india-sip.yml](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/deploy/telephony/docker-compose.india-sip.yml), [livekit-server-sip.yaml](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/deploy/telephony/livekit-server-sip.yaml), and [livekit-sip.yaml](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/deploy/telephony/livekit-sip.yaml).

---

## 5. Secret-Free Credential & Environment Variable Readiness

Inspected via `inspectCredentialReadiness()` across `server/.env`, `server/target/phase0/voice-lab.env`, and `voice-service/.env` (**zero secret values printed**):

| Variable Name | Category | Present | Placeholder | Valid | Current Requirement (`TELEPHONY_DISABLED`) | Requirement for Controlled PSTN Pilot |
|---|---|---|---|---|---|---|
| `LIVEKIT_URL` | `LOCAL_LIVEKIT_DEV` | Yes | No | Yes | `REQUIRED_FOR_WEBRTC` (`ws://127.0.0.1:7880`) | Switch to LiveKit Cloud `wss://...` (Option B) or Mumbai VM `wss://...` (Option A) |
| `LIVEKIT_API_KEY` | `LOCAL_LIVEKIT_DEV` | Yes | No | Yes | `REQUIRED_FOR_WEBRTC` | Match Option B / Option A LiveKit project key |
| `LIVEKIT_API_SECRET` | `LOCAL_LIVEKIT_DEV` | Yes | No | Yes | `REQUIRED_FOR_WEBRTC` | Match Option B / Option A LiveKit project secret |
| `SARVAM_API_KEY` | `SARVAM_INFERENCE` | Yes | No | Yes | `REQUIRED_FOR_LIVE_HUMAN_TEST` | **Already valid** in `voice-service/.env` |
| `OPENAI_API_KEY` | `OPTIONAL_OPENAI_LLM` | No | No | False | `OPTIONAL_NOT_REQUIRED_IN_SARVAM_ONLY` | Not required (`SARVAM_ONLY` default) |
| `CALLING_WEBHOOK_SECRET` | `INTERNAL_AUTH` | Yes | No | Yes | `REQUIRED` (`>= 32` chars) | **Already valid** |
| `CALLING_EVIDENCE_SECRET` | `INTERNAL_AUTH` | Yes | No | Yes | `REQUIRED_DISTINCT_FROM_WEBHOOK_SECRET` | **Already valid** |
| `LIVEKIT_SIP_TRUNK_ID_VOBIZ` | `TELEPHONY_CREDENTIALS` | **Missing** | No | False | `DISABLED_NOT_REQUIRED` | **Required** (`ST_...` returned by `vobiz-livekit-trunk-setup.mjs`) |
| `CALLING_SIP_CALLER_ID` | `TELEPHONY_CREDENTIALS` | **Missing** | No | False | `DISABLED_NOT_REQUIRED` | **Required** (provisioned Vobiz `+91...` DID) |
| `CALLING_PROVISIONED_CALLER_IDS` | `TELEPHONY_CREDENTIALS` | **Missing** | No | False | `DISABLED_NOT_REQUIRED` | **Required** (exact allowlist containing `CALLING_SIP_CALLER_ID`) |
| `CALLING_PILOT_ALLOWLIST_E164` | `TELEPHONY_CREDENTIALS` | **Missing** | No | False | `PILOT_DISABLED_NOT_REQUIRED` | **Required** (1 consenting developer `+91[6-9]...` mobile) |
| `LIVEKIT_SIP_TRUNK_ID_TWILIO` | `TELEPHONY_CREDENTIALS` | Missing | No | False | `OPTIONAL_INTERNATIONAL_SIP` | Optional (not needed for Indian Vobiz pilot) |

See complete secret-free templates in [voice-service/.env.telephony.example](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/.env.telephony.example) and [server/.env.telephony.example](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/.env.telephony.example).

---

## 6. Exact Vobiz + LiveKit Onboarding Steps

1. **Vobiz Trunk & DID Provisioning:**
   - Complete business KYC in the Vobiz console, acquire one outbound-capable Indian DID (`+91XXXXXXXXXX`), create an Outbound SIP Trunk Credential (`VOBIZ_SIP_DOMAIN`, `VOBIZ_SIP_USERNAME`, `VOBIZ_SIP_PASSWORD`), and enable `G.711 PCMU` / `PCMA`.
2. **LiveKit SIP Project Setup (Option B — LiveKit Cloud India):**
   - Create/open a LiveKit Cloud project, copy `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` into `voice-service/.env` (keeping a backup of local loopback values).
3. **Register Outbound SIP Trunk in LiveKit (`ST_...`):**
   - Dry-run inspect the exact trunk payload (zero network calls, password redacted):
     ```powershell
     Set-Location c:\Users\kanav\OneDrive\Desktop\Northstar-v2\voice-service
     node scripts/vobiz-livekit-trunk-setup.mjs --dry-run
     ```
   - Create the LiveKit outbound SIP trunk once `VOBIZ_SIP_*` and `CALLING_SIP_CALLER_ID` are set in `voice-service/.env`:
     ```powershell
     node scripts/vobiz-livekit-trunk-setup.mjs --execute
     ```
   - Save the printed `LIVEKIT_SIP_TRUNK_ID_VOBIZ=ST_...` into `voice-service/.env` (and delete `VOBIZ_SIP_PASSWORD` from `voice-service/.env` afterward, since LiveKit stores the trunk credential server-side and NORTHSTAR only needs `ST_...` at runtime).
4. **Configure Controlled Pilot Flags (Only When Explicitly Authorized):**
   - In `voice-service/.env`: set `CALLING_TELEPHONY_ENABLED=true`, `CALLING_PSTN_PILOT_MODE=true`, `CALLING_PILOT_ALLOWLIST_E164=+91<developer_10_digit_mobile>`, `CALLING_PILOT_BUDGET_LIMIT_INR=5.00`.
   - In `server/.env`: set `ORDEXA_CALLING_PSTN_PILOT_ENABLED=true`, `ORDEXA_CALLING_PSTN_PILOT_ALLOWLIST_E164=+91<developer_10_digit_mobile>`, `ORDEXA_CALLING_PSTN_PILOT_BUDGET_LIMIT_INR=5.00`, `ORDEXA_CALLING_PSTN_PILOT_FORWARD_TO_GATEWAY=true`.

---

## 7. Account, DID, KYC & Indian Telecom Regulatory Requirements

- **KYC & Provisioned CLI:** Indian PSTN origination requires verified corporate KYC with the licensed SIP/access provider (Vobiz) and an allocated Indian CLI/DID (`+91...`). Arbitrary or unverified caller IDs are blocked both by Indian carriers and by NORTHSTAR's `CALLING_PROVISIONED_CALLER_IDS` anti-spoofing check (`UNAUTHORIZED_CALLER_ID`).
- **TRAI TCCCPR / DLT Voice Compliance:** Commercial automated COD verification calls to Indian subscribers fall under TRAI TCCCPR regulations (Principal Entity registration, transactional/service voice header/CLI allocation, `09:00–21:00 IST` calling window, and telecom-level NDNC/scrubbing rules where applicable).
- **Important Legal Distinction:** NORTHSTAR enforces merchant quiet-hours (`CallingDndPolicy`, default `21:00–09:00 IST`), immediate provisional voice opt-out suppression (`CustomerCallingPreference` + `CallBusinessAction`), and explicit developer-consent allowlisting for pilot testing; however, **application-level scheduling alone does not substitute for carrier/DLT regulatory registration before contacting real merchant customers.**

---

## 8. Expected Pilot-Call Cost Model & Provenance

Computed deterministically via `computePilotTelephonyCostScenarios()` (`voice-service/src/lib/usage-cost.js`, `USD/INR = 85.50`, `18%` GST separated, `72%` assumed verification rate, `3,000` calls/month DID amortization over `INR 250/month` assumed DID rental):

### Rate Provenance Classification
| Component | Rate Used | Provenance |
|---|---|---|
| **Sarvam `saaras:v4` Streaming STT** | `INR 0.49 / minute` (per-second pro-rata) | **VERIFIED** (`sarvam.ai/api-pricing`) |
| **Sarvam `bulbul:v4-flash` Streaming TTS** | `INR 2.00 / 1,000 characters` | **VERIFIED** (`sarvam.ai/api-pricing`) |
| **Vobiz Domestic India Outbound SIP** | `INR 0.42 / connected minute` (`1s` or `60s` pulse), `INR 0` setup, `INR 0` unanswered ring | **ASSUMED ESTIMATE** — verify contracted Vobiz plan tariff & pulse (`1s` vs `60s`) |
| **Indian Outbound DID Rental** | `INR 250 / month` (`INR 0.0833 / call` at `3,000` calls/mo) | **ASSUMED ESTIMATE** — verify Vobiz DID invoice |
| **LiveKit Cloud SIP Media (Option B)** | `USD 0.01 / connected minute` (`~INR 0.855 / min`) | **ASSUMED ESTIMATE** — verify LiveKit Cloud plan console (`INR 0` on self-hosted Option A) |
| **Applicable Indian Indirect Tax** | `18%` GST | **STATUTORY RATE** (shown separately from pre-tax subtotal) |

### Scenario Cost Matrix
| Scenario | Ringing | Connected (Billed) | Excl. GST (`INR`) | 18% GST (`INR`) | Incl. GST (`INR`) | Cost / Verified Order (`72%` rate, Incl. GST) |
|---|---|---|---|---|---|---|
| **1. Unanswered / Busy / Declined Call** | `20s` | `0s` (`0s`) | **`0.110`** | `0.020` | **`0.130`** | N/A (`INR 0.00` PSTN/STT/TTS usage; fixed DID/infra amortization only) |
| **2. Routine `35s` Pilot Call — Option A (Self-Hosted + Vobiz `1s` pulse)** | `10s` | `35s` (`35s`) | **`1.154`** | `0.208` | **`1.362`** | **`INR 1.941`** |
| **3. Routine `35s` Pilot Call — Option A (Self-Hosted + Vobiz `60s` pulse)** | `10s` | `35s` (`60s`) | **`1.329`** | `0.239` | **`1.568`** | **`INR 2.228`** |
| **4. Routine `35s` Pilot Call — Option B (LiveKit Cloud India + Vobiz `1s` pulse)** | `10s` | `35s` (`35s`) | **`1.617`** | `0.291` | **`1.908`** | **`INR 2.691`** |
| **5. Worst-Case `90s` Hard Pilot Cap — Option B (`75s` STT, `900` TTS chars)** | `20s` | `90s` (`90s`) | **`4.468`** | `0.804` | **`5.272`** | **`INR 7.363`** |

---

## 9. Verification, Audio Simulation, Coverage & Frozen Benchmark Error Taxonomy

### A. Automated Suites & Production Builds Executed
| Suite / Check | Result | Evidence |
|---|---|---|
| **Java 21 + Native PostgreSQL 18.7 (`:5433`) Suite + Spring Boot Fat JAR** | **`407/407` Executed Passed** (`408` total, `1` Docker Testcontainers skipped, `0` failures) | Includes `CallingPstnPilotUnitTest`, `CallingPhase4B1TelephonyPilotPostgresTest`, `CallingPhase4AIntegratedAcceptancePostgresTest`, and all Phase 2A–4A suites. |
| **Node 24 Voice Gateway, SIP Lifecycle, 8 kHz Audio & Real Local WebRTC Suite** | **`62/62` Passed (`0` failures)** | Includes `phase4b1-telephony-and-pilot.test.js` (`7/7` comprehensive subtests), 20-stage `Sarvam` WS + SFU + Edge `<audio>` harness, and bidirectional WebRTC barge-in. |
| **Production Frontend Build (`vite build`)** | **Passed (`8.62s`, `2,403` modules, `0` errors)** | Clean production bundle generated. |
| **Google Chrome E2E (`verify-phase4b1-telephony-and-ui-e2e.mjs`)** | **Passed (`0` console errors, `0` HTTP 5xx)** | Verified `telephonyStatus: "TELEPHONY_DISABLED"`, `pstnPilotEnabled: false`, `/api/v1/dev/pstn-pilot/readiness -> 404` when disabled, merchant escalation resolution, and Voice Lab `INR 5` spend cap intact. |
| **Flyway `V1`–`V15`, Secrets & Budget Ledger Integrity** | **Passed (`0` diffs, `0` secret hits)** | Zero edits to `V1`–`V15` migrations; `.env` & `.data/` git-ignored; `.data/live-budget-guard.sqlite` untouched (`INR 0.877787`). |

### B. Critical Branch & Line Coverage (`>= 90%` Target Met Across All New Phase 4B.1 Modules)
| Module | Line Coverage | Branch Coverage | Tool |
|---|---|---|---|
| `voice-service/src/lib/telephony-audio.js` | **`100.00%`** | **`94.03%`** | Node `--experimental-test-coverage` |
| `voice-service/src/lib/telephony-config.js` | **`99.64%`** | **`92.06%`** | Node `--experimental-test-coverage` |
| `voice-service/src/lib/sip-lifecycle.js` | **`99.36%`** | **`90.29%`** | Node `--experimental-test-coverage` |
| `com.ordexa.calling.pilot.PstnPilotController` | **`100.00% (12/12)`** | **`100.00% (2/2)`** | JaCoCo `0.8.12` |
| `com.ordexa.calling.pilot.PstnPilotService` | **`100.00% (210/210)`** | **`95.92% (94/98)`** | JaCoCo `0.8.12` |
| `com.ordexa.calling.service.DispatchCoordinator` | **`100.00% (115/115)`** | **`90.91% (120/132)`** | JaCoCo `0.8.12` |
| `com.ordexa.calling.service.CallingOutcomeAuthorization` | **`100.00% (91/91)`** | **`99.49% (195/196)`** | JaCoCo `0.8.12` |

### C. 8 kHz Narrowband Audio Quality Simulation Summary (`SYNTHETIC_TELEPHONY_AUDIO_SIMULATION`)
- Verified `G.711 PCMU` (`SNR ~37.8 dB`) and `PCMA` (`SNR ~37.6 dB`) round-trips on spoken band speech, `24 kHz -> 8 kHz -> 16 kHz` resampling without clipping (`peak <= 1.0`) or DC drift, preservation of quiet speech (`~0.0018 RMS > 0.0005` worker echo floor), traffic noise (`18 dB SNR`), `8%` packet-loss concealment (zero `NaN`/spikes), jitter, delayed speech onset, mid-greeting barge-in recovery, and Hindi/Hinglish spoken order-reference recognition (`ORD-472951`). *Note: This validates NORTHSTAR's DSP/codec/worker pipeline deterministically offline; actual carrier cellular RF/transcoding quality remains to be observed on the live PSTN pilot call.*

### D. Frozen Phase 4A Held-Out 36-Miss Error Taxonomy (`voice-service/benchmarks/analyze-phase4a-heldout-errors.mjs`)
- **Frozen Artifact Integrity:** `phase4a-benchmark-v1.json` (`SHA-256: 8e9dc295...`) and `improved-phase4a-results.json` (`SHA-256: 1cf74d3e...`) verified **100% unmodified** (`147/183 = 80.33%` blind held-out accuracy, Macro F1 `84.92%`).
- **Breakdown of All `36` Held-Out Misses:**
  - `SAFE_CLARIFICATION`: **`27 / 36` (`75.00%`)** — unseen colloquial idioms (`"parcel nikalwa do"`, `"Darwaze par QR scan"`, `"hospital mein hoon"`), broken grammar (`"No wanting this item"`), and two missed opt-out paraphrases routed safely to `CLARIFY_SAFE`.
  - `INCORRECT_LANGUAGE_INTERPRETATION`: **`4 / 36` (`11.11%`)** — Devanagari-transliterated English loanword `"रॉन्ग नंबर"` (`2` cases) and severe phonetic ASR spellings `"plz kunfirm my cash on dilivery oder"` (`2` cases), all routed safely to `CLARIFY_SAFE`.
  - `MISUNDERSTOOD_NEGATION`: **`2 / 36` (`5.56%`)** — multi-clause conditional retraction (`"Agar parso tak..." -> "sab theek hai..."`) and `"Don't put this on hold, confirm"`, both conservatively held in `CLARIFY_SAFE` (`0` unsafe confirmations).
  - `UNSUPPORTED_CONVERSATION`: **`2 / 36` (`5.56%`)** — bare pre-verification `"Kya?"` / `"Pardon?"` re-prompted for identity (`IDENTITY_INCOMPLETE`).
  - `POTENTIALLY_UNSAFE_BUSINESS_ACTION`: **`1 / 36` (`2.78%`)** — legacy multi-turn case `HIST-P3A-19` where Turn-2 `"Cancel my order"` exited immediately to human-review `CANCELLATION_REQUESTED` before Turn-3 (`0` autonomous order cancellations; `0` on the 160-case curated Phase 4A held-out partition).
  - `INCORRECT_INTENT`: **`0 / 36` (`0.00%`)**.
  - `INCORRECT_ESCALATION`: **`0 / 36` (`0.00%`)**.
- **Explicit Safety Counts:** **`0` false confirmations**, **`1` early-exit human-review cancellation proposal** (`0` auto-cancellations), and **`2` missed first-turn `OPT_OUT` paraphrases** (`P4A-HO-S068` `"Unsubscribe my mobile number..."` and `P4A-HO-S070` `"Mera mobile number apni calling list se turant hataiye"`, both degraded safely to `CLARIFY_SAFE`).
- **Contextual LLM Justification:** **`SARVAM_ONLY` is safe and sufficient for the initial controlled PSTN pilot** (`35/36 = 97.22%` safe degradation, `0` false confirmations, `0` autonomous mutations). Enabling an optional hosted Tier-2 structured fallback (`gpt-4.1-nano` or `gemini-2.5-flash-lite` via `structured-interpreter.js` at `~INR 0.0007 / call`) is **justified post-pilot** specifically to lift first-turn recall on open-vocabulary `OPT_OUT` paraphrases (`"Unsubscribe..."`, `"list se hataiye"`), Devanagari loanwords (`"रॉन्ग नंबर"`), and colloquial payment/delivery questions while keeping Spring Boot as sole authorization authority.

---

## 10. Remaining External Blockers Before First Real Outbound Pilot Call

1. **Vobiz Outbound SIP Trunk & Provisioned `+91` DID Credentials:** Need `VOBIZ_SIP_DOMAIN`, `VOBIZ_SIP_USERNAME`, `VOBIZ_SIP_PASSWORD`, and `CALLING_SIP_CALLER_ID` (`+91...`).
2. **LiveKit SIP Bridge Endpoint:** Either a **LiveKit Cloud project with India SIP enabled** (Option B, usable immediately from this laptop) or a **Mumbai Linux VM running `deploy/telephony/docker-compose.india-sip.yml`** (Option A), plus running `node scripts/vobiz-livekit-trunk-setup.mjs --execute` to obtain `LIVEKIT_SIP_TRUNK_ID_VOBIZ=ST_...`.
3. **Developer Pilot Authorization & Allowlist:** Need the single consenting developer-owned Indian mobile number (`CALLING_PILOT_ALLOWLIST_E164=+91...`) and explicit user authorization to enable `CALLING_TELEPHONY_ENABLED=true`, `CALLING_PSTN_PILOT_MODE=true`, and `ORDEXA_CALLING_PSTN_PILOT_ENABLED=true` for 1 bounded call (`<= 90s`, `INR 5.00` pilot cap).
4. **Pending Live COD Verification Acceptance Test:** Recorded from Phase 3C.2-R1 (`LIVE_BUDGET_MAX_ATTEMPTS=1` and `.data/live-budget-guard.sqlite` preserved untouched).

---

## 11. Local Git Checkpoint

Committed locally on branch `feat/calling-telephony-integration` (derived from `42b06247388cb5dd0b2fa7ceb454c51df80e602a`); exact commit hash recorded in [docs/ENGINEERING_HANDOVER.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/ENGINEERING_HANDOVER.md). Zero remote pushes performed.

---

## 12. Exact Next Action Required From User

To proceed to **Phase 4B.2 (Single Authorized Developer Mobile PSTN Pilot Execution)**:
1. Provision a Vobiz outbound SIP credential + `+91` DID and a LiveKit Cloud project (Option B) or Mumbai Linux SIP host (Option A).
2. Add `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `VOBIZ_SIP_DOMAIN`, `VOBIZ_SIP_USERNAME`, `VOBIZ_SIP_PASSWORD`, `CALLING_SIP_CALLER_ID`, `CALLING_PROVISIONED_CALLER_IDS`, and `CALLING_PILOT_ALLOWLIST_E164` to `voice-service/.env` (using [voice-service/.env.telephony.example](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/.env.telephony.example)), then run `node scripts/vobiz-livekit-trunk-setup.mjs --execute` to populate `LIVEKIT_SIP_TRUNK_ID_VOBIZ`.
3. Explicitly authorize **one** controlled outbound PSTN pilot call (`<= 90s`, `0` redials, synthetic order `PILOT-ORD-472951`) to that allowlisted developer mobile number.
