# NORTHSTAR — Engineering Handover

**Date:** 19 December 2026 (Asia/Kolkata)  
**Active Branch:** `feat/calling-business-action-execution`  
**Phase 3C.2-R1 Audio & Worker Baseline:** `1c41dcbe3f0f3aed7a33c826e2193ed12af609a9` (`feat/calling-live-provider-validation`)  
**Latest Verified Phase 3C.1 Code Checkpoint:** `f8b946f6dddb65ecf6a08d2e6c61405570bc9bb3`  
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

- **Authoritative Core (`server/`):** Java 21, Spring Boot 3.4.3, Spring Security (stateless workspace JWT + RBAC), Hibernate 6.6 (`ddl-auto=validate`), Flyway (`V1`–`V14`), PostgreSQL 18.7. Spring Boot remains the sole business decision-maker for canonical order ingestion, unified COD calling enrollment (`CallingEnrollmentService`), durable dispatch outbox state (`call_dispatches`), post-verification order context (`POST /api/v1/calling/webhooks/context`), Phase 2B/3A/3B outcome authorization (`CallingOutcomeAuthorization` + `CallingIntentPolicy` + `SpokenReferenceNormalizer`), Phase 3D durable business action execution (`CallingBusinessActionService`, `call_business_actions`), synchronous post-call RTO V2 + NBIE synchronization (`PostCallIntelligenceService`), isolated developer Voice Lab coordination (`VoiceLabController` / `VoiceLabService`, disabled by default), deterministic 4-pillar RTO scoring, and NBIE rescue recommendations.
- **Real-Time WebRTC & Conversational Voice Subsystem (`voice-service/`):**
  - Node `v24.19.0` HTTP dispatch & status gateway (`src/server.js`, port `3104`, running in `DRY_RUN` with `liveCallsEnabled: false`) backed by durable local SQLite WAL ledgers (`src/lib/dispatch-ledger.js` and `src/lib/usage-cost.js` live-budget guard initialized at `INR 0.00`).
  - Real LiveKit WebRTC runtime (`@livekit/agents@1.2.6`, `@livekit/rtc-node@0.13.25`, `@livekit/agents-plugin-silero@1.2.6` local 8 kHz ONNX VAD, plus thin official v4/v3 streaming adapters in `src/lib/sarvam-adapters.js` for `Sarvam saaras:v4` `codemix` STT and `bulbul:v4-flash` `simran_enhi_customer` TTS alongside optional OpenAI/ElevenLabs plugins) paired with native loopback `livekit-server.exe` (`v1.14.1`, managed via `scripts/voice-lab-stack.ps1`).
  - Explicit `SARVAM_ONLY` (LLM disabled, no `OPENAI_API_KEY` required) and `SARVAM_OPENAI_HYBRID` profiles (`src/lib/providers.js`), secret-free `.env` loader & credential readiness inspector (`src/lib/env-loader.js`), corrected Sarvam Pay-As-You-Go pricing (`INR 0.49/min` STT, `INR 2.00/1k` `bulbul:v4-flash`, `INR 3.00/1k` `bulbul:v3`) with 1-attempt / 90s / 0-retry / 1,200-char controlled budget guard (`INR 3.135` worst-case exposure, `LIVE_BUDGET_LIMIT_INR=0` default in `src/lib/usage-cost.js`), dual acoustic + lexical self-echo guards, 13-state dialogue engine (`src/lib/dialogue-state.js`), spoken reference normalizer (`src/lib/spoken-reference.js`), static phrase cache (`src/lib/phrase-cache.js`), and LiveKit worker (`src/livekit-worker.js`).
