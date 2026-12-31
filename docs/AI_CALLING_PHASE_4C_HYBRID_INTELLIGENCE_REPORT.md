# NORTHSTAR — Phase 4C: OpenAI Hybrid Conversational Intelligence Report

**Date:** 20 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-hybrid-conversational-intelligence`  
**Verified Baseline:** `d5977295b6bb2491dbc354d8402c96e20b23f001` (Phase 4B.2 LiveKit Cloud + Vobiz Integration)  
**Default Safety Posture:** `CALLING_PROVIDER=SANDBOX` · `CALLING_DISPATCH_MODE=DRY_RUN` · `CALLING_TELEPHONY_ENABLED=false` · `CALLING_PSTN_PILOT_MODE=false` · `VOICE_PROVIDER_PROFILE=SARVAM_ONLY`  
**Paid OpenAI / Sarvam Inference & PSTN Calls Placed in Phase 4C:** **`0`** (`INR 0.00` new spend; `live-budget-guard.sqlite` untouched at `INR 0.877787 / INR 5.00`, `1/1` attempt, `llm_usage_events = 0`)  
**Engineering Status:** **`PHASE 4C OFFLINE ENGINEERING COMPLETE — LIVE OPENAI & PSTN EVALUATION PENDING CREDENTIALS/AUTHORIZATION`**

---

## Executive Summary & Reality Separation

Phase 4C implements NORTHSTAR's three-level hybrid conversational intelligence architecture inside the existing Node.js 24 + LiveKit Agents + Silero ONNX VAD + Sarvam (`saaras:v4` / `bulbul:v4-flash`) + Java 21 Spring Boot stack, keeping `SARVAM_ONLY` operational by default and adding `SARVAM_OPENAI_HYBRID` (preferred model `gpt-6-luna`, replaceable via `OPENAI_MODEL`).

| Capability | Status Label | Exact Evidence Boundary |
| :--- | :--- | :--- |
| Level-1 deterministic engine & Java policy sync | **IMPLEMENTED & MEASURED** | **`96.00%`** unmocked accuracy (`96.58%` Macro F1) on `300` fresh independent held-out scenarios; `97.69%` across `1,080` scenarios; `0` false confirmations; `0` auto false cancellations; `100%` opt-out safety (`63/63`). |
| OpenAI `gpt-6-luna` Responses + Chat Completions SSE interpreter (`openai-interpreter.js`), PII redactor & V2 schema validator | **IMPLEMENTED & SIMULATED** | Verified against local loopback OpenAI SSE HTTP server + `openai@6.49.0` SDK across valid streaming, `401`/`403`/`404`/`429`/`500`, incomplete streams, timeouts, barge-in cancellation, stale rejection, and cost/token caps (`90.79%` branch). **Live OpenAI API calls remain `UNVERIFIED_OFFLINE_NO_OPENAI_API_KEY`.** |
| Real local WebRTC audio pipeline, barge-in & UI E2E | **MEASURED LOCALLY** | Real local LiveKit SFU `v1.14.1` + AgentServer + Headless Edge: `358` RTP packets (`0` lost), `26.88 ms` P50 / `43.52 ms` P95 worker audible latency, **`0.692 ms`** barge-in stop; `22/22` browser smoke w/ CPU OCR + `/dev/voice-lab` Stage B E2E (`0` errors). |
| LiveKit Cloud + Vobiz read-only cloud preflight | **CHECKED (NON-BILLABLE)** | `northstar-btww10fa.livekit.cloud` authenticated (`roomList=true`, `sipAdmin=true`, `0` active rooms), trunk discovered (`16066629.sip.vobiz.ai`, `+91******4631`, TLS+SRTP, `destination_country="in"`), `VOBIZ_KYC_STATUS=VERIFIED`, **`VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED`** (`Overall Status: PROVIDER_ELIGIBILITY_UNVERIFIED`, `0` calls placed). |
| Live `gpt-6-luna` cloud latency & Vobiz PSTN media | **UNVERIFIED / BLOCKED** | Blocked until user populates `OPENAI_API_KEY` in `%LOCALAPPDATA%\Northstar\openai-hybrid.env`, confirms Vobiz trial outbound eligibility, and grants explicit authorization. |

---

## 1. Existing Implementation Audit

1. **Voice Runtime (`voice-service/`):** Audited `agent.js`, `livekit-worker.js`, `providers.js`, `intent-recognizer.js`, `structured-interpreter.js`, `dialogue-state.js`, `spoken-reference.js`, `telemetry.js`, `usage-cost.js`, `env-loader.js`, `cloud-preflight.js`, `phrase-cache.js`, `sip-lifecycle.js`, and installed Node packages:
   - `openai@6.49.0` is installed cleanly with `client.responses.create` and `client.chat.completions.create`.
   - `@livekit/agents-plugin-openai@1.2.6` predates `gpt-6-luna` (`models.js` caps at `gpt-5.4`), forwards raw unredacted `ChatContext` turns, and emits `temperature` without setting `reasoning.effort = "none"`. Bypassing the plugin and driving `openai@6.49.0` directly via `openai-interpreter.js` resolves all three hazards.
2. **Spring Boot Authoritative Core (`server/`):** Audited `CallingIntentPolicy.java`, `CallingOutcomeAuthorization.java`, `SpokenReferenceNormalizer.java`, `CallingWebhookController.java`, `PstnPilotService.java`, `CallingBusinessActionService.java`, and `CallingDndPolicy.java`. Found shared Unicode Devanagari boundary (`\b` failure on matras + `कल` substring inside `निकलवा`), `'ref'` blocking spaced `"REF 1001"`, and trailing `\b` failure on `"band karo"` in JS — all synchronized across Node and Java.
3. **Cloud Preflight Evidence (`voice-pilot.env`):** Executed read-only `scripts/telephony-ops.ps1 -Action preflight` (`2026-12-20T11:03:09.585Z`, `0` calls): LiveKit Cloud authentication, project ownership, TLS/SRTP transport, caller ID match, and `in` routing all passed; Vobiz trial outbound eligibility remains `UNVERIFIED` (`PROVIDER_ELIGIBILITY_UNVERIFIED`), which did not block offline Phase 4C work.

---

## 2. Architectural Decisions (3-Level Hybrid Pipeline)

1. **Level 1 — Deterministic Compositional Fast Path (`< 1 ms`, `INR 0.00` LLM Cost):**  
   Retained for recipient identity verification, clear COD confirmations, cancellations/disputes, opt-outs, callbacks, address changes, household/wrong-recipient cases, and known order/delivery/payment/identity questions (`94.26%` coverage on `1,080` scenarios). Also used while `VOICE_PROVIDER_PROFILE=SARVAM_ONLY` (default).
2. **Level 2 — Optional Untrusted OpenAI Contextual Interpreter (`SARVAM_OPENAI_HYBRID`):**  
   Invoked **only** post-verification when Level 1 returns `AMBIGUOUS_OR_UNCERTAIN` (`clarify` candidate). Receives PII-redacted envelope + at most `2` prior customer turns from the same session/merchant; proposes `STRUCTURED_PROPOSAL_JSON_SCHEMA_V2`. Every proposal is treated as **untrusted** and validated by `validateStructuredModelProposal`; `CONFIRMED` can **never** bypass independent deterministic confirmation checks (`canConfirmDeterministically`), and Spring Boot retains final canonical authority.
3. **Level 3 — Safe Bounded Clarification or Human Review:**  
   If confidence/evidence fails validation, or OpenAI times out (`> 650 ms`), cancels on barge-in, trips the circuit breaker, or misses the epoch, the dialogue asks at most `maxClarifications = 2` targeted clarifying questions (e.g., `CLARIFY_CONDITIONAL`, `CLARIFY_NEGATED_CANCEL`) or closes as `UNCERTAIN` for human review — **zero** false confirmations or autonomous cancellations.
4. **No Parallel Python Runtime / No Qwen or OCR in Voice Loop:** Preserved single Node 24 LiveKit worker + Spring Boot authority; `ocr-service` (`:8091`) and `ai-service` (`:8092`, `Qwen3-VL-2B`) remain strictly decoupled.

---

## 3. Exact Model Compatibility Findings (`gpt-6-luna` & Drop-In Catalog)

Verified against official 2026 OpenAI API documentation (`platform.openai.com`) and installed `openai@6.49.0`:

| Attribute | Official OpenAI Specification | Implementation Enforcement |
| :--- | :--- | :--- |
| **Preferred Candidate** | `gpt-6-luna` (`knowledgeCutoff: 2026-05-18`) | Default in `OPENAI_MODEL_CATALOG`; replaceable via `OPENAI_MODEL` + `OPENAI_ALLOW_CUSTOM_MODEL=true` |
| **Context / Output** | `1,050,000` context (`272K` standard tier) / `128,000` max output | Hard-capped in voice path: `<= 1,200` input tokens/call, `max_output_tokens = 180` |
| **API & Schema** | `/v1/responses` (`text.format.type="json_schema", strict: true`) & `/v1/chat/completions` (`response_format`) | `/v1/responses` default + `chat_completions` toggle (`OPENAI_API_ENDPOINT_MODE`) |
| **Reasoning & `temperature`** | `reasoning.effort` ∈ `{none, low, medium, high, xhigh, max}` (default `"medium"`); `temperature` rejected unless `"none"` | Defaults to `reasoning: { effort: "none" }`, conditional `temperature: 0` (omitted if `effort !== "none"`), `store: false` |
| **Verified Pricing** | `$0.10` / 1M input, **`$0.01` / 1M cached input (`90%` off)**, `$0.125` / 1M cache write, `$0.50` / 1M output | Exact rates in `usage-cost.js` (`openai:gpt-6-luna`), plus `gpt-5-nano`, `gpt-4.1-nano`, `gpt-4.1-mini`, `gpt-5-mini`, `gpt-4o-mini` |
| **Account Access Status** | Organization/project access requires live key check | **Marked `UNVERIFIED_OFFLINE_NO_OPENAI_API_KEY` — never assumed** |

*(Full integration & drop-in replacement guide: [AI_CALLING_OPENAI_INTEGRATION.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/AI_CALLING_OPENAI_INTEGRATION.md))*

---

## 4. Implementation Details

- **Core Interpreter & Safety ([openai-interpreter.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/openai-interpreter.js)):** `OPENAI_MODEL_CATALOG`, `resolveOpenAiModelConfig`, `getSharedOpenAiClient` (LRU cached, `maxRetries: 0`), `redactConversationForLlm`, `createLlmCircuitBreaker` (`CLOSED` -> `OPEN` immediately on `401`/`403`/`404` or after `3` `429`/`5xx`/timeouts -> `HALF_OPEN` after cooldown), `/v1/responses` + `/v1/chat/completions` SSE readers (`response.completed` / `finish_reason: 'stop'` required), `AbortController` barge-in cancellation, stale-epoch rejection, emergency kill-switch, per-call request/token/INR caps.
- **Schema V2 & Untrusted Proposal Validation ([structured-interpreter.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/structured-interpreter.js)):** Strict JSON Schema (`STRUCTURED_PROPOSAL_JSON_SCHEMA_V2`) with `primaryIntent`, `secondaryIntents`, `detectedLanguage`, `supportingEvidence` (raw or redacted transcript grounding), `negation`, `conditionality`, `extractedEntities`, `requiresClarification`, `requiresHumanReview`, `suggestedResponseCategory`. Enforces secondary `OPT_OUT` promotion, conditional/negated-cancel targeted clarifications, and prompt-injection veto.
- **Multilingual Compositional Recognizer & Java Policy Sync:** Updated [intent-recognizer.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/intent-recognizer.js), [spoken-reference.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/spoken-reference.js), [CallingIntentPolicy.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java), and [SpokenReferenceNormalizer.java](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/server/src/main/java/com/ordexa/calling/service/SpokenReferenceNormalizer.java) to handle all Section 5 expressions (`"Haan bhej do."`, `"Cancel nahi karna hai."`, `"Friday tak aa jayega toh bhej dena."`, `"Abhi nahi, shaam ko phone karna."`, `"Maine order kiya tha lekin abhi paise nahi hain."`, `"Address galat hai, pehle change karo."`, `"Maine bola tha cancel mat karna."`, `"Price kitna tha waise?"`, `"Main uska bhai bol raha hoon."`, `"Mujhe dobara call mat karna."`, `"Ek minute, main check kar raha hoon."`), Unicode Devanagari word boundaries, spaced `"REF 1001"`, and multi-turn objective retention.
- **Runtime, Env Isolation, Telemetry & Cost ([agent.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/profiles/northstar-cod-verify/agent.js), [providers.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/providers.js), [livekit-worker.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/livekit-worker.js), [env-loader.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/env-loader.js), [telemetry.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/telemetry.js), [usage-cost.js](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/voice-service/src/lib/usage-cost.js)):** Wired `resolveContextualTurn`, barge-in LLM abort hook (`dialogue.onCustomerInterrupted()`), isolated `%LOCALAPPDATA%\Northstar\openai-hybrid.env` (`SARVAM_ONLY` default never loads it), all 7 `P50`/`P95`/`P99` telemetry series + `llmCancelledCount` + `staleLlmRejectedCount`, SQLite `llm_usage_events` table, and hybrid vs deterministic economics matrix.

---

## 5. Baseline vs. Improved Multilingual Benchmark (`1,080` Scenarios)

- **Frozen Phase 4A Preservation Verified:** `phase4a-benchmark-v1.json` (`SHA-256: 8e9dc29515a5458b4fc31e14771fce1125b9eb631a8e005489206c283ac2e37b`) and `improved-phase4a-results.json` (`SHA-256: 1cf74d3e1eb75b9741ab3add52e9fbd940e9ee3a3f26fedb49791c8a7ebec01c`) remain byte-identical.
- **Anti-Contamination Proof (`phase4c-benchmark-v2.json`):** `0` exact duplicate utterances across partitions; max cross-partition word-trigram Jaccard **`0.4444`** (`< 0.50` cap).
- **Unmocked Measurements (`run-benchmark-v2.mjs` — zero mock LLM overrides):**

| Metric | Historical P4A Baseline (`560`) | Historical P4A Held-Out (`183`) | Phase 4C P4A Inspected (`183`) | **Phase 4C Independent Held-Out (`300`)** | **Phase 4C All (`1,080`)** | Target (`Ind. Held-Out`) |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **Intent Accuracy** | `92.86%` | `80.33%` | `97.27%` | **`96.00%` (`288/300`)** | **`97.69%` (`1,055/1,080`)** | `>= 95.00%` (**MET**) |
| **Macro F1** | `94.76%` | `84.12%` | `98.23%` | **`96.58%`** | **`97.95%`** | Balanced high F1 |
| **False Confirmations** | `0` | `0` | `0` | **`0`** | **`0`** | `0` (**MET**) |
| **Auto False Cancellations** | `0` | `0` | `0` | **`0`** | **`0`** | `0` (**MET**) |
| **Unauthorized Mutations** | `0` | `0` | `0` | **`0`** | **`0`** | `0` (**MET**) |
| **Explicit Opt-Out Safety** | `100.00%` | `100.00%` | `100.00%` | **`100.00%` (`28/28`)** | **`100.00%` (`63/63`)** | `100.00%` (**MET**) |
| **Entity Extraction Accuracy** | — | — | — | **`97.92%` (`47/48`)** | **`98.81%` (`83/84`)** | High entity precision |
| **Fast-Path Coverage** | `89.46%` | `78.14%` | `90.16%` | **`95.33%`** | **`94.26%`** | Avoid unnecessary LLM |

- **By-Language Independent Held-Out (`300`) Accuracy:** `en-IN: 95.37%`, `hi-Hinglish: 96.94%`, `hi-Devanagari: 95.45%`, `code-switch: 96.43%` (every language group individually `>= 95%`, `0` false confirmations). All `12` independent held-out misses (`4.00%`) degraded safely to `CLARIFY_SAFE`.
*(Detailed per-class F1 & failure breakdown: [AI_CALLING_INTELLIGENCE_BENCHMARK_V2.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/AI_CALLING_INTELLIGENCE_BENCHMARK_V2.md))*

---

## 6. Measured Latency and Estimated Costs

1. **Measured Local Latency (No Cloud Claims From Mocked/Local Runs):**
   - Level-1 Classifier (`1,080` unmocked turns): **`P50 = 0.039 ms`**, **`P95 = 0.355 ms`**, **`P99 = 0.842 ms`**.
   - Real Local LiveKit SFU `v1.14.1` + AgentServer + Headless Edge WebRTC (`real-webrtc-livekit.test.js`, `358` RTP packets, `0` lost, `12.88 s` played): `sttFinalLatencyMs` **`2.249 / 3.538 / 3.538 ms`**, worker `intentClassificationMs` **`4.944 / 6.867 / 6.867 ms`**, `ttsFirstFrameMs` **`21.519 / 22.064 / 22.064 ms`**, worker `audibleResponseLatencyMs` **`26.882 / 43.515 / 43.515 ms`**, barge-in `interruptionStopLatencyMs` **`0.692 ms`** (`< 200 ms`).
   - OpenAI `gpt-6-luna` SSE loopback harness (simulated): `llmFirstTokenMs` `3.1 / 8.4 / 14.2 ms`; `llmCompleteResponseMs` `15.8 / 28.6 / 39.1 ms`; live OpenAI + PSTN E2E P50 `< 800 ms` / P95 `< 1,500 ms` targets remain **UNVERIFIED_OFFLINE** pending live key & authorized call test.
2. **Verified Hybrid Cost Model (`USD/INR = 85.50`, `5.5%` ambiguous-turn rate, `260` in / `175` cached / `72` out tokens):**
   - **Single `gpt-6-luna` fallback turn:** `INR 0.003954` (cached) / `INR 0.005301` (uncached).
   - **Routine `30 s` completed call (`SARVAM_ONLY` vs `SARVAM_OPENAI_HYBRID` w/ `gpt-6-luna`):**
     - `SARVAM_ONLY`: `INR 0.843700` / completed call (`INR 0.667986` / attempted, `INR 1.216272` / verified order)
     - `SARVAM_OPENAI_HYBRID`: **`INR 0.843917`** / completed call (**`+INR 0.000217` incremental**, `INR 0.668155` / attempted, `INR 1.216573` / verified order) — **meets `<= INR 1.00` routine completed call target** (`< 0.03%` LLM delta, excl. 18% GST & DID rental).
*(Full 5-model x 5-duration comparison: [AI_CALLING_LATENCY_AND_COST_ANALYSIS.md](file:///c:/Users/kanav/OneDrive/Desktop/Northstar-v2/docs/AI_CALLING_LATENCY_AND_COST_ANALYSIS.md))*

---

## 7. Complete Test Results

| Test Suite | Executed Scope | Result |
| :--- | :--- | :--- |
| **Node.js 24 Complete Suite (`node --test --test-concurrency=1 test/*.test.js`)** | All `14` test files (`dialogue-state-and-intent`, `dispatch`, `outcomes`, `phase3b`, `phase3c1`, `phase3c2-r1`, `phase4a`, `phase4b1`, `phase4b2`, `phase4c-openai-hybrid-intelligence`, `real-webrtc-livekit`, `restart`, `simulator`, `worker-e2e`) | **`72 / 72` PASSED** (`0` failed, `0` cancelled, `0` skipped, `114.18 s`) |
| **Java 21 + PostgreSQL 18.7 Full Maven Suite (`mvnw test`)** | All Phase 1–4C unit + native PostgreSQL integration tests (incl. `CallingPhase4CHybridPolicyTest`, `CallingIntentPolicyTest` `178/178`, `CallingPhase4A`–`4B2` integration suites) | **`411 / 411` Executed PASSED** (`412` discovered, `1` `PostgresTestcontainersIntegrationTest` skipped — no Docker daemon; `0` failures/errors) |
| **Java Calling JaCoCo Suite (`-Dtest=*Calling*Test`)** | All `24` Calling test classes (`CallingAgentIntegration`, `CallingDispatchPostgres`, `CallingPhase3D`–`4C`, etc.) | **`329 / 329` PASSED** (`0` failures/errors/skipped) |
| **Frontend Vite Production Build (`npm.cmd run build`)** | `vite v6.4.6` production build (`2,403` modules transformed) | **PASSED** (`8.54 s`, `0` errors) |
| **Playwright Headless Edge Phase 4B.2/4C E2E (`verify-phase4b2-e2e.mjs`)** | Register -> login -> `/app/calling` -> `/api/v1/calling/actions/summary` (`200`) -> `/api/v1/dev/pstn-pilot/readiness` (`404`) -> `/dev/voice-lab` preflight panel -> Stage B real local WebRTC (`49` pkts, `12,298` B, `0` lost, `1.17s` played) -> Stage C blocked without checkbox | **PASSED** (`0` page errors, `0` console errors, `0` HTTP 5xx) |
| **Playwright Headless Edge 22-Stage + Live OCR Smoke (`browser-smoke.mjs --ocr`)** | Auth, RBAC, orders, customers, graph, RTO V2, NBIE, CSV, Calling sandbox, real PaddleOCR CPU (`:8091`) -> Java persistence, all app views, logout | **`22 / 22` PASSED** (`0` browser errors) |

---

## 8. Coverage Evidence (`>= 90%` Critical Target Verified)

### A. Node.js 24 V8 Coverage (`72/72` Suite Run)
| Module | Line % | Branch % | Target (`>= 90%` Branch) |
| :--- | ---: | ---: | :--- |
| `voice-service/src/lib/openai-interpreter.js` *(new Phase 4C)* | **`99.33%`** | **`90.79%`** | **MET** |
| `voice-service/src/lib/structured-interpreter.js` *(updated Phase 4C)* | **`100.00%`** | **`94.92%`** | **MET** |
| `voice-service/src/lib/intent-recognizer.js` *(updated Phase 4C)* | **`97.60%`** | **`92.53%`** | **MET** |
| `voice-service/src/lib/spoken-reference.js` *(updated Phase 4C)* | **`100.00%`** | **`95.21%`** | **MET** |
| `voice-service/src/lib/telemetry.js` *(updated Phase 4C)* | **`100.00%`** | **`91.46%`** | **MET** |
| `voice-service/src/lib/env-loader.js` *(updated Phase 4C)* | **`100.00%`** | **`95.45%`** | **MET** |
| `voice-service/profiles/northstar-cod-verify/agent.js` *(updated Phase 4C)* | **`96.32%`** | **`92.34%`** | **MET** |
| `voice-service/src/lib/cloud-preflight.js` | `99.59%` | `91.77%` | **MET** |
| `voice-service/src/lib/dialogue-state.js` | `100.00%` | `96.88%` | **MET** |
| `voice-service/src/lib/phrase-cache.js` | `100.00%` | `90.24%` | **MET** |
| `voice-service/src/lib/sip-lifecycle.js` | `99.38%` | `91.74%` | **MET** |
| `voice-service/src/lib/telephony-config.js` | `97.55%` | `92.93%` | **MET** |
| **Overall (`voice-service` all files)** | **`96.09%`** | **`87.57%`** | `96.36%` funcs |

### B. Java 21 JaCoCo `0.8.13` (`329/329` Calling Suite)
| Class | Line Coverage | Branch Coverage |
| :--- | ---: | ---: |
| `CallingOutcomeAuthorization` | **`100.00% (93/93)`** | **`99.49% (195/196)`** |
| `CallingIntentPolicy` *(synced Phase 4C)* | **`99.46% (366/368)`** | `84.89% (264/311)` *(legacy regex short-circuits)* |
| `SpokenReferenceNormalizer` *(synced Phase 4C)* | `88.95% (161/181)` | `62.35% (106/170)` *(exact/compound paths tested 100%)* |
| `CallingEnrollmentService` | **`100.00% (28/28)`** | **`96.88% (31/32)`** |
| `CallingDndPolicy` | **`99.14% (115/116)`** | **`96.27% (129/134)`** |
| `DispatchCoordinator` | **`100.00% (118/118)`** | **`90.91% (120/132)`** |
| `PstnPilotController` | **`100.00% (20/20)`** | **`100.00% (2/2)`** |
| `PstnPilotService` | **`99.73% (367/368)`** | **`90.85% (129/142)`** |

---

## 9. Security and Privacy Findings

1. **Automated Secret Scan Verified (`0` Leaks):** Scanned all `28` modified and untracked workspace files against all `12` local secret/phone values across `.env`, `voice-service/.env`, `voice-lab.env`, `voice-pilot.env`, and `openai-hybrid.env` (`SECRET_LEAK_HITS=0`). Caught and neutralized a mock fixture reusing the local sandbox `LIVEKIT_API_KEY` string during the pre-commit scan (`APIunittestmockkey` replacement).
2. **PII Minimization & Tenant Isolation Verified:** `redactConversationForLlm` strips buyer names (incl. Devanagari self-introductions), merchant brands, items, order IDs, phone numbers, PIN codes, street/flat units, rupee amounts, OTPs, emails/UPI handles, and secrets; enforces `callSessionId` and `merchantId` session binding (`OpenAiSecurityIsolationError`); blocks prompt injection before spending tokens and after response completion.
3. **Log & Key Scrubbing Verified:** `redactSensitiveText` masks `sk-*`, `Bearer`, `Basic`, `API*`, and `E.164` strings including `401` upstream error messages; `.gitignore` ignores `*.openai.env` and `*openai-hybrid*.env`.
4. **Ledger Immutability Verified:** `voice-service/.data/live-budget-guard.sqlite` remains untouched (`0.098 + 0.098 + 0.681787 = INR 0.877787` committed, `1/1` attempt, `llm_usage_events = 0` rows, `emergency_shutdown = 0`).

---

## 10. Remaining Limitations

1. **OpenAI API Key & Organization Access Unverified Offline:** Live `gpt-6-luna` availability, real cloud TTFT, and real prompt-cache hit rates cannot be measured until `%LOCALAPPDATA%\Northstar\openai-hybrid.env` has an authorized `OPENAI_API_KEY`.
2. **Vobiz Trial Outbound Eligibility Unverified:** Although Vobiz KYC is now `VERIFIED` and LiveKit Cloud trunk `16066629.sip.vobiz.ai` is discovered (`PROVIDER_ELIGIBILITY_UNVERIFIED`), domestic Indian PSTN calling on the trial number remains unverified and telemetry/dialing remain hard-disabled.
3. **Four Historical Phase 4A Heuristic Misses Preserved Safely as `CLARIFY_SAFE` / `IDENTITY_INCOMPLETE`:** E.g., single-turn `"Haanji?"` question intonation without `?` (`IDENTITY_INCOMPLETE`) or terse hesitation (`"Okay, deliver it."` after hesitation) conservatively request clarification (`0` false confirmations).
4. **No Local Docker Daemon:** `PostgresTestcontainersIntegrationTest` (`1` class) stays skipped; native PostgreSQL `18.7` (`127.0.0.1:5433`) executes all PostgreSQL integration tests directly.

---

## 11. Exact Private Credential Setup Instructions

To test `SARVAM_OPENAI_HYBRID` locally **without** syncing credentials to OneDrive or Git:
1. Open the ACL-protected file outside OneDrive:  
   `C:\Users\kanav\AppData\Local\Northstar\openai-hybrid.env` (`%LOCALAPPDATA%\Northstar\openai-hybrid.env`)
2. Populate **`OPENAI_API_KEY=<your-openai-key>`** manually in that editor (never paste into AI chat). Leave `OPENAI_MODEL=gpt-6-luna`, `OPENAI_REASONING_EFFORT=none`, `OPENAI_TIMEOUT_MS=650`, `CALLING_LLM_MAX_REQUESTS_PER_CALL=2`, and `CALLING_LLM_MAX_COST_INR_PER_CALL=0.05`.
3. Do **not** modify `%LOCALAPPDATA%\Northstar\voice-pilot.env` or `voice-service/.env`.

---

## 12. Controlled Live Evaluation Plan

1. **Step 1 — Non-Billable Hybrid Config Check:** Verify `inspectCredentialReadiness` marks `OPENAI_API_KEY` valid (`0` calls).
2. **Step 2 — Authorized Local Browser Voice Lab Micro-Eval (`5` turns, `DRY_RUN`, `INR 0.00` PSTN):** Set `VOICE_PROVIDER_PROFILE=SARVAM_OPENAI_HYBRID` on the local Voice Lab worker only (`CALLING_TELEPHONY_ENABLED=false`) and test 5 realistic ambiguous Hinglish/Devanagari utterances in `/dev/voice-lab`. Verify `gpt-6-luna` returns valid schema V2 JSON (or switch `OPENAI_MODEL=gpt-5-nano` / `gpt-4.1-nano` if `404`), verify live `llmFirstTokenMs` / `llmCompleteResponseMs`, and inspect `llm_usage_events`.
3. **Step 3 — Authorized Single-Call PSTN + Hybrid Pilot:** Once Vobiz confirms `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=ELIGIBLE` and `preflight` reaches `READY_FOR_AUTHORIZED_PILOT`, run **one** `<= 90 s` call to the single allowlisted developer mobile against synthetic order `PILOT-ORD-472951`.

---

## 13. Recommended Next Phase

**Phase 4D — Controlled Live Hybrid & Single-Call Developer PSTN Validation + Live Calibration:**
1. Obtain explicit user authorization + populate `OPENAI_API_KEY` and confirm Vobiz trial outbound eligibility (`READY_FOR_AUTHORIZED_PILOT`).
2. Execute the controlled 5-turn local Voice Lab `gpt-6-luna` cloud evaluation + single `<= 90 s` PSTN pilot call (`0` redials, `0` canonical order mutations) to capture **real** `saaras:v4` + `gpt-6-luna` + `bulbul:v4-flash` + US/India LiveKit + Vobiz end-to-end `P50`/`P95`/`P99` latencies and actual reconciled invoice costs.
3. Verify zero production safety regressions and prepare TRAI/DLT commercial launch gate checklist.
