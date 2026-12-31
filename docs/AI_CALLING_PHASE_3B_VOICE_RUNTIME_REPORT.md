# NORTHSTAR — Phase 3B Real Voice Runtime Integration, Provider Readiness & WebRTC Voice Laboratory Report

**Date:** 19 December 2026 (Asia/Kolkata)  
**Active Branch:** `feat/calling-real-voice-runtime`  
**Verified Phase 3B Implementation Commit:** `1f09c3a778b7ffe4b9a11e68743b5f03a372a496` (branched from verified Phase 3A handover `0b8c4d2` / code `92d498a5a85a0fcbc5abd04246159107db2351cc`)  
**Operating Mode:** Local `SANDBOX` / `DRY_RUN` (`CALLING_PROVIDER=SANDBOX`, `CALLING_DISPATCH_MODE=DRY_RUN`, `liveCallsEnabled: false`, `LIVE_BUDGET_LIMIT_INR=0`, zero paid inference, zero external SIP/PSTN calls)

---

## Component Status Classification

| Component | Classification | Scope & Verification Basis |
|---|---|---|
| **Local LiveKit SFU (`livekit-server.exe` v1.14.1 loopback)** | **IMPLEMENTED AND VERIFIED** | Official Windows `amd64` native binary provisioned locally (`127.0.0.1:7880`), exercised end-to-end with real browser WebRTC RTP media. |
| **LiveKit Node Worker & Native RTC (`@livekit/agents@1.2.6`, `@livekit/rtc-node@0.13.25`)** | **IMPLEMENTED AND VERIFIED** | Real `AgentServer`, child `JobProcExecutor`, `RoomIO` track publish/subscribe, duplicate worker PID lock, and duplicate room admission block verified on Node `v24.19.0`. |
| **Local Silero ONNX VAD (`@livekit/agents-plugin-silero@1.2.6`)** | **IMPLEMENTED AND VERIFIED** | Local 2 MB ONNX Silero VAD (`8000 Hz`, `onnxruntime-node@1.21.0`) prewarmed and verified inside real worker processes. |
| **Browser Voice Laboratory (`/dev/voice-lab` + `/api/v1/dev/voice-lab`)** | **IMPLEMENTED AND VERIFIED** | Dual frontend/backend dev-only guards, single-session lease, 120s room-scoped JWTs, 4 explicit modes, RTP stats, and sanitized export verified in headless Microsoft Edge. |
| **Spoken Order-Reference Normalization (`spoken-reference.js` + `SpokenReferenceNormalizer.java`)** | **IMPLEMENTED AND VERIFIED** | Spelled letters, English/Hindi/Hinglish/Devanagari digit words, `"double"`/`"triple"`, and hyphen/space variants verified across Node and Java without weakening security. |
| **Non-Sensitive Static Phrase Audio Cache (`phrase-cache.js`)** | **IMPLEMENTED AND VERIFIED** | Static template allowlist + deep-copied `AudioFrame` streams verified; grounded merchant/order prompts strictly blocked from caching. |
| **Usage, Cost & SQLite Live-Budget Guard (`usage-cost.js`)** | **IMPLEMENTED AND VERIFIED** | Per-provider unit accounting, dated INR/USD pricing (`2026-12-18`), persistent SQLite WAL reservation ledger (`0.00 INR` default), and emergency kill-switch verified. |
| **Fake Streaming Providers (`DeterministicStreamingSTT` / `LLM` / `TTS`)** | **SIMULATED** | Extend real `@livekit/agents` abstract `STT` / `LLM` / `TTS` base classes over real WebRTC PCM `AudioFrame`s, but model inference itself is deterministic/simulated (does not establish real ASR accuracy or human voice naturalness). |
| **Cloud Speech & LLM Plugins (`Sarvam saaras:v3`, `bulbul:v3`, `OpenAI gpt-4o-mini`, `ElevenLabs`)** | **IMPLEMENTED BUT UNVERIFIED** | Installed (`1.2.6`), SDK constructor/streaming signatures verified and wired, but live cloud inference was not executed because paid provider calls are disabled in Phase 3B. |
| **LiveKit Semantic Turn Detector (`MultilingualModel`) & Local `Qwen3-VL-2B` CPU** | **BLOCKED** | `MultilingualModel` requires a ~500 MB HuggingFace model download and `Qwen3-VL-2B` FP32 exceeds available RAM (`~2.79 GiB` free of `15.73 GiB` total); kept disabled offline. |
| **External SIP / PSTN Telephony (`SipClient.createSipParticipant`)** | **BLOCKED** | Intentionally hard-disabled (`TELEPHONY_DISABLED` / `DRY_RUN`) per safety constraints. |

