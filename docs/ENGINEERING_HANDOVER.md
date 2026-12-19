# NORTHSTAR — Engineering Handover

**Date:** 19 December 2026 (Asia/Kolkata)  
**Active Branch:** `feat/calling-intelligence-optimization`  
**Latest Verified Phase 4A Code Checkpoint:** `81696986a16b0b837c90c9cdfb7b2d9f32270658` (`feat/calling-intelligence-optimization`)  
**Phase 3D Verified Baseline:** `64f607e0bb01d049c8507ee69b5f2348e2dc728b` (`feat/calling-business-action-execution`)  
**Phase 3C.2-R1 Audio & Worker Baseline:** `1c41dcbe3f0f3aed7a33c826e2193ed12af609a9` (`feat/calling-live-provider-validation`)  
**Phase 3C.1 Verified Baseline:** `f8b946f6dddb65ecf6a08d2e6c61405570bc9bb3`  
**Phase 3B Verified Baseline:** `1f09c3a778b7ffe4b9a11e68743b5f03a372a496` (handover `046d0b0`, `feat/calling-real-voice-runtime`)  
**Phase 3A Verified Baseline:** `92d498a5a85a0fcbc5abd04246159107db2351cc` (handover `0b8c4d2`, `feat/calling-conversational-intelligence`)  
**Phase 2D Verified Baseline:** `455fa878945122251cdc21f935b673f8975d80d5` (handover `644f8e7`, `feat/calling-unified-cod-enrollment`)  
**Phase 2C Verified Baseline:** `46b9fc6769655b3b6d92148320525e4ade7344ad` (handover `ae8e165f88bde26bdb9bc1328bc73c998be3d480`, `feat/calling-durable-dispatch-v2`)  
**Preserved Phase 2C Draft Branch:** `953d6ee` (`feat/calling-durable-dispatch`, preserved untouched)  
**Phase 2B Verified Baseline:** `ea5049ba74adea7d45da856f662d23a4dbb0123c` (handover `1bb87ac`, `feat/calling-outcome-authorization`)  
**Phase 2A Baseline:** `eb1bcfe53445dbb672dfa4e96b10b30af74949f5` (`feat/calling-simulator-isolation`)  
**Original Main Baseline:** `5a48e833b04094fb0670a67d16a531a16f2e8df9` (`main`)

---

## 1. Current Architecture

- **Authoritative Core (`server/`):** Java 21, Spring Boot 3.4.3, Spring Security (stateless workspace JWT + RBAC), Hibernate 6.6 (`ddl-auto=validate`), Flyway (`V1`–`V15`), PostgreSQL 18.7. Spring Boot remains the sole business decision-maker for canonical order ingestion, unified COD calling enrollment (`CallingEnrollmentService`), durable dispatch outbox state (`call_dispatches`), post-verification order context (`POST /api/v1/calling/webhooks/context`), compositional outcome authorization (`CallingOutcomeAuthorization` + `CallingIntentPolicy` + `SpokenReferenceNormalizer`), durable business action execution with immediate provisional opt-out suppression & `VOICE_ONLY` / `ALL_CHANNELS` channel scope (`CallingBusinessActionService`, `OptOutScope`, `call_business_actions`), `ADMIN`-gated contact-eligibility restoration (`POST /api/v1/calling/customers/{customerId}/restore-contact-eligibility`), timezone-aware callback scheduling & `12h` overdue callback expiry (`CallingDndPolicy`), evidence-separated 4-pillar RTO V2 scoring (`RtoRiskScoringService`, `RtoRiskAssessmentService`), NBIE rescue recommendations, and isolated developer Voice Lab coordination (`VoiceLabController` / `VoiceLabService`, disabled by default).
- **Real-Time WebRTC & Conversational Voice Subsystem (`voice-service/`):**
  - Node `v24.19.0` HTTP dispatch & status gateway (`src/server.js`, port `3104`, running in `DRY_RUN` with `liveCallsEnabled: false`) backed by durable local SQLite WAL ledgers (`src/lib/dispatch-ledger.js` and `src/lib/usage-cost.js` live-budget guard preserved untouched at `INR 0.877787 / INR 5.00`).
  - Real LiveKit WebRTC runtime (`@livekit/agents@1.2.6`, `@livekit/rtc-node@0.13.25`, `@livekit/agents-plugin-silero@1.2.6` local 8 kHz ONNX VAD, plus official v4/v3 streaming adapters in `src/lib/sarvam-adapters.js` for `Sarvam saaras:v4` `codemix` STT and `bulbul:v4-flash` `simran_enhi_customer` TTS) paired with native loopback `livekit-server.exe` (`v1.14.1`).
  - Compositional contextual intent engine (`src/lib/intent-recognizer.js`, `92.86%` overall / `80.33%` blind held-out accuracy across `560` multilingual scenarios, `89.46%` deterministic fast-path coverage, `0` false confirmations), validated untrusted-proposal structured LLM fallback (`src/lib/structured-interpreter.js`), `SARVAM_ONLY` & `SARVAM_OPENAI_HYBRID` profiles (`src/lib/providers.js`), natural spoken currency/quantity normalizer (`formatTextForSpeechSynthesis` in `src/lib/spoken-reference.js`), concise feminine-agreement Devanagari/English prompts (`profiles/northstar-cod-verify/agent.js`), PII-free static phrase cache (`src/lib/phrase-cache.js`), `P50`/`P95`/`P99` first-turn vs subsequent-turn telemetry (`src/lib/telemetry.js`), and `20s`–`90s` unit economics model (`computeCallDurationEconomicsMatrix` in `src/lib/usage-cost.js`).
