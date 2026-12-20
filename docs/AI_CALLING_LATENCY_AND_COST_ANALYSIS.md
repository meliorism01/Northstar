# NORTHSTAR — Phase 4C Latency Instrumentation & Unit Cost Analysis

**Phase:** 4C (`feat/calling-hybrid-conversational-intelligence`)  
**Telemetry Module:** [telemetry.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/telemetry.js)  
**Cost & Budget Module:** [usage-cost.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/usage-cost.js)  
**Pricing Snapshot Date:** `2026-12-20` (`USD/INR = 85.50`, configurable)

---

## 1. Critical-Path Low-Latency Engineering

Phase 4C optimizes the live voice critical path across all three levels without introducing speculative or unsafe actions:

1. **Level-1 Zero-Network Fast Path (`94.26%` of benchmark turns):**  
   Executes in-process in Node.js 24 (`P50 = 0.039 ms`, `P95 = 0.355 ms`, `P99 = 0.842 ms` across `1,080` turns) with zero LLM serialization or network overhead.
2. **Reusable OpenAI Client & HTTP Keep-Alive (`getSharedOpenAiClient`):**  
   Caches up to `8` hashed `OpenAI` SDK client instances (`maxRetries: 0`) so TLS handshakes are reused across turns and sessions.
3. **Minimal Structured Prompt + OpenAI Prefix Caching (`90%` cached input discount on `gpt-6-luna`):**  
   `SYSTEM_INTERPRETER_INSTRUCTIONS` is static across all calls and merchants, while the per-turn redacted user envelope averages `~75–95` tokens (`~260` total input tokens, `<= 180` max output tokens).
4. **Zero Reasoning-Token Overhead (`reasoning: { effort: "none" }`, `temperature: 0`, `store: false`):**  
   Verified against official OpenAI `gpt-6-luna` documentation (`reasoning.effort` defaults to `"medium"` if omitted, which adds hidden reasoning tokens and TTFT; explicit `"none"` eliminates internal chain-of-thought latency).
5. **Immediate Barge-In Cancellation & Stale-Epoch Rejection:**  
   When Silero VAD / `AgentSession` detects customer speech (`user_state_changed: speaking`) or a newer final transcript arrives, `dialogue.onCustomerInterrupted()` triggers `AbortController.abort()` on any in-flight OpenAI SSE stream (`REQUEST_CANCELLED`), and `getCurrentEpoch()` rejects any response whose turn epoch was superseded (`STALE_LLM_RESPONSE_REJECTED`).
6. **Rolling Circuit Breaker (`createLlmCircuitBreaker`):**  
   Opens immediately (`0 ms` fast fallback) on HTTP `401`/`403`/`404` or after `3` consecutive `429`/`5xx`/timeout failures (`30,000 ms` cooldown -> `HALF_OPEN` probe), preventing upstream OpenAI degradation from adding `650 ms` tail latency to every call.
7. **Static Non-PII Phrase Cache ([phrase-cache.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/phrase-cache.js)):**  
   Eliminates `168–548` recurring Sarvam TTS characters per connected session while strictly rejecting any dynamic string containing digits, names, or order references.

---

## 2. Seven-Stage `P50` / `P95` / `P99` Telemetry Instrumentation & Measurements

All 7 required latency distributions are instrumented in [telemetry.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/telemetry.js) (`createSessionTelemetry` + `aggregateTelemetryReports`).

> **Strict Measurement Provenance Rule:** Simulated SSE and local fake-STT/TTS test numbers are **never** presented as live cloud or PSTN measurements. Every series below carries its exact provenance label.