---

## 1. Actual Runtime Dependencies & Versions

- **Runtime:** Node.js `v24.19.0`, npm `11.17.0`, Java `21.0.13.1`, PostgreSQL `18.7`, Microsoft Edge Headless (`msedge.exe` Chromium).
- **Local SFU Binary:** `livekit-server` **`v1.14.1`** (`livekit_1.14.1_windows_amd64.zip`, official native Windows `amd64` release).
- **Voice Service (`voice-service/package.json` + `voice-service/package-lock.json`):**
  - `@livekit/agents`: `1.2.6`
  - `@livekit/rtc-node`: `0.13.25` (`@livekit/rtc-win32-x64-msvc` native N-API WebRTC bindings)
  - `@livekit/agents-plugin-silero`: `1.2.6` (`onnxruntime-node@1.21.0`)
  - `@livekit/agents-plugin-sarvam`: `1.2.6`
  - `@livekit/agents-plugin-openai`: `1.2.6` (`openai@6.8.1`)
  - `@livekit/agents-plugin-elevenlabs`: `1.2.6`
  - `@livekit/agents-plugin-livekit`: `1.2.6`
  - `livekit-server-sdk`: `2.15.1`
  - `zod`: `3.25.76`
- **Frontend (`package.json` + `package-lock.json`):**
  - `livekit-client`: `2.18.2` (`^2.15.1` resolved and locked), `react`: `18.3.1`, `vite`: `6.4.6`.

---

## 2. Root Cause of Previous WebRTC & SDK Blockers

Inspection of the Phase 3A baseline and installed `@livekit/agents@1.2.6` source uncovered **eight concrete blockers**:
1. **Uninstalled & skewed `voice-service/package.json`:** `voice-service` had no `node_modules` or `package-lock.json`, mixed `"^1.2.6"` (`1.12.1` on npm) with exact `"1.2.6"` on `@livekit/agents-plugin-elevenlabs` (causing peer-dependency `ERESOLVE` conflicts), and omitted required peer dependencies `@livekit/rtc-node@^0.13.25` and `zod@^3.25.76`.
2. **Missing local SFU server:** No Docker daemon was installed locally, and the native `livekit-server.exe` Windows binary had not yet been provisioned.
3. **Missing `export default` & unawaited `completion` in `livekit-worker.js`:** `@livekit/agents`'s child `job_proc_lazy_main.js` dynamically imports the worker file and requires `module.default` (`isAgent(module.default)`); previously `livekit-worker.js` had no `default` export, did not await `started.completion` inside `entry(jobCtx)`, and did not invoke `jobCtx.shutdown('session_completed')` during cleanup.
4. **Uninitialized SDK logger:** Direct instantiation of `AgentServer`, `SpeechStream`, `SynthesizeStream`, or `LLMStream` outside `cli.runApp` threw `TypeError: logger not initialized` until `initializeLogger` was invoked.
5. **Top-level `@livekit/agents-plugin-livekit` `InferenceRunner` side effect:** Importing `@livekit/agents-plugin-livekit` unconditionally at worker boot registered `EOURunnerEn` into `@livekit/agents`'s global `InferenceRunner` registry, causing `cli.runApp` to spawn `inference_proc_lazy_main.js` and crash looking for offline ~500 MB `livekit/turn-detector/onnx/model_q8.onnx` weights. Resolved by lazy-loading `@livekit/agents-plugin-livekit` only when `CALLING_SEMANTIC_TURN_DETECTOR === 'true'`.
6. **Mismatched `AgentSession` event names & 3s AEC interruption blackout:** `livekit-worker.js` listened to `'user_speech_started'` (non-existent in `@livekit/agents@1.2.6`, where real events are `'user_state_changed'`, `'user_input_transcribed'`, `'agent_state_changed'`, `'metrics_collected'`, and `'error'`), and inherited `defaultAgentSessionOptions.aecWarmupDuration = 3000` ms (suppressing interruptions during the first 3 seconds) plus a 500 ms default endpointing delay.
7. **Provider option & streaming bugs:** `OpenAI.STT.stream()` throws unless wrapped in `stt.StreamAdapter(baseStt, vad)`; `OpenAI.LLM` ignored `maxTokens: 90` (actual field is `maxCompletionTokens: 90`); and turn detection needed `'vad'` with local Silero ONNX by default offline.
8. **Dialogue 16-turn off-by-one & mid-speech barge-in race in `agent.js`:** `turns.length + 2 < maxTotalTurns` prematurely rejected valid 16-turn dialogues at turn 14 (`<=` required), and interrupting an in-progress `AGENT` prompt before `speak()` returned left `listening = false` and dropped the started `AGENT` turn, breaking alternating `AGENT`/`CUSTOMER` turn pairing.

