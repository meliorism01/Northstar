# NORTHSTAR — Phase 3C.1 Live Provider Readiness Report

**Date:** 19 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-live-provider-validation`  
**Phase 3C.1 Implementation Checkpoint:** `f8b946f6dddb65ecf6a08d2e6c61405570bc9bb3`  
**Prior Phase 3B Baseline:** `1f09c3a778b7ffe4b9a11e68743b5f03a372a496` (handover `046d0b0`, `feat/calling-real-voice-runtime`)

---

## 1. Selected Models & SDK Compatibility Evidence

Target live microphone pipeline on this workstation:

`Browser Mic (48 kHz AEC/NS/AGC)` → `Local LiveKit SFU (ws://127.0.0.1:7880)` → `Silero ONNX VAD (8 kHz)` → `Sarvam saaras:v4 Streaming STT (16 kHz mono PCM16, mode=codemix)` → `NORTHSTAR 13-State Deterministic Engine` → `Sarvam bulbul:v4-flash Streaming TTS (24 kHz linear16, speaker=simran_enhi_customer)` → `Browser WebRTC Playback`.

### Direct Inspection of Pinned `@livekit/agents-plugin-sarvam@1.2.6`

Inspecting `voice-service/node_modules/@livekit/agents-plugin-sarvam/dist/stt.js` and `dist/tts.js` against official Sarvam documentation (`docs.sarvam.ai`) uncovered five concrete incompatibilities with v4 models:

1. **Dropped `codemix` mode on `saaras:v4`:** `stt.js` only branches on `saaras:v3` and `saaras:v2.5`; passing `saaras:v4` falls through to legacy `saarika` query construction and omits `mode=codemix`.
2. **Hardcoded `maxRetry = 32`:** `stt.js` hardcodes `32` reconnect retries (`defaultConnOptions`), violating our `0`-retry controlled test boundary.
3. **`language_probability` conflated with ASR `confidence`:** `stt.js` sets `alternatives[0].confidence = td.language_probability ?? 0`. On Hinglish code-mixed utterances where `language_probability` is `0.55–0.75` (or `null -> 0`), `CallingIntentPolicy.java` (`confidence < 0.90` veto when non-null) would falsely reject valid confirmations.
4. **Invalid speaker & legacy payload on `bulbul:v4-flash`:** `tts.js` only checks `model === "bulbul:v3"`, falling back to legacy `bulbul:v2` defaults (`speaker: "anushka"`, `enable_preprocessing: false`) and failing to validate v4 `<voice>_<lang>_<style>` persona identifiers vs v3's 37-speaker enum.
5. **Delayed barge-in cancellation:** `tts.js` sends `{"type":"flush"}` and waits up to `1,000 ms` on stream close instead of immediately aborting playback on customer barge-in.

### Implemented Adapter (`voice-service/src/lib/sarvam-adapters.js`)

Without upgrading `@livekit/agents` or introducing new runtime dependencies, `SarvamStreamingSTT` and `SarvamStreamingTTS` implement the official `@livekit/agents` `stt.STT` / `tts.TTS` interfaces directly over `wss://api.sarvam.ai`:

- **STT (`saaras:v4` default, `saaras:v3` explicit compatibility):** Connects to `/speech-to-text/ws` with `api-subscription-key`, `model=saaras:v4`, `mode=codemix`, `sample_rate=16000` (or `8000`), `input_audio_codec=pcm_s16le`, `vad_signals=true`, `flush_signal=true`, and `maxRetry=0`. Preserves full Indian BCP-47 locales (`hi-IN`, `en-IN`, etc.), buffers early handshake frames, and never maps `language_probability` onto ASR transcript `confidence`.
- **TTS (`bulbul:v4-flash` default with `simran_enhi_customer`, `bulbul:v3` explicit compatibility with `priya` / 37-speaker validation):** Connects to `/text-to-speech/ws?model=...&send_completion_event=true` with `output_audio_codec=linear16` (`24,000 Hz` default), `pitch=0.0`, `loudness=1.0` on v4-flash (and `temperature=0.6` on v3). Rejects cross-version speaker mismatches (`INCOMPATIBLE_TTS_SPEAKER`) and unsupported models (`UNSUPPORTED_STT_MODEL` / `UNSUPPORTED_TTS_MODEL`) fail-closed with zero silent substitution. Aborts open WebSockets immediately (`ws.terminate()`, verified `<5 ms`) on mid-speech barge-in.
- **Mixed-Script `codemix` Parity:** Added mixed Devanagari + English `saaras:v4` `codemix` patterns (e.g., `"हाँ, order confirm कर दो।"`, `"नहीं, order cancel कर दो।"`) to both `voice-service/src/lib/intent-recognizer.js` and `server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java`.

---

## 2. Corrected Pricing & Controlled Test Cost Estimate

Verified against `https://www.sarvam.ai/api-pricing` (snapshot `2026-12-19` in `voice-service/src/lib/usage-cost.js`):

| Component | Published Pay-As-You-Go Rate | Unit Rate in Estimator |
|---|---|---|
| Sarvam Streaming STT (`saaras:v4`, `saaras:v3`) | **INR 0.49 / minute** (per-second billing) | `INR 0.008167 / second` |
| Sarvam `bulbul:v4-flash` TTS | **INR 2.00 / 1,000 characters** | `INR 0.0020 / character` |
| Sarvam `bulbul:v3` TTS (compatibility) | **INR 3.00 / 1,000 characters** | `INR 0.0030 / character` |
| Contextual LLM (`SARVAM_ONLY` profile) | Disabled (`0` requests) | `INR 0.00` |
| Local LiveKit SFU (`ws://127.0.0.1:7880`) | Self-hosted loopback binary | `INR 0.00` |
| Telephony / SIP | Disabled (`TELEPHONY_DISABLED`) | `INR 0.00` |

### Controlled Initial Single-Attempt Budget (`INITIAL_CONTROLLED_TEST_LIMITS`)

- **Bounds enforced in persistent SQLite WAL (`live-budget-guard.sqlite`):** `maxConcurrentSessions = 1`, `maxAuthorizedAttempts = 1`, `maxSessionDurationSeconds = 90`, `maxProviderRetries = 0`, `maxLlmRequests = 0`, `maxAudioSeconds = 75`, `maxTtsCharacters = 1,200`, `LIVE_BUDGET_LIMIT_INR = 0` (until authorized).
- **Conservative Worst-Case Exposure (90s continuous billable STT + 1,200 billable TTS chars):**
  - STT: `90 s × (INR 0.49 / 60 s) = INR 0.735`
  - TTS (`bulbul:v4-flash`): `1,200 chars × (INR 2.00 / 1,000) = INR 2.400`
  - **Worst-case single-attempt exposure:** **`INR 3.135`** (pre-session SQLite reservation: **`INR 3.25`**; typical 45s / 650-char call: **`~INR 1.67`**) — well within the **`INR 5.00`** planning allowance target.
- **Accounting Distinction:** Application-level reservations (`reserved_inr`) and post-call estimates (`ESTIMATED_UNRECONCILED`) bound local worker admission and mid-call cutoffs, **not** provider-side billing; actual charges are determined solely by Sarvam's server-side meter.

---

## 3. Workspace Credential Readiness (Variable Names Only)

Audited across `server/.env`, `server/target/phase0/voice-lab.env`, and `voice-service/.env` via `inspectCredentialReadiness` (`voice-service/src/lib/env-loader.js`):

| Category | Variable Name | Status | Placeholder | Valid | Requirement (`SARVAM_ONLY` Local Mic Test) |
|---|---|---|---|---|---|
| Local LiveKit Dev | `LIVEKIT_URL` | Present (`voice-lab.env`) | false | true (`ws://127.0.0.1:7880`) | **Required** |
| Local LiveKit Dev | `LIVEKIT_API_KEY` | Present (`voice-lab.env`) | false | true | **Required** |
| Local LiveKit Dev | `LIVEKIT_API_SECRET` | Present (`voice-lab.env`) | false | true (`>=32` chars) | **Required** |
| Internal Security | `CALLING_WEBHOOK_SECRET` | Present (`server/.env`) | false | true | **Required** |
| Internal Security | `CALLING_EVIDENCE_SECRET` | Present (`voice-lab.env`) | false | true (distinct from webhook) | **Required** |
| Sarvam Inference | `SARVAM_API_KEY` | **Missing** (`voice-service/.env` absent) | false | false | **Required** (user must add) |
| Optional OpenAI | `OPENAI_API_KEY` | Missing | false | false | **Optional** (not needed in `SARVAM_ONLY`) |
| LiveKit Cloud | `wss://*.livekit.cloud` | Not configured | — | — | **Not needed** (local `livekit-server.exe` verified) |
| Telephony / SIP | `LIVEKIT_SIP_TRUNK_ID_VOBIZ` / `_TWILIO` | Missing | false | false | **Disabled** (`TELEPHONY_DISABLED`) |

**Confirmation:** The first human browser microphone test runs end-to-end on local `livekit-server.exe` (`ws://127.0.0.1:7880`) **without** LiveKit Cloud or SIP credentials. Zero credentials were imported from any older repository, and zero paid inference was executed.

---

## 4. `SARVAM_ONLY` Profile & Real Audio Pipeline Hardening

1. **Explicit `SARVAM_ONLY` Profile (`providers.js`, `livekit-worker.js`, `agent.js`):** Default live profile uses `saaras:v4` + `bulbul:v4-flash` + Silero VAD + deterministic dialogue engine with `llmEnabled: false` (`buildLLM()` returns `undefined`; `OPENAI_API_KEY` not required). Unrecognized utterances trigger at most 2 bounded clarifications (`CLARIFY_INTENT`) before proposing `UNCERTAIN` (`REQUIRES_HUMAN_REVIEW`), never converting unknown speech into `CONFIRMED`. `SARVAM_OPENAI_HYBRID` remains selectable for later LLM comparison.
2. **Audio Resampling & Browser Capture:** Browser microphone requests `echoCancellation: true`, `noiseSuppression: true`, `autoGainControl: true`, `channelCount: 1`, `sampleRate: 16000`. Worker `RoomIO` requests `16 kHz` 1-channel input and `24 kHz` 1-channel output, while `convertFrameToMonoPcm16` deterministically downmixes multi-channel WebRTC Opus (`48 kHz` stereo) to `16 kHz` mono PCM16 in `50 ms` (`800`-sample) frames.
3. **Dual Self-Echo Protection & Pause Tolerance:**
   - *Acoustic gate (`livekit-worker.js` + `sarvam-adapters.js`):* Suppresses low-energy speaker bleed (`RMS < 0.028` during active TTS playout + `180 ms` room reverb tail) while permitting sustained (`>=2` frame) higher-energy human barge-in.
   - *Lexical gate (`isLikelyAgentEcho` in `intent-recognizer.js`):* Drops transcripts matching `>=60%` (`>=4` tokens) of the agent's own last prompt (`ECHO_IGNORED`) without consuming clarification or turn budget.
   - *Pause & filler tolerance:* Live endpointing uses `minEndpointingDelay = 0.45s` / `maxEndpointingDelay = 1.1s`, and short fillers (`"ek minute"`, `"one second"`, `"hmm"`) return `FRAGMENT_IGNORED`, preserving the 16-turn contract.

---

## 5. Synthetic Laboratory Isolation Proof (`APPLIED / CONFIRMED`)

Investigation of the Phase 3B/3C.1 `APPLIED / CONFIRMED` Voice Lab result confirms complete canonical data isolation:

1. **Code-Path Proof:** `CallingWebhookController.receiveProviderCallback` checks `voiceLabService.isLabRoom(roomName)` (`voice-lab-*`) **before** `CallingWorkflowService` is ever invoked. `VoiceLabService` injects **zero** JPA repositories (`OrderRepository`, `CustomerRepository`, `CallSessionRepository`, `CallAttemptRepository`, `CallDispatchRepository` are all absent from its constructor) and mutates only `ConcurrentHashMap<UUID, LabSessionState>` in JVM heap memory.
2. **Automated Database Snapshot Proof (`VoiceLabCanonicalIsolationIntegrationTest.java`):** Provisions a real merchant workspace owning a canonical COD order with the **exact same order number `ORD-472951`**, snapshots row counts and contents across all **14 canonical tables** (`orders`, `order_items`, `order_status_history`, `customers`, `customer_behavioural_events`, `customer_calling_preferences`, `call_sessions`, `call_attempts`, `call_dispatches`, `call_events`, `call_transcripts`, `rto_risk_assessments`, `intervention_recommendations`, `intervention_audit_events`), executes both `OFFLINE_DETERMINISTIC` and signed WebRTC `voice-lab-*` `APPLIED / CONFIRMED` flows, and proves **bit-for-bit equality** before and after (`realOrder.orderStatus` remains `"CREATED"`, `0` new rows in any canonical table).

---

## 6. Verification & Coverage Results

- **Java 21 Maven + PostgreSQL (`:5433`):** `397` discovered, **`396 / 396` executed passed**, `0` failures, `1` Docker Testcontainers skip (includes all Phase 2A–3A suites, `175/175` multilingual TSV cases, `VoiceLabAndSpokenReferenceTest`, and `VoiceLabCanonicalIsolationIntegrationTest`).
  - **JaCoCo Coverage:** `VoiceLabController` `100.00%` line; `VoiceLabService` **`92.70%` branch / `100.00%` line**; `CallingIntentPolicy` **`92.39%` branch / `100.00%` line**; `CallingOutcomeAuthorization` **`99.49%` branch / `100.00%` line**; `SpokenReferenceNormalizer` **`91.27%` branch / `100.00%` line**; `CallingSimulatorService` **`100.00%` branch / `100.00%` line**.
- **Node 24 Voice Service (`8` suites):** **`46 / 46` passed** (`0` failures), including real `livekit-server` + headless Edge WebRTC E2E and all 5 new `phase3c1-sarvam-live-readiness.test.js` suites.
  - **Node Coverage:** Overall `97.31%` line / `86.51%` branch / `96.03%` funcs; newly added/updated Phase 3C.1 modules: `env-loader.js` **`100.00%` line / `95.83%` branch**, `usage-cost.js` **`98.72%` line / `92.11%` branch**, `agent.js` **`98.41%` line / `93.91%` branch**, `intent-recognizer.js` **`99.53%` line / `91.60%` branch**, `server.js` **`91.84%` line / `90.10%` branch**, `sarvam-adapters.js` **`99.09%` line / `85.57%` branch / `98.51%` funcs** (remaining branches are defensive socket-close nullish guards).
- **Browser WebRTC `/dev/voice-lab` E2E (`verify-voice-lab-ui.mjs`):** Passed (`433` RTP packets / `99,059` bytes received, `0` packet loss, `Rohan Verma / Kaveri Crafts / Handwoven Cotton Kurta Set / INR 1,499 / ORD-472951` verified with zero reference disclosure, `LIVE_PROVIDER_WEBRTC` `SARVAM_ONLY` fail-closed without demanding `OPENAI_API_KEY`, `sessionStorage` diagnostic survival across refresh, `0` page errors). *(Synthetic audio envelope over real WebRTC; human audibility and real cloud ASR remain to be validated in the authorized human mic test.)*
- **Frontend Production Build & Phase 0 Smoke:** `vite build` passed; `22 / 22` `browser-smoke.mjs --ocr` checks and `verify-calling-ui.mjs` passed on clean `SANDBOX` / `DRY_RUN` services (`/v1/dev/voice-lab/readiness` returns `404` when disabled).

---

## 7. Exact User Instructions for Authorized Human Microphone Test

1. **Create `C:\Users\kanav\OneDrive\Desktop\Northstar-v2\voice-service\.env`** with your Sarvam credential and approved initial spend allowance (`INR 5` covers 1 bounded 90-second attempt with worst-case exposure `INR 3.135`):
   ```ini
   VOICE_PROVIDER_PROFILE=SARVAM_ONLY
   SARVAM_API_KEY=<paste-your-sarvam-api-subscription-key>
   SARVAM_STT_MODEL=saaras:v4
   SARVAM_TTS_MODEL=bulbul:v4-flash
   SARVAM_SPEAKER=simran_enhi_customer
   LIVE_BUDGET_LIMIT_INR=5
   ```
2. **Start Local SFU + Live Worker + Dev Voice-Lab Flags (PowerShell 5.1 from repo root):**
   ```powershell
   .\scripts\voice-lab-stack.ps1 start -RuntimeMode LIVE_PROVIDER_WEBRTC
   ```
   *(Ensure the gateway `:3104` is started with `$env:NODE_ENV='development'; $env:VOICE_LAB_ENABLED='true'` and `voice-lab.env` loaded, and Spring Boot `:8080` is started with `$env:CALLING_VOICE_LAB_ENABLED='true'` and `voice-lab.env` loaded.)*
3. **Open `http://127.0.0.1:5173/dev/voice-lab`** (logged in as workspace `ADMIN`), select **`3. LIVE PROVIDER WEBRTC`** + **`Real Browser Microphone`**, click **`Enable Audio`** + **`Grant Mic`**, click **`Start Conversation`**, and follow the 9-step guided script displayed directly in the laboratory UI (`Rohan Verma`, `ORD-472951`, amount/delivery questions in Hinglish, mid-speech barge-in, explicit confirmation, and **`Stop & Cleanup`**).
4. **Stop Local Lab Stack Afterward:** `.\scripts\voice-lab-stack.ps1 stop` (or click **Emergency Shutdown** in `/dev/voice-lab` at any time).