- **Frontend (`src/`):** React 18.3, Vite 6.4, Tailwind CSS, Zustand, `livekit-client@2.18.2` (`http://127.0.0.1:5173`, including `/app/calling` Business Action & Escalation merchant console and isolated `/dev/voice-lab`).
- **Intelligence Microservices:**
  - `ocr-service` (port `8091`): FastAPI + PaddleOCR CPU (`PP-OCRv5` EN + Devanagari) — verified locally.
  - `ai-service` (port `8092`): FastAPI + `Qwen/Qwen3-VL-2B-Instruct` — outside the voice loop; offline on this workstation due to CPU FP32 RAM limits.

---

## 2. Completed Milestones

| Milestone | Status | Verified Evidence |
|---|---|---|
| **Phase 0 — Local Environment** | Complete | Isolated PostgreSQL 18.7 (`:5433`, `northstar_phase0` & `ordexa_test_db`), Spring Boot (`:8080`), Vite (`:5173`), CPU OCR (`:8091`), `DRY_RUN` Voice Gateway (`:3104`). Untracked report preserved at `docs/LOCAL_DEVELOPMENT_BASELINE_REPORT.md`. |
| **Phase 1 — Technical Audit** | Complete | 13 audit reports preserved untracked under `docs/audit/`. |
| **Phase 2A — Simulator Isolation** | Complete (`eb1bcfe`) | Read-only `CallingSimulatorService` (`39/39` branches, 100%), zero external dispatch, zero canonical mutations, Node `/v1/calls/simulate-callback` retired (`404`). |
| **Phase 2B — Outcome Authorization** | Complete (`ea5049b`) | `CallingOutcomeAuthorization` + `CallingIntentPolicy`, `150/150` multilingual synthetic TSV rows, recipient verification, negation/conditional blocks, human-review gates. |
| **Phase 2C — Durable Calling Dispatch** | Complete (`46b9fc6`) | 9-state `call_dispatches` outbox (`V13` checksum `-2107061353`), `94.29%` branch / `100%` line coverage across dispatch/claim/recovery classes, Node 24 SQLite WAL ledger (`100%` ledger coverage). |
| **Phase 2D — Unified COD Enrollment** | Complete (`455fa87`) | `CallingEnrollmentService` (`96.88%` branch / `100.00%` line), all 10 canonical order intake entrypoints unified atomically. |
| **Phase 3A — Conversational Intelligence** | Complete (`92d498a`) | 13-state dialogue engine, Tier-1 fast-path + Tier-2 fallback, `175/175` multilingual synthetic TSV cases, provider-free conversation & interruption harness. |
| **Phase 3B — Real Voice Runtime, Provider Readiness & WebRTC Voice Lab** | Complete (`1f09c3a778b7ffe4b9a11e68743b5f03a372a496`) | Provisioned native `livekit-server.exe` `v1.14.1` + `@livekit/agents@1.2.6` + `@livekit/rtc-node@0.13.25` + Silero ONNX VAD; verified bidirectional WebRTC RTP audio + mid-speech barge-in; `395/395` executed Java tests; `41/41` Node 24 tests; `22/22` Edge smoke checks passing. |
| **Phase 3C.1 — Live Provider Integration, Model Modernization & Human Mic Readiness** | Complete (`f8b946f6dddb65ecf6a08d2e6c61405570bc9bb3`) | Implemented `SarvamStreamingSTT` (`saaras:v4` `codemix`) & `SarvamStreamingTTS` (`bulbul:v4-flash` `simran_enhi_customer`); `SARVAM_ONLY` profile; Pay-As-You-Go pricing & `INR 3.135` 1-attempt/90s/0-retry guard; proved 14-table canonical DB isolation. |
| **Phase 3C.2-R1 — Browser WebRTC Greeting Sync & Windows Worker Teardown** | Complete (`1c41dcb`) | Added `CLIENT_AUDIO_READY` WebRTC greeting handshake, single-frame `bulbul:v4-flash` streaming prompts, Windows Node 24 `UV_HANDLE_CLOSING` teardown fix, truthful `CONVERSATION_ESTABLISHED` gating, and preserved SQLite budget ledger (`1/1` live attempt used, `INR 0.877787 / INR 5.00` spent). Basic bidirectional human voice communication observed; **complete live COD verification conversation recorded as pending for the final integrated acceptance test**. |
| **Phase 3D — Business Action Execution & Post-Call Intelligence Integration** | Complete (`64f607e`) | Added `V14__calling_business_actions.sql`, `CallingBusinessActionService`, `PostCallIntelligenceService`, RBAC `/api/v1/calling/actions/*` endpoints, callback scheduling, version-pinned cancellation & address approvals, opt-out enforcement, human escalation, `RTO_ENGINE_V2` + NBIE post-call refresh, and `/app/calling` merchant console. |
| **Phase 4A — Voice Intelligence, Conversational Quality & Performance Engineering** | Complete (`8169698`) | Added `V15__calling_opt_out_scope_and_timezone.sql`; immediate provisional opt-out suppression (`VOICE_ONLY` vs `ALL_CHANNELS`) + `ADMIN` restoration; risk-neutral operational escalation (`0` RTO pts vs evidence-backed refusal risk) + idempotent monotonic `assessAndPersist`; `ZoneId` callback scheduling + `12h` overdue callback expiry; `560`-scenario multilingual benchmark (`377` Dev + `183` blind Held-Out, max Jaccard `0.4167 < 0.65`) lifting overall accuracy `55.54% -> 92.86%`, Macro F1 `61.58% -> 94.76%`, blind held-out accuracy `49.73% -> 80.33%` (`+30.60 pp`), fast-path `56.96% -> 89.46%` with **`0` false confirmations**; validated untrusted structured fallback (`structured-interpreter.js`); concise spoken prompts + `formatTextForSpeechSynthesis`; real local WebRTC latency (`110.04 ms` 1st turn incl. `76.43 ms` `/webhooks/context`, `43.86 ms` subsequent turn, `0.895 ms` barge-in); `20s`–`90s` unit economics (`INR 0.844` per `30s` completed call, `INR 1.216`/verified order); `405/405` executed Java tests (`>= 93.33%`–`100%` JaCoCo branch on all targeted policy/risk classes), `55/55` Node 24 + WebRTC tests, 16-step integrated PG+Node acceptance suite across all 8 workflows, Vite build, and Google Chrome E2E (`0` console/5xx errors). Full report: `docs/AI_CALLING_PHASE_4A_INTELLIGENCE_OPTIMIZATION_REPORT.md`. |