---

## 3. Implemented Changes

- **Voice Worker & Runtime (`voice-service/src/livekit-worker.js`, `voice-service/profiles/northstar-cod-verify/agent.js`):**
  - Exported default `defineAgent({ prewarm, entry })`, awaited session completion, wired `jobCtx.shutdown('session_completed')`, hooked real `AgentSessionEventTypes`, set `aecWarmupDuration: 0` and `endpointing: { minDelay: 0.15, maxDelay: 0.6 }`, fixed the 16-turn `<=` boundary and mid-speech barge-in turn commit, and added `acquireWorkerProcessLock` + `ACTIVE_ROOM_ADMISSIONS` duplicate-room protection.
- **Provider Readiness & Real Base-Class Fake Streaming Adapters (`voice-service/src/lib/providers.js`):**
  - Implemented `PROVIDER_COMPATIBILITY_MATRIX`, strict fail-closed `resolveVoiceRuntimeReadiness` (refusing silent fallback from `LIVE_PROVIDER_WEBRTC` to fake mode), and `DeterministicStreamingSTT`, `DeterministicFallbackLLM`, and `DeterministicStreamingTTS` extending `@livekit/agents`'s real abstract `stt.STT`, `llm.LLM`, and `tts.TTS` classes over genuine PCM `AudioFrame`s.
- **Spoken Reference Normalization (`voice-service/src/lib/spoken-reference.js`, `SpokenReferenceNormalizer.java`, `CallingIntentPolicy.java`):**
  - Added deterministic normalization for spelled letters (`O R D`), English/Hindi/Hinglish/Devanagari digit words (`zero`/`shunya`/`शून्य`..`ninety`, Devanagari `०`–`९`, `"double"`/`"triple"`), and spoken separators (`dash`/`hyphen`/`डैश`) plus unhyphenated agent-disclosure leak detection.
- **Low-Latency Static Phrase Cache & Telemetry (`voice-service/src/lib/phrase-cache.js`, `voice-service/src/lib/telemetry.js`):**
  - Implemented allowlist-enforced static phrase audio caching (`STATIC_ALLOWED_PROMPT_TEXTS`, deep-copied `Int16Array` frames, zero pre-playout buffering on cache miss via background warm) and correlated worker monotonic + browser WebRTC clock-domain telemetry.
- **Usage, Cost & Live Budget Guard (`voice-service/src/lib/usage-cost.js`):**
  - Implemented itemized STT/LLM/TTS/LiveKit/PSTN usage accounting, dated INR/USD cost estimation (`ESTIMATED_UNRECONCILED`), and a SQLite WAL `openLiveBudgetGuard` (`cumulativeSpendingLimitInr: 0` default, 1 active session cap, mid-call bounds, emergency shutdown).
- **Isolated Browser Voice Laboratory (`/dev/voice-lab`):**
  - Added `voice-service/src/lib/voice-lab-gateway.js`, `VoiceLabDtos.java`, `VoiceLabService.java`, `VoiceLabController.java` (`/api/v1/dev/voice-lab/**`, `@ConditionalOnProperty` default `false`, `@PreAuthorize("ADMIN")`, `prod` profile block, synthetic lab webhook routing in `CallingWebhookController` with zero DB writes), `src/services/api/voiceLabApi.js`, `src/pages/dev/VoiceLabPage.jsx`, `src/App.jsx`, and `scripts/voice-lab-stack.ps1`.

---

## 4. Provider Compatibility Matrix