| Instrumented Latency Stage | Telemetry Key | Measured Local Value (`P50` / `P95` / `P99`) | Engineering Target | Measurement Provenance |
| :--- | :--- | :--- | :--- | :--- |
| **1. End-of-speech -> Final STT** | `sttFinalLatencyMs` | **`2.249 ms` / `3.538 ms` / `3.538 ms`** (real local LiveKit SFU + Headless Edge WebRTC); live cloud Sarvam `saaras:v4`: *unverified in Phase 4C (zero paid calls)* | Contributes to `< 800 ms` E2E | **MEASURED_LOCAL_WEBRTC** (live Sarvam PSTN: **UNVERIFIED_OFFLINE**) |
| **2. Intent Recognition (Level-1)** | `intentClassificationMs` | **`0.039 ms` / `0.355 ms` / `0.842 ms`** (`n = 1,080` real scenarios; WebRTC worker: `4.944 ms` P50 / `6.867 ms` P95 w/ async context hook) | `< 5 ms` local | **MEASURED_UNMOCKED** (`run-benchmark-v2.mjs`) |
| **3. LLM First Token (TTFT)** | `llmFirstTokenMs` | Local loopback SSE harness: `3.1 ms` / `8.4 ms` / `14.2 ms`; live `gpt-6-luna` cloud: **UNVERIFIED_OFFLINE** (expected `~160–260 ms` with `reasoning.effort="none"`) | `< 300 ms` P50 cloud | **SIMULATED_LOCAL_SSE** / **UNVERIFIED_LIVE_OPENAI** |
| **4. Complete Structured LLM Response** | `llmCompleteResponseMs` | Local loopback SSE harness: `15.8 ms` / `28.6 ms` / `39.1 ms` (hard timeout `650 ms`); live `gpt-6-luna` cloud: **UNVERIFIED_OFFLINE** | `< 450 ms` P50 / `<= 650 ms` hard cap | **SIMULATED_LOCAL_SSE** / **UNVERIFIED_LIVE_OPENAI** |
| **5. TTS Request -> First Audio Frame** | `ttsFirstFrameMs` | **`21.519 ms` / `22.064 ms` / `22.064 ms`** (real local WebRTC); historical Phase 3C.2-R1 live Sarvam `bulbul:v4-flash` `1` session: `~265 ms` | `< 300 ms` P50 cloud | **MEASURED_LOCAL_WEBRTC** (+ historical 1-call ref) |
| **6. End-to-End Audible Response** | `audibleResponseLatencyMs` | **`26.882 ms` / `43.515 ms` / `43.515 ms`** worker-side (`firstTurn = 43.515 ms`, `subsequentTurn = 26.882 ms`; real local Headless Edge WebRTC, `358` RTP packets, `0` lost, `12.88 s` played); live cloud + PSTN hybrid: **UNVERIFIED_OFFLINE** | **P50 `< 800 ms`**, **P95 `< 1,500 ms`** | **MEASURED_LOCAL_WEBRTC** (cloud PSTN: **UNVERIFIED**) |
| **7. Interruption Stop Latency** | `interruptionStopLatencyMs` | **`0.692 ms` / `0.692 ms` / `0.692 ms`** (real local Headless Edge WebRTC barge-in, `1` interrupted stream) | **`< 200 ms`** | **MEASURED_LOCAL_WEBRTC** |

---

## 3. Verified Provider Pricing & Hybrid Unit Economics

### 3.1 Pricing Sources & Explicit Assumptions
- **Sarvam STT (`saaras:v4`):** `INR 0.49 / min` (`INR 0.008167 / sec`) — **VERIFIED_PUBLISHED** (Sarvam AI pricing).
- **Sarvam TTS (`bulbul:v4-flash`):** `INR 2.00 / 1,000 chars` (`INR 100 / 50k chars`) — **VERIFIED_PUBLISHED** (Sarvam AI pricing).
- **OpenAI `gpt-6-luna` (`<= 272K` context):** `$0.10 / 1M` input, `$0.01 / 1M` cached input (`90%` discount), `$0.50 / 1M` output — **VERIFIED_PUBLISHED** (OpenAI 2026 API pricing; converted at `USD 1 = INR 85.50`).
- **OpenAI Drop-In Alternatives:**
  - `gpt-5-nano`: `$0.05 / 1M` input, `$0.005 / 1M` cached input, `$0.40 / 1M` output — **VERIFIED_PUBLISHED**.
  - `gpt-4.1-nano`: `$0.10 / 1M` input, `$0.025 / 1M` cached input, `$0.40 / 1M` output — **VERIFIED_PUBLISHED**.
  - `gpt-4.1-mini`: `$0.40 / 1M` input, `$0.10 / 1M` cached input, `$1.60 / 1M` output — **VERIFIED_PUBLISHED**.
  - `gpt-4o-mini`: `$0.15 / 1M` input, `$0.075 / 1M` cached input, `$0.60 / 1M` output — **VERIFIED_PUBLISHED**.