---

## 3. Remaining Blockers & Operational Constraints

1. **Complete Live COD Verification Pending Final Integrated Acceptance Test:** Basic bidirectional human voice communication was experienced in Phase 3C.2-R1 (`1/1` authorized live attempt consumed, `INR 0.877787` committed out of `INR 5.00` cap; `LIVE_BUDGET_MAX_ATTEMPTS=1` and ledger preserved untouched). One explicitly authorized end-to-end human microphone COD verification conversation remains scheduled for the final integrated acceptance test.
2. **Spoken Order-Reference Recall Friction:** Default policy preserves full buyer name + full alphanumeric order reference (`ORD-...`). A full trade-off matrix comparing full reference vs last-4 digits / 6-digit delivery PIN vs locality/category vs OTP is documented in Section 6 of `docs/AI_CALLING_PHASE_4A_INTELLIGENCE_OPTIMIZATION_REPORT.md` awaiting product/security sign-off.
3. **Production Activation Gates:** Live PSTN/SIP telephony (`CALLING_DISPATCH_MODE=DRY_RUN`, `CALLING_PROVIDER=SANDBOX` preserved), telecom DLT KYC, per-second SIP trunk provisioning (required to maintain sub-`INR 1.00` routine `30s` call unit economics vs `60s`-pulse billing), cloud audio egress storage, and multi-replica shared idempotency storage remain gated behind commercial pilot authorization.
4. **Host Constraints:** Single-host SQLite WAL ledgers (`dispatch-ledger.js` and `live-budget-guard.sqlite`), positive-only LiveKit participant lookup (`livekit-server-sdk@2.15.1`), workstation CPU RAM block on `Qwen3-VL-2B` (`15.73 GiB` RAM, Intel Iris Xe), and no local Docker daemon.

---

## 4. Exact Next Tasks (Recommended Next Milestone)

1. **Final Integrated Live Acceptance Test & Pilot Sign-Off:**
   - Execute the single explicitly authorized end-to-end human microphone COD verification run exercising live `Sarvam saaras:v4` + `bulbul:v4-flash`, Phase 4A compositional intent recognition & natural spoken prompts, durable business action execution, post-call `RTO_ENGINE_V2` + NBIE updates, and merchant console review.
2. **Production Deployment Packaging, Runbooks & Observability:**
   - Finalize production environment profiles, database backup/restore verification, structured metrics/alerting thresholds, and SIP provider onboarding checklist ahead of controlled merchant staging.