| Stage | Provider & Package | Verified Model ID | Native Streaming | 8 kHz PSTN | Hindi / Hinglish / Code-Switch | Billing Unit & Dated Rate (`2026-12-18`) | Status |
|---|---|---|---|---|---|---|---|
| **VAD** | Silero (`@livekit/agents-plugin-silero@1.2.6`) | `silero-vad-onnx` | Yes | Yes (`8000 Hz`) | Acoustic speech boundary detector | Local CPU ONNX (INR 0) | **IMPLEMENTED AND VERIFIED** |
| **STT (Primary)** | Sarvam AI (`@livekit/agents-plugin-sarvam@1.2.6`) | `saaras:v3` (`mode: codemix`) | Yes (WS) | Yes | Purpose-built for Indian English, Hindi & Hinglish code-mix (22 languages) | Audio seconds (`INR 30 / hr` = `INR 0.00833/s`) | **IMPLEMENTED BUT UNVERIFIED** |
| **STT (Alt)** | OpenAI (`@livekit/agents-plugin-openai@1.2.6`) | `gpt-4o-mini-transcribe` / `gpt-4o-transcribe` | No (`StreamAdapter` + VAD required) | Yes | Multilingual, less predictable Hinglish script normalization | Audio minutes (`$0.003–$0.006 / min`) | **IMPLEMENTED BUT UNVERIFIED** |
| **Intent / LLM** | Northstar Fast-Path + OpenAI (`@livekit/agents-plugin-openai@1.2.6`) | Tier-1 rules + `gpt-4o-mini` (`maxCompletionTokens: 90`, `toolChoice: required`) | Yes | N/A | Tier-1 resolves >90% routine EN/HI/Hinglish turns in `<4 ms`; Tier-2 tool-only fallback | Tokens (`$0.15 / 1M in`, `$0.60 / 1M out`) | Tier-1 **VERIFIED**; Tier-2 OpenAI **UNVERIFIED** |
| **TTS (Primary)** | Sarvam AI (`@livekit/agents-plugin-sarvam@1.2.6`) | `bulbul:v3` (`priya` / `neha`) | Yes (WS) | Yes (`8000` & `24000 Hz`) | Native Indian voices, natural Hindi/English & `INR` pronunciation | Characters (`INR 15 / 10,000 chars`) | **IMPLEMENTED BUT UNVERIFIED** |
| **TTS (Alt)** | ElevenLabs (`@livekit/agents-plugin-elevenlabs@1.2.6`) | `eleven_turbo_v2_5` (`pcm_8000`) | Yes (WS) | Yes (`pcm_8000`) | Multilingual, ~4.5x higher per-character cost than Bulbul v3 | Characters (`~$0.08 / 1,000 chars`) | **IMPLEMENTED BUT UNVERIFIED** |
| **Turn EOU** | LiveKit (`@livekit/agents-plugin-livekit@1.2.6`) | `lk_end_of_utterance_multilingual` | Yes | Yes | Multilingual semantic EOU (~500 MB HF download) | Local CPU (disabled offline) | **BLOCKED** (RAM / no large model download) |
| **Lab Providers** | Northstar Fake (`voice-service/src/lib/providers.js`) | `fake:deterministic` | Yes | Yes | Deterministic scripted/energy STT + harmonic speech-envelope TTS | Local CPU (INR 0) | **SIMULATED** |

---

## 5. Selected Initial Voice Pipeline & Reasoning

**Selected Pipeline:** `Silero ONNX VAD (8 kHz)` → `Sarvam Saaras v3 STT (mode: codemix, WS)` → `Northstar Tier-1 Contextual Fast-Path` (+ selective `OpenAI gpt-4o-mini` tool-only Tier-2 fallback) → `Sarvam Bulbul v3 TTS (priya, WS, static phrase cache enabled)`.

- **Why:** Sarvam `saaras:v3` (`codemix`) and `bulbul:v3` provide native bidirectional WebSocket streaming, native 8 kHz telephony sample rates without resampling artifacts, Indian-accented English + Hindi + Hinglish code-switching, natural `INR` and Indian buyer-name pronunciation, and INR-denominated unit pricing (`~INR 0.40` combined STT+TTS per routine call vs `~INR 1.50+` on ElevenLabs/OpenAI audio), while Northstar's Tier-1 fast-path + static phrase cache eliminate LLM cost and greeting/closing TTS synthesis latency on >90% of routine turns.

---

## 6. Browser Voice Laboratory URL & Boundaries

- **URL:** `http://127.0.0.1:5173/dev/voice-lab`
- **Access & Safety Controls:**
  - Disabled by default in Spring Boot (`ordexa.calling.voice-lab.enabled: ${CALLING_VOICE_LAB_ENABLED:false}`) and Node gateway (`VOICE_LAB_ENABLED=false`), hard-blocked on `prod`/`production` profiles, gated on frontend by `import.meta.env.DEV || VITE_ENABLE_VOICE_LAB === 'true'`, and protected by workspace JWT + `ADMIN` RBAC.
  - Enforces 1 active lab session globally (120s room-scoped LiveKit participant JWT, `pagehide` keepalive cleanup, zero secret leakage, `REDACTED` diagnostic export, `TELEPHONY — DISABLED`, and zero silent fallback from `LIVE_PROVIDER_WEBRTC`).

---

## 7. Exact Windows Startup & Shutdown Instructions