- **Indian Outbound SIP (`PER_SECOND_SIP`):** `INR 0.65 / min` + `INR 0.08 / min` compute allocation — **ASSUMED_ESTIMATE_VERIFY_PROVIDER_CONTRACT** (account-specific Vobiz commercial contract rate unverified on trial account).
- **Operational Yield Assumptions:** `5.5%` Level-2 LLM invocation rate per post-verification turn (matching the `5.74%` overall / `4.67%` held-out ambiguous rate in Benchmark V2), `260` input tokens (`175` cached static system instructions + `85` uncached turn envelope), `72` structured JSON output tokens, `22%` unanswered attempt rate, `72%` connected verification yield.
- **Explicit Exclusions:** Excludes `18%` GST, monthly Indian DID fixed rental (`~INR 250/month`), and optional LiveKit Cloud SIP media surcharge (`~$0.01/min` when not self-hosted).

### 3.2 Cost Per Single Level-2 OpenAI Fallback Request (`260` In / `72` Out Tokens)

| Model (`OPENAI_MODEL`) | Uncached Single Turn (INR) | Prefix-Cached Single Turn (INR) | Max Per-Call Cap (`2` turns, INR) |
| :--- | ---: | ---: | ---: |
| **`gpt-6-luna` (Preferred)** | **`INR 0.005301`** | **`INR 0.003954`** | `INR 0.007908` (hard cap `INR 0.05`) |
| `gpt-5-nano` | `INR 0.003578` | `INR 0.002905` | `INR 0.005810` |
| `gpt-4.1-nano` | `INR 0.004685` | `INR 0.003563` | `INR 0.007126` |
| `gpt-4o-mini` | `INR 0.007028` | `INR 0.005906` | `INR 0.011812` |
| `gpt-4.1-mini` | `INR 0.018742` | `INR 0.014253` | `INR 0.028506` |

### 3.3 Deterministic (`SARVAM_ONLY`) vs. Hybrid (`SARVAM_OPENAI_HYBRID` w/ `gpt-6-luna`) Call Economics

Computed reproducibly via `computeHybridVsDeterministicCostComparison()` in [usage-cost.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/usage-cost.js):

| Connected Call Duration | `SARVAM_ONLY` Completed Call (INR) | `gpt-6-luna` Hybrid Completed Call (Cached, INR) | Incremental `gpt-6-luna` / Completed Call (INR) | Incremental `gpt-6-luna` / Attempted Call (INR) | Incremental `gpt-6-luna` / Verified Order (INR) | Total Hybrid / Attempted Call (INR) | Total Hybrid / Verified Order (INR) | `<= INR 1.00` Routine Target |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **`20 s` (Routine Fast)** | `INR 0.643800` | **`INR 0.644017`** | `+INR 0.000217` | `+INR 0.000169` | `+INR 0.000301` | `INR 0.512233` | `INR 0.932670` | **YES (`INR 0.644`)** |
| **`30 s` (Routine Standard)** | `INR 0.843700` | **`INR 0.843917`** | **`+INR 0.000217`** | **`+INR 0.000169`** | **`+INR 0.000301`** | **`INR 0.668155`** | **`INR 1.216573`** | **YES (`INR 0.844`)** |
| **`45 s` (1 Clarification)** | `INR 1.147550` | `INR 1.147985` | `+INR 0.000435` | `+INR 0.000339` | `+INR 0.000604` | `INR 0.905328` | `INR 1.648413` | Extended call (`>30s`) |
| **`60 s` (Multi-Turn Q&A)** | `INR 1.489400` | `INR 1.490052` | `+INR 0.000652` | `+INR 0.000509` | `+INR 0.000906` | `INR 1.172141` | `INR 2.134219` | Extended call (`>30s`) |
| **`90 s` (Pilot Max Cap)** | `INR 2.141100` | `INR 2.141970` | `+INR 0.000870` | `+INR 0.000679` | `+INR 0.001208` | `INR 1.680637` | `INR 3.060084` | Max pilot cap (`90s`) |

**Key Economic Takeaway:** Because Level-1 deterministic recognition resolves `~94.5%` of customer turns locally in `< 0.5 ms` and `gpt-6-luna` costs `$0.10/$0.01/$0.50` per 1M tokens with `reasoning.effort="none"`, enabling `SARVAM_OPENAI_HYBRID` adds **only `+INR 0.000217` (~0.02 paise, `< 0.03%` overhead)** per routine `30 s` completed call — preserving the **`INR 0.844 <= INR 1.00` per routine completed call** optimization target with wide headroom.
