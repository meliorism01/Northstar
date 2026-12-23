# NORTHSTAR — Latency Optimization & Commercial Unit Cost Analysis (Phase 4D.2A)

**Date:** 23 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-conversation-quality-optimization`  
**Telemetry Module:** [telemetry.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/telemetry.js)  
**Phrase Cache Module:** [phrase-cache.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/phrase-cache.js)  
**Cost & Budget Module:** [usage-cost.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/usage-cost.js)  
**Pricing Snapshot Date:** `2026-12-20` (`USD/INR = 85.50`, configurable)

---

## 1. Critical-Path Latency & Commercial Efficiency Optimizations

1. **Level-1 Zero-Network Fast Path (`94.04%` of V3 / `95.93%` of V2 turns):**  
   Executes locally in Node.js `v24.19.0` with `P50 = 0.119 ms`, `P95 = 0.799 ms` on Benchmark V3 (`2,130` scenarios, uncontended post-fix run). Also removed a catastrophic `(?!.*?)` lookahead backtracking spike in `CALLBACK_PATTERN` (reduced V3 `P95` from `5.168 ms` back below `1 ms` uncontended) and added `testRA()` helper to skip redundant regex scans when `normalized === analyzed`.
2. **Privacy-Safe Static Non-PII Phrase Cache ([phrase-cache.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/phrase-cache.js)):**  
   Caches static repair/silence/greeting prompts while strictly blocking any dynamic prompt containing customer names, amounts, or order references (`blockedDynamic === 0` in valid static calls; `100.00%` line / `90.24%` branch coverage). Measured hit rates:
   - **Multi-turn simulation (`268` conversations):** **`94.92%`** (`448` hits, `24` misses, `24` entries, `0` PII blocked).
   - **Load test (`50` concurrent sessions):** **`96.00%`** (`96` hits, `4` misses, `4` entries, `0` PII blocked).
3. **Anti-Repetition & Shorter Natural Prompts ([agent.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/profiles/northstar-cod-verify/agent.js)):**  
   `sessionMemory.disclosedFacts` & `answeredQuestionKinds` (including `ANSWER_CALLER_IDENTITY` repeat check) eliminate re-dumping merchant, item, and INR amount across post-verification Q&A turns, trimming avoidable Sarvam TTS characters and speaking time.
4. **Loopback / Keep-Alive OpenAI Client Reuse & Zero Reasoning Tokens (`openai-interpreter.js`):**  
   Retains `getSharedOpenAiClient` (`maxRetries: 0`), `reasoning.effort = "none"`, `temperature = 0`, `store = false`, prefix-cached static instructions (`90%` cached input discount on `gpt-6-luna`), barge-in `AbortController.abort()`, stale-epoch rejection, and circuit breaker. Optional `warmOpenAiTransportRuntime()` avoids first-turn TLS handshake overhead when hybrid mode is enabled.

---

## 2. Provenance-Separated Latency Measurements

> [!IMPORTANT]
> Offline deterministic benchmarks, simulated concurrency/SSE tests, real local Headless Edge WebRTC (`fake` STT/TTS over native `livekit-server.exe` `v1.14.1`), and **unverified live cloud/PSTN provider latency** are strictly separated below.

| Latency Stage | Measured Value (`P50` / `P95` / `P99`) | Engineering Target | Target Met? | Exact Provenance |
| :--- | :--- | :--- | :--- | :--- |
| **Deterministic Intent (`V3`, `n = 2,130`)** | **`0.119 ms` / `0.799 ms`** *(uncontended post-fix)* | `< 5 ms` P95 | **YES** | **MEASURED_OFFLINE_UNMOCKED** (`run-benchmark-v3.mjs --blind`) |
| **Deterministic Intent (`V2`, `n = 1,080`)** | **`0.286 ms` / `1.975 ms` / `8.147 ms`** *(held-out `0.304 / 1.663 / 2.740 ms`)* | `< 5 ms` P95 | **YES** | **MEASURED_OFFLINE_UNMOCKED** (`run-benchmark-v2.mjs`) |
| **Deterministic Intent (`Fresh Blind`, `n = 560`)** | **`0.218 ms` / `1.611 ms`** *(uncontended post-fix)* | `< 5 ms` P95 | **YES** | **MEASURED_OFFLINE_UNMOCKED** (isolated subagent) |
| **Multi-Turn Dialogue Turn (`n = 268` calls)** | **`0.362 ms` / `1.209 ms` / `4.100 ms`** *(backchannel `P95 = 0.113 ms`)* | `< 5 ms` P95 | **YES** | **MEASURED_SIMULATED_DIALOGUE** (`run-multiturn-sim.mjs`) |
| **Warm Concurrency (`10 / 25 / 50` sessions)** | `0.227/0.801`, `0.274/0.672`, **`0.180/0.694 ms`** *(cold `1`: `16.8/181.7 ms`)* | `< 5 ms` P95 warm | **YES** | **SIMULATED_LOCAL_CONCURRENCY** (`run-load-test.mjs`) |
| **1. End-of-speech → Final STT** | **`2.373 ms` / `2.665 ms` / `2.665 ms`** *(live Sarvam `saaras:v4`: UNVERIFIED)* | Contributes to `< 800 ms` | Local only | **MEASURED_LOCAL_WEBRTC** (`real-webrtc-livekit.test.js`, fake STT) |
| **2. Worker-side Intent w/ Async Context Hook** | **`8.992 ms` / `16.548 ms` / `16.548 ms`** *(n = 3; backend ctx ACK `8.251 ms`)* | — | Local ref | **MEASURED_LOCAL_WEBRTC** (`real-webrtc-livekit.test.js`) |
| **3. LLM First Token (TTFT)** | Local loopback SSE (Phase 4C): `3.1 / 8.4 / 14.2 ms`; live `gpt-6-luna`: **UNVERIFIED** | `< 300 ms` P50 cloud | Unverified | **SIMULATED_LOCAL_SSE** / **UNVERIFIED_NO_OPENAI_KEY** |
| **4. Complete Structured LLM Response** | Local loopback SSE (Phase 4C): `15.8 / 28.6 / 39.1 ms` (cap `650 ms`); live: **UNVERIFIED** | `< 450 ms` P50 | Unverified | **SIMULATED_LOCAL_SSE** / **UNVERIFIED_NO_OPENAI_KEY** |
| **5. TTS Request → First Audio Frame** | **`15.950 ms` / `23.023 ms` / `23.023 ms`** *(Phase 3C.2-R1 1 live Sarvam call: `~265 ms`)* | `< 300 ms` P50 cloud | Local only | **MEASURED_LOCAL_WEBRTC** (fake TTS) + historical 1-call ref |
| **6. End-of-Speech Audible Response (Worker)** | **`23.122 ms` (1st turn) / `42.068 ms` (subsequent)** *(browser 1st-turn receiver: `3,831.82 ms` incl. WebRTC startup)* | **P50 `< 800 ms`**, **P95 `< 1,500 ms`** | **Local worker YES; live cloud/PSTN UNVERIFIED** | **MEASURED_LOCAL_WEBRTC** (`357` RTP pkts, `0` lost, `jitter 0.001`, `12.923 s` playback) |
| **7. Interruption / Barge-In Stop Latency** | **`0.860 ms`** *(1 interrupted stream)* | **`< 200 ms`** P95 | **Local YES; live cloud/PSTN UNVERIFIED** | **MEASURED_LOCAL_WEBRTC** (`real-webrtc-livekit.test.js`) |

---

## 3. Unit Economics & Cost Optimization (`~INR 1.00` Routine Target)

### 3.1 Verified Published Rates & Explicit Assumptions
- **Sarvam STT (`saaras:v4`):** `INR 0.49 / min` — **VERIFIED_PUBLISHED**.
- **Sarvam TTS (`bulbul:v4-flash`):** `INR 2.00 / 1,000 chars` — **VERIFIED_PUBLISHED**.
- **OpenAI `gpt-6-luna`:** `$0.10 / 1M` input, `$0.01 / 1M` cached input (`90%` prefix discount), `$0.50 / 1M` output (`USD/INR = 85.50`) — **VERIFIED_PUBLISHED** (inactive billing; `0` paid calls).
- **Indian Outbound SIP (`PER_SECOND_SIP`):** `INR 0.65 / min` + `INR 0.08 / min` compute allocation — **ASSUMED_ESTIMATE_VERIFY_PROVIDER_CONTRACT** (Vobiz commercial tariff unverified on trial account).
- **Exclusions:** `18%` GST, DID rental (`~INR 250/mo`), and optional LiveKit Cloud SIP media surcharge (`~$0.01/min` when not self-hosted).

### 3.2 Routine Completed Call Cost (`SARVAM_ONLY` vs. `SARVAM_OPENAI_HYBRID`)

Reproduced directly from post-fix [run-benchmark-v2.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/run-benchmark-v2.mjs) (`observedAmbiguousTurnRate = 0.0407`) and [run-benchmark-v3.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/run-benchmark-v3.mjs):

| Connected Call Profile | `SARVAM_ONLY` Completed (INR) | `gpt-6-luna` Hybrid Completed (Cached, INR) | Incremental `gpt-6-luna` Delta (INR) | `SARVAM_ONLY` / Verified Order (INR) | `~INR 1.00` Routine Target |
| :--- | ---: | ---: | ---: | ---: | :--- |
| **`20 s` (Routine Fast)** | `INR 0.643800` | `INR 0.644017` *(at `5.5%` rate)* | `+INR 0.000217` | `INR 0.932670` *(hybrid ref)* | **YES (`INR 0.644`)** |
| **`30 s` (Routine Standard — V2 `4.07%` rate)** | **`INR 0.843700`** | **`INR 0.843861`** | **`+INR 0.000161`** | **`INR 1.216272`** | **YES (`INR 0.844 <= 1.00`)** |
| **`45 s` (1 Clarification)** | `INR 1.147550` | `INR 1.147985` | `+INR 0.000435` | `INR 1.648413` *(hybrid ref)* | Extended (`> 30 s`) |
| **`60 s` (Multi-Turn Q&A)** | `INR 1.489400` | `INR 1.490052` | `+INR 0.000652` | `INR 2.134219` *(hybrid ref)* | Extended (`> 30 s`) |
| **`90 s` (Pilot Max Cap)** | `INR 2.141100` | `INR 2.141970` | `+INR 0.000870` | `INR 3.060084` *(hybrid ref)* | Max cap (`90 s`) |

### 3.3 Budget Guard & Historical Ledger Verification
Read-only SQLite audit of [live-budget-guard.sqlite](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/.data/live-budget-guard.sqlite) confirms **zero** new spend during Phase 4D.2A:
- `budget_control`: `1` row (`emergency_shutdown = 0`).
- `budget_reservations`: `3` historical Phase 3C.2-R1 rows — `tts-diag-2749b45e...` (`INR 0.098`), `tts-diag-8953fc19...` (`INR 0.098`), and `13b1bd44...` (`INR 0.681787`) = **`INR 0.877787` total committed** (last modified `2026-12-20`).
- `llm_usage_events`: **`0` rows**.
- Isolated `pstn-pilot-guard.sqlite`: **not created** (`CALLING_PSTN_PILOT_MODE=false`, `CALLING_PILOT_BUDGET_LIMIT_INR=0`).
- Phase 4D.1 note preserved: raise pilot reservation & single-call limit to **`INR 8.00`** (to cover `90 s` GST-inclusive ceiling `INR 5.27–7.62`) only after Vobiz confirms outbound trial eligibility.