```powershell
# 1. Start local loopback LiveKit SFU (127.0.0.1:7880) + LiveKit Voice Worker (LOCAL_WEBRTC_FAKE_PROVIDERS):
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/voice-lab-stack.ps1 start

# 2. Check LiveKit SFU & Worker status:
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/voice-lab-stack.ps1 status

# 3. Stop LiveKit Worker & LiveKit SFU cleanly (removes PID files & leaves zero orphan processes):
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/voice-lab-stack.ps1 stop
```

*(Standard Phase 0 core services `backend`, `voice`, `frontend`, and `ocr` continue to be managed via `server/target/phase0/start-service.ps1` and `stop-service.ps1`; to enable `/dev/voice-lab` on the local dev stack, load `server/target/phase0/voice-lab.env` before starting `backend` and `voice` in `SANDBOX` / `DRY_RUN` mode.)*

---

## 8. Real Local WebRTC Evidence

Verified in both `voice-service/test/real-webrtc-livekit.test.js` and live `/dev/voice-lab` browser UI automation (`verify-voice-lab-ui.mjs`) using `livekit-server.exe` (`v1.14.1`), `@livekit/agents` `AgentServer`, ONNX Silero VAD, and Headless Microsoft Edge (`msedge.exe`):

- **Signaling & Track Lifecycle:** Worker registered with `livekit-server.exe` (`127.0.0.1`), joined dispatched `voice-lab-*` room, subscribed to Edge's WebRTC `LocalAudioTrack`, and published worker response audio subscribed by Edge (`trackSubscribedCount = 1`, `trackState = "live"`).
- **Measured Browser WebRTC `RTCRtpReceiver.getStats()` & Decoded Audio (`real-webrtc-livekit.test.js`):**
  - `packetsReceived`: **`347`** RTP Opus packets
  - `bytesReceived`: **`78,211`** bytes
  - `packetsLost`: **`0`** (`jitter`: `0.001s`)
  - Browser WebAudio `AnalyserNode` `peakOutputEnergy`: **`0.16358`** RMS (non-silent harmonic speech-cadence audio)
  - Browser `playbackProgressedSec`: **`8.341s`**
- **Worker WebRTC Audio Consumption & Barge-In Recovery:**
  - Worker `DeterministicStreamingSTT` consumed **`839`** real WebRTC PCM `AudioFrame`s (`201,360` samples, `8.39s`, **`155` voiced frames**, `peakRms = 0.19216`), emitting `3` transcripts.
  - Worker `DeterministicStreamingTTS` emitted **`578`** WebRTC `AudioFrame`s across greeting, grounded COD prompt, interrupted delivery Q&A answer (`interruptedStreams = 1`), and Hindi confirmation closing.
  - Mid-speech barge-in interrupted active delivery-policy playback in **`0.858 ms`** (`interruptionCount = 1`), paired the started agent turn cleanly, authorized `CONFIRMED` (`workerResult = "APPLIED"`), played closing audio, and tore down room, browser, worker, and SFU with zero leaked processes.
- **Explicit Honesty Caveat:** While WebRTC ICE/DTLS/SRTP transport, Opus encoding/decoding, Silero ONNX VAD, and `AudioFrame` streaming are 100% real, STT/TTS model inference in this test used `SIMULATED` deterministic streaming adapters and synthetic harmonic voiced audio rather than human microphone speech or cloud ASR.

---

## 9. Conversation, Recipient Verification & Interruption Results

- **Spoken Order-Reference Usability & Normalization:**
  - Verified compact IDs (`ORD-1001`), spelled letters + digits (`O R D 1 0 0 1`), spoken separators + English number words (`O R D dash one zero zero one`, `O R D hyphen one double zero one`, `twenty four triple nine`), and Hindi/Hinglish/Devanagari number words & digits (`O R D ek shunya shunya ek`, `ओ आर डी डैश एक शून्य शून्य एक`, `ORD-१००१`).
  - Verified strict rejection of partial names (`Aarav`), similar names (`Aarav Sharma`), wrong digits (`ORD-1009`), other orders of the same customer (`ORD-1002`), smuggled confirmations, multiple references, and unhyphenated agent leaks (`ORD 1001`).
  - **Usability Assessment & Separate Alternate Verification Proposal (For Product/Security Review — Not Activated):** Requiring ordinary COD buyers on an unexpected phone call to recall and speak a 6+ character alphanumeric order ID has high real-world abandonment risk when SMS/WhatsApp notifications are not in hand. Recommended alternate design for future review: verify **buyer full name + delivery PIN code / locality confirmation** for low-consequence COD confirmation, while retaining **out-of-band WhatsApp/SMS link or OTP** for consequential mutations (cancellation or address modification).