- **Frontend (`src/`):** React 18.3, Vite 6.4, Tailwind CSS, Zustand, `livekit-client@2.18.2` (`http://127.0.0.1:5173`, including isolated developer laboratory `/dev/voice-lab` gated by dev build + backend `CALLING_VOICE_LAB_ENABLED` + `ADMIN` RBAC).
- **Intelligence Microservices:**
  - `ocr-service` (port `8091`): FastAPI + PaddleOCR CPU (`PP-OCRv5` EN + Devanagari) — running and verified locally.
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
| **Phase 3B — Real Voice Runtime, Provider Readiness & WebRTC Voice Lab** | Complete (`1f09c3a778b7ffe4b9a11e68743b5f03a372a496`) | Resolved all 8 LiveKit SDK/CLI blockers on Windows without Docker; provisioned native `livekit-server.exe` `v1.14.1` + `@livekit/agents@1.2.6` + `@livekit/rtc-node@0.13.25` + Silero ONNX VAD; verified bidirectional WebRTC RTP audio + mid-speech barge-in (`347` pkts / `78,211` B in unit E2E; `286` pkts / `65,988` B in `/dev/voice-lab` UI E2E); `395/395` executed Java tests; `41/41` Node 24 tests; `22/22` Edge smoke checks passing. |
| **Phase 3C.1 — Live Provider Integration, Model Modernization & Human Mic Readiness** | Complete (`f8b946f6dddb65ecf6a08d2e6c61405570bc9bb3`) | Implemented `SarvamStreamingSTT` (`saaras:v4` `codemix`, `<50ms` framing, stereo->mono `16kHz` resampling, `v3` compat) & `SarvamStreamingTTS` (`bulbul:v4-flash` `simran_enhi_customer`, `<5ms` barge-in abort, `v3` compat); added `SARVAM_ONLY` profile (LLM disabled, no `OPENAI_API_KEY`); corrected Pay-As-You-Go pricing (`INR 0.49/min`, `INR 2.00/1k`, `INR 3.00/1k`) & `INR 3.135` (`<= INR 5`) 1-attempt/90s/0-retry guard (`LIVE_BUDGET_LIMIT_INR=0`); proved 14-table canonical DB isolation (`VoiceLabCanonicalIsolationIntegrationTest`); updated `/dev/voice-lab` (`Rohan Verma / Kaveri Crafts / ORD-472951`, 16 live diagnostics, `sessionStorage` survival); `396/396` Java, `46/46` Node (`97.31%` line / `86.51%` branch), WebRTC E2E (`433` pkts / `99,059` B), and `22/22` smoke checks passing. |
| **Phase 3C.2-R1 — Browser WebRTC Greeting Sync & Windows Worker Teardown** | Complete (`1c41dcb`) | Added `CLIENT_AUDIO_READY` WebRTC greeting handshake, single-frame `bulbul:v4-flash` streaming prompts, Windows Node 24 `UV_HANDLE_CLOSING` teardown fix, truthful `CONVERSATION_ESTABLISHED` gating, and preserved SQLite budget ledger (`1/1` live attempt used, `INR 0.88 / INR 5.00` spent). Basic bidirectional human voice communication observed; **complete live COD verification conversation recorded as pending for the final integrated acceptance test**. |
| **Phase 3D — Business Action Execution & Post-Call Intelligence Integration** | Complete | Added `V14__calling_business_actions.sql` (`call_business_actions`), `CallingBusinessActionService` (`90.09%` line), `PostCallIntelligenceService`, 10 RBAC-protected `/api/v1/calling/actions/*` endpoints (`98.31%` controller line), TRAI-DND callback scheduling within `maxAttempts`, optimistic-locked (`expectedOrderVersion`) cancellation & PIN-validated address approvals, workspace-wide customer DNC opt-out enforcement across Calling/NBIE/WhatsApp, human escalation ownership & SLA resolution, synchronous `RTO_ENGINE_V2` + NBIE post-call refresh with duplicate-outreach suppression, and `/app/calling` Business Action & Escalation merchant console. Verified with `402/402` executed Java tests (`1` Docker skipped), `51/51` Node 24 tests, Vite production build, and real Google Chrome dashboard E2E + Stage A/B WebRTC checks (`0` console/5xx errors). |

---

## 3. Remaining Blockers & Operational Constraints

1. **Complete Live COD Verification Pending Final Integrated Acceptance Test:** Basic bidirectional human voice communication was experienced in the browser Voice Lab (`1/1` authorized live attempt consumed, `INR 0.877787` committed out of `INR 5.00` cap; `LIVE_BUDGET_MAX_ATTEMPTS=1` and ledger preserved untouched). A complete end-to-end human microphone COD verification pass remains scheduled for the final integrated acceptance test.
2. **Spoken Order-Reference Recall Friction:** Spoken digit/letter/Hindi-number variants normalize safely, but requiring ordinary buyers on an unexpected call to recall a 6+ char alphanumeric order ID remains high-friction; review the proposed buyer-name + PIN/locality design in `docs/AI_CALLING_PHASE_3B_VOICE_RUNTIME_REPORT.md` before commercial rollout.
3. **Production Activation Gates:** Live PSTN/SIP telephony (`CALLING_DISPATCH_MODE=DRY_RUN`, `CALLING_PROVIDER=SANDBOX` preserved), telecom DLT KYC, cloud audio egress storage, and multi-replica shared idempotency storage remain gated behind commercial pilot authorization.
4. **Host Constraints:** Single-host SQLite WAL ledgers (`dispatch-ledger.js` and `live-budget-guard.sqlite`), positive-only LiveKit participant lookup (`livekit-server-sdk@2.15.1`), workstation CPU RAM block on `Qwen3-VL-2B` and `MultilingualModel`, and no local Docker daemon.

---

## 4. Exact Next Tasks (Recommended Next Milestone)

1. **Final Integrated Acceptance Test & Pilot Hardening:**
   - Execute the single authorized end-to-end acceptance run combining live voice verification, durable business action execution, post-call `RTO_ENGINE_V2` + NBIE updates, and merchant operator console verification.
2. **Deployment Packaging, Observability & Backup Runbooks:**
   - Finalize production environment profiles, database backup/restore verification, and operational monitoring thresholds ahead of controlled merchant staging.
