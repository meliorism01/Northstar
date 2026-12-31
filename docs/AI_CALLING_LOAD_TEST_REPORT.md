# NORTHSTAR — Simulated Concurrency & Load Test Report (Phase 4D.2A)

**Date:** 23 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-conversation-quality-optimization`  
**Script:** [run-load-test.mjs](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/run-load-test.mjs)  
**Raw Results:** [phase4d2a-load-test-results.json](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/benchmarks/phase4d2a-load-test-results.json)  
**Execution Mode:** `SIMULATED_LOCAL_CONCURRENCY_NO_PAID_API` (Node.js `v24.19.0`, zero external cloud calls, zero live SIP calls, zero real provider spend)

---

## 1. Host Environment & Methodology

- **Workstation:** Windows 11 Home Single Language 64-bit, Intel Core i7-13700H (14 physical cores / 20 logical CPUs), 15.73 GiB usable RAM, no CUDA GPU.
- **Test Harness:** Concurrent isolated `createDialogue()` sessions across distinct synthetic `merchantId`, `orderId`, `callSessionId`, `callAttemptId`, `providerCallId`, and `roomName` bindings with a shared PII-safe static phrase cache (`createStaticPhraseCache`).
- **Concurrency Levels Tested:** `1`, `5`, `10`, `25`, and `50` concurrent sessions.
- **Safety Assertions Enforced at Every Level:** Zero unhandled errors, zero cross-tenant isolation violations, zero false confirmations, and zero PII cached (`blockedDynamic === 0`).

> **Scope Disclaimer:** These numbers measure **in-process Node.js dialogue engine, intent recognition, turn-state, and static phrase-cache concurrency** only. They do **not** represent LiveKit Cloud SFU media bandwidth, Sarvam streaming WebSocket concurrency limits, Vobiz SIP channel limits, or live PostgreSQL pool saturation under 50 concurrent real-time audio calls.

---

## 2. Measured Results Across `1 / 5 / 10 / 25 / 50` Concurrent Sessions

*(Post-fix run executed after the `deliver(?!y|ies)\w*`, `EXPLICIT_REGISTRY_ONLY_OPT_OUT`, and vague-deferral fixes in [intent-recognizer.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/intent-recognizer.js).)*

| Concurrency | Completed | Errors | Tenant Violations | False Confirms | Total Wall (ms) | Throughput (sessions/s) | Turn P50 (ms) | Turn P95 (ms) | Turn P99 (ms) | Event-Loop Lag P95 / Max (ms) | RSS Delta (MB) | Heap Delta (MB) | Phrase Cache Hits / Misses (Hit Rate) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **`1`** *(cold JIT)* | `1` | `0` | `0` | `0` | `219.17` | `4.56` | `16.839` | `181.652` | `181.652` | `0.001` / `0.000` | `+5.98` | `+6.06` | `0 / 2` (`0.00%`) |
| **`5`** *(JIT warm-up)* | `5` | `0` | `0` | `0` | `119.79` | `41.74` | `0.468` | `87.231` | `87.231` | `0.001` / `0.000` | `+10.59` | `+8.94` | `6 / 4` (`60.00%`) |
| **`10`** *(warm)* | `10` | `0` | `0` | `0` | `11.33` | `882.61` | `0.227` | `0.801` | `0.909` | `0.001` / `0.000` | `+1.25` | `+0.19` | `16 / 4` (`80.00%`) |
| **`25`** *(warm)* | `25` | `0` | `0` | `0` | `26.17` | `955.29` | `0.274` | `0.672` | `0.862` | `0.001` / `0.000` | `+0.75` | `+1.12` | `46 / 4` (`92.00%`) |
| **`50`** *(warm)* | `50` | `0` | `0` | `0` | `42.88` | `1,166.04` | `0.180` | `0.694` | `0.887` | `0.001` / `0.000` | `+5.04` | `+0.06` | `96 / 4` (`96.00%`) |

**Overall Verdict:** `overallPassed: true` — zero errors, zero tenant isolation violations, zero false confirmations, and `0` PII cache rejections across all `91` simulated sessions.

---

## 3. Observations & Production Capacity Notes

1. **V8 Cold-Start JIT Effect (`concurrency = 1` and `5`):** The initial `181.652 ms` / `87.231 ms` P95 turn spikes reflect cold RegExp compilation and V8 JIT warm-up on the very first sessions (`heapUsed +6.06 MB` and `+8.94 MB`). Once warm (`concurrency >= 10`), turn-classification P95 stabilizes below **`0.81 ms`** (`P99 <= 0.91 ms`) with flat heap growth (`+0.06 MB` to `+1.12 MB` across `50` simultaneous sessions).
2. **Phrase Cache Scaling:** With `4` static non-PII prompt entries cached in memory, cache hit rate scales cleanly with concurrency: `0%` (`1`) → `60%` (`5`) → `80%` (`10`) → `92%` (`25`) → **`96%` (`50`)**.
3. **Production Warm-Up Recommendation:** Pre-warm `recognizeFastPathIntent()` and `formatTextForSpeechSynthesis()` once during worker startup (alongside existing `warmOpenAiTransportRuntime()` when hybrid mode is enabled) so the very first real customer call never absorbs cold RegExp JIT latency.
4. **External Bottlenecks Not Exercised Locally:** In live deployment, real concurrency will be gated primarily by Vobiz SIP concurrent-call trunk allocation, Sarvam streaming WebSocket quotas, LiveKit SFU CPU/bandwidth, and `PSTN` pilot safety caps (`maxConcurrentCalls = 1` during pilot).