- **25-Scenario Reliability & 16-Turn Boundary Suite:**
  - Verified EN/HI/Hinglish confirmations, language switching, amount/delivery/item/payment Q&A, barge-in interruption + recovery, self-correction, cancellation, negated cancellation, callback, address modification, human escalation, wrong recipient, opt-out, silence/noise rejection (`rms = 0` -> `0` transcripts), duplicate STT events, mid-call disconnect, watchdog timeout, STT/TTS/LLM error injection, failed/500 backend ACK (never verbally claims confirmation), stale/cancelled order rejection, and an exact **16-turn maximum-allowance dialogue** (`2` identity retries + `3` questions + `1` negated-cancel clarification -> confirmed at turn 16).

---

## 10. Offline & Local WebRTC Latency Measurements (Simulated Providers — Not Cloud ASR/TTS)

| Metric (Clock Domain) | Real Local WebRTC (`REAL_WEBRTC_FAKE_PROVIDERS`) | In-Process Harness (`40` Sessions) | Long-Term Live Target |
|---|---|---|---|
| **STT Finalization (`speechEnd -> finalStt`, Worker)** | P50 **`0.79 ms`** / P95 **`2.12 ms`** | — | Cloud ASR dependent |
| **Intent Classification (`finalStt -> classified`, Worker)** | P50 **`2.93 ms`** / P95 **`3.95 ms`** | P50 **`0.11 ms`** / P95 **`1.29 ms`** | `<10 ms` fast-path |
| **TTS First Audio Frame (`ttsReq -> firstFrame`, Worker)** | P50 **`7.48 ms`** / P95 **`31.28 ms`** (`~0 ms` on static cache hit) | — |Streaming cloud TTS |
| **Worker Audible Response (`speechEnd -> workerPlayout`, Worker)** | P50 **`16.53 ms`** / P95 **`33.40 ms`** | P50 **`16.56 ms`** / P95 **`32.98 ms`** | `<800 ms` P50 / `<1,500 ms` P95 |
| **Interruption Stop (`bargeIn -> playoutStop`, Worker)** | P50 **`0.86 ms`** / P95 **`0.86 ms`** | P50 **`0.05 ms`** / P95 **`0.24 ms`** | `<200 ms` |
| **Backend Context / Outcome ACK (Worker ↔ Spring Boot)** | Context **`18.31 ms`** / Outcome **`5.56 ms`** | Context **`16.63 ms`** / Outcome **`16.89 ms`** | `<100 ms` |
| **Browser WebRTC Receiver Observation (Browser Clock)** | Recorded via `REAL_WEBRTC_BROWSER_RECEIVER` (`347` RTP pkts) | `UNMEASURED_OFFLINE` | `<800 ms` P50 / `<1,500 ms` P95 |

---

## 11. Cost Estimates, Assumptions & INR 1 Target Feasibility

Using dated published rates (`PRICING_SNAPSHOT_DATE = 2026-12-18`, `USD/INR = 85.50`, classified `ESTIMATED_UNRECONCILED`):

| Component | Routine 38s Fast-Path Call (Static Greeting/Closing Cached) | 50s Call With 1 Tier-2 `gpt-4o-mini` Fallback |
|---|---|---|
| **Sarvam `saaras:v3` STT** (`INR 30/hr`, ~14s–18s active speech) | `INR 0.117` | `INR 0.150` |
| **OpenAI `gpt-4o-mini` Tier-2 LLM** (`$0.15/$0.60` per 1M tokens) | `INR 0.000` (Tier-1 fast-path) | `INR 0.004` (~250 in / 18 out tokens) |
| **Sarvam `bulbul:v3` TTS** (`INR 15 / 10k chars`, ~185 dynamic chars; ~210 static chars cached) | `INR 0.278` | `INR 0.420` |
| **Self-Hosted LiveKit SFU** (`livekit-server` on existing VM) | `~INR 0.020` | `~INR 0.030` |
| **Indian Outbound SIP / PSTN Trunk** (`INR 0.65 / min` pulse-adjusted estimate, 38s–50s) | `INR 0.412` (or `INR 0.650` on 60s pulse billing) | `INR 0.542` (or `INR 0.650` on 60s pulse billing) |
| **Total Estimated Cost per Completed Call Attempt** | **`INR 0.83`** (per-sec SIP) / **`INR 1.07`** (60s pulse SIP) | **`INR 1.15`** (per-sec SIP) / **`INR 1.25`** (60s pulse SIP) |
| **Estimated Cost per Verified Order** (`72%` completion assumption) | **`INR 1.15 – INR 1.48`** | **`INR 1.60 – INR 1.74`** |

- **Honest Economic Conclusion:** Achieving **~INR 1.00 per completed routine verification call** is **feasible** (`~INR 0.83–1.07`) **only** when combining Sarvam `saaras:v3` + `bulbul:v3` + Northstar Tier-1 deterministic fast-path + static phrase caching + self-hosted LiveKit SFU + per-second (or sub-INR 0.65/min) Indian SIP trunk billing. Using LiveKit Cloud (`~$0.004/min` = `INR 0.34/min`) or ElevenLabs TTS (`~$0.08/1k chars` = `INR 1.26` TTS alone) pushes per-call cost to `INR 2.10–2.80`, exceeding the INR 1 target.
- **Live Budget Guard:** Initialized at **`INR 0.00`** (`LIVE_SPEND_NOT_AUTHORIZED`) in persistent SQLite WAL (`maxConcurrentSessions = 1`, `maxSessionDurationSeconds = 120`, `maxProviderRetries = 2`, `maxLlmRequests = 3`, `maxAudioSeconds = 90`, plus emergency kill-switch).

---

## 12. Coverage & Regression Results

- **Java Maven Full Suite (`mvn package` + JaCoCo 0.8.12):** **`396` discovered, `395 / 395` executed passed (`0` failures, `0` errors)**, `1` Docker skip (`PostgresTestcontainersIntegrationTest`), including `22 / 22` native PostgreSQL `:5433` concurrency & cross-process E2E tests and `175 / 175` multilingual synthetic TSV cases (`150` Phase 2B + `25` multi-turn Phase 3A).
  - `VoiceLabController`: **`100.00%` branch / `100.00%` line** (`24/24`)
  - `VoiceLabService`: **`94.44%` branch (`153/162`) / `100.00%` line (`361/361`)**
  - `SpokenReferenceNormalizer`: **`91.27%` branch (`115/126`) / `100.00%` line (`163/163`)**
  - `CallingSimulatorService` (Phase 2A): **`100.00%` branch (`39/39`) / `100.00%` line (`61/61`)**
  - `CallingOutcomeAuthorization` (Phase 2B/3A): **`99.49%` branch (`195/196`) / `100.00%` line (`93/93`)**
  - `CallingEnrollmentService` (Phase 2D): **`96.88%` branch (`31/32`) / `100.00%` line (`28/28`)**
  - `CallingIntentPolicy` (Phase 2B/3A/3B): **`92.39%` branch (`182/197`) / `100.00%` line (`225/225`)**
  - `CallingWebhookController`: **`88.71%` branch (`55/62`) / `100.00%` line (`80/80`)**
- **Node 24 Voice Service Suite (`node --test --experimental-test-coverage`):** **`41 / 41` passed (`0` failures)**!
  - `livekit-worker.js`: **`95.05%` line / `78.69%` branch / `94.00%` function** (improved from Phase 3A `89.40%` line / `72.22%` branch; remaining uncovered lines `749-767` are the CLI `process.argv[1]` entrypoint, which was exercised in separate child-process E2E verification).
  - `agent.js`: **`98.95%` line / `93.96%` branch**
  - `dialogue-state.js`: **`100.00%` line / `96.88%` branch**
  - `dispatch-ledger.js`: **`100.00%` line / `100.00%` branch**
  - `spoken-reference.js`: **`99.40%` line / `91.18%` branch / `100.00%` function**
  - `intent-recognizer.js`: **`99.48%` line / `90.91%` branch / `100.00%` function**
  - `phrase-cache.js`: **`100.00%` line / `90.24%` branch / `100.00%` function**
  - `server.js`: **`91.74%` line / `90.10%` branch**
  - `telemetry.js`: **`98.92%` line / `90.00%` branch / `100.00%` function**
  - `usage-cost.js`: **`98.32%` line / `87.23%` branch / `100.00%` function**
  - `voice-lab-gateway.js`: **`95.44%` line / `79.41%` branch**
  - `providers.js`: **`97.27%` line / `73.60%` branch / `96.08%` function** (remaining uncovered branches are cloud plugin constructors guarded against paid API execution)
  - **Overall `voice-service`:** **`97.50%` line / `86.46%` branch / `95.94%` function**.
- **Frontend Production Build & Headless Edge Smoke + `/dev/voice-lab` UI E2E:**
  - `npm run build`: **Passed** (`2,403` modules, isolated `vendor-livekit` bundle).
  - `browser-smoke.mjs --ocr`: **`22 / 22` checks passed** (`browserErrors: []`, including live PaddleOCR CPU bridge).
  - `verify-calling-ui.mjs`: **Passed** (Phase 2A read-only simulator preview & zero canonical state mutation verified).
  - `verify-voice-lab-ui.mjs` (`/dev/voice-lab` E2E): **Passed** (`TELEPHONY_DISABLED` radio locked, `LIVE_PROVIDER_WEBRTC` fail-closed with zero silent fallback, `OFFLINE_DETERMINISTIC` verified, and `LOCAL_WEBRTC_FAKE_PROVIDERS` verified over real `livekit-server.exe` + real CLI `livekit-worker.js` with `packetsReceived = 286`, `bytesReceived = 65,988`, `packetsLost = 0`, `peakOutputEnergy = 0.1655`, `finalOutcome = APPLIED / CONFIRMED`, `participantToken = "[REDACTED]"`, `pageErrors = []`).

---

## 13. Required Environment Variable Names Only

- **Spring Boot (`server/`):** `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USERNAME`, `DB_PASSWORD`, `JWT_SECRET`, `CALLING_ENABLED`, `CALLING_PROVIDER`, `CALLING_PROVIDER_ACCOUNT`, `CALLING_DISPATCH_MODE`, `CALLING_VOICE_SERVICE_URL`, `CALLING_WEBHOOK_SECRET`, `CALLING_EVIDENCE_SECRET`, `CALLING_SIMULATOR_ENABLED`, `CALLING_VOICE_LAB_ENABLED`, `CALLING_VOICE_LAB_TTL_SECONDS`.
- **Voice Gateway & LiveKit Worker (`voice-service/`):** `VOICE_SERVICE_HOST`, `VOICE_SERVICE_PORT`, `CALLING_DISPATCH_MODE`, `CALLING_PROVIDER_ACCOUNT`, `CALLING_WEBHOOK_SECRET`, `CALLING_EVIDENCE_SECRET`, `VOICE_LEDGER_PATH`, `NORTHSTAR_BACKEND_URL`, `VOICE_RUNTIME_MODE`, `VOICE_LAB_ENABLED`, `VOICE_BUDGET_LEDGER_PATH`, `VOICE_WORKER_PID_LOCK`, `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_AGENT_NAME`, `LIVEKIT_AGENT_HTTP_HOST`, `LIVEKIT_WORKER_IDLE_PROCS`, `LIVEKIT_SIP_TRUNK_ID_VOBIZ`, `LIVEKIT_SIP_TRUNK_ID_TWILIO`, `STT_PROVIDER`, `SARVAM_API_KEY`, `SARVAM_STT_MODE`, `SARVAM_SPEAKER`, `SARVAM_SAMPLE_RATE`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_STT_MODEL`, `TTS_PROVIDER`, `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL`, `LIVE_BUDGET_LIMIT_INR`, `LIVE_BUDGET_MAX_CONCURRENT`, `LIVE_BUDGET_MAX_DURATION_SEC`, `LIVE_BUDGET_MAX_RETRIES`, `LIVE_BUDGET_MAX_LLM_REQUESTS`, `LIVE_BUDGET_MAX_AUDIO_SEC`.
- **Frontend (`src/`):** `VITE_API_BASE_URL`, `VITE_ENABLE_VOICE_LAB`.

---

## 14. Remaining Provider & Production Limitations

1. **Cloud Provider Audio & ASR Accuracy Unverified Live:** `Sarvam saaras:v3`, `bulbul:v3`, `OpenAI gpt-4o-mini`, and `ElevenLabs` were not called against paid cloud endpoints in Phase 3B; real telephony SNR, Indian accent WER, spoken reference ASR errors, and live provider P50/P95 latencies require a bounded paid pilot.
2. **Spoken Reference Recall Friction:** While spoken digit/letter/Hindi-number variants now normalize safely, requiring buyers to know a 6+ char order reference mid-call remains high-friction; evaluate the proposed buyer-name + PIN/locality design before commercial rollout.
3. **Downstream Review Execution Deferred:** `CALLBACK_REQUEST`, `ADDRESS_CHANGE_REQUEST`, `OPT_OUT`, and `CANCELLATION_REQUEST` continue to route safely to `ESCALATED` (`REQUIRES_HUMAN_REVIEW`) awaiting downstream operator/scheduling execution and post-call RTO/NBIE recomputation.
4. **Host Constraints:** Single-host SQLite WAL ledgers (`dispatch-ledger.js` and `live-budget-guard.sqlite`), positive-only LiveKit participant lookup (`livekit-server-sdk@2.15.1`), local CPU RAM block on `Qwen3-VL-2B` and `MultilingualModel`, and no local Docker daemon.

---

## 15. Local Git Checkpoint

- **Branch:** `feat/calling-real-voice-runtime`
- **Verified Implementation Commit:** `1f09c3a778b7ffe4b9a11e68743b5f03a372a496`
