# NORTHSTAR — AI Voice Calling Infrastructure Report (Current State)

**Snapshot Date:** 28 December 2026 (Asia/Kolkata)  
**Branch:** `feat/calling-r2-recovery` (base `8b580ff` + Phase 4E hardening)  
**Status:** Two live human microphone tests completed against Sarvam Cloud (Attempt #2 completed full bidirectional `OUTCOME_CONFIRMED_APPLIED`, `74.359 s`, `INR 1.536357` pre-GST / `INR 1.812901` incl. 18% GST). Safe for feature-branch push and team integration. **Not** yet approved for unattended production calling.

---

## 1. Executive Summary

NORTHSTAR's AI voice calling subsystem verifies Cash-on-Delivery (COD) e-commerce orders through natural Hindi, English, and Hinglish conversations while keeping **Spring Boot as the sole business authority**. Real-time speech capture and synthesis run via `LiveKit` + `Silero VAD` + `Sarvam saaras:v4` (STT) + `Sarvam bulbul:v4-flash` (TTS) with an optional, currently disabled `OpenAI gpt-6-luna` hybrid interpreter. All production safety defaults fail closed (`SANDBOX`, `DRY_RUN`, `TELEPHONY_DISABLED`, `PSTN_PILOT_MODE=false`, `SARVAM_ONLY`, `autoConfirmOrderOnYes=false`, `review-only-mode=true` in `prod`).

## 2. Purpose of the Calling Agent

Reduce Return-to-Origin (RTO) losses on Indian COD orders by confirming recipient identity, answering grounded product/amount/delivery/payment policy questions, capturing explicit unconditional confirmations or structured reviewable requests (cancellation, address change, callback, wrong recipient, opt-out, escalation), enforcing Do-Not-Call preferences immediately, and feeding verified signals into RTO V2 and NBIE.

## 3. Current Implementation Status

| Capability | Status | Evidence |
| :--- | :--- | :--- |
| Order enrollment & outbox (`V1`–`V16`) | Implemented & verified | Unified across order intake paths (`CallingEnrollmentService`, `call_dispatches`) |
| Outcome authorization & dual-HMAC attestation | Implemented & verified | `CallingOutcomeAuthorization`, `CallingIntentPolicy`, `WebhookSignatureVerifier` |
| Business action workflows & opt-out scope | Implemented & verified | `CallingBusinessActionService`, `V14`, `V15`, `/app/calling` console |
| Default review-only safety (`Phase 4E`) | Implemented & verified | `CallingConfiguration` + `V16` (`DEFAULT FALSE`) + `prod` `review-only-mode=true` |
| Live bidirectional Sarvam WebRTC conversation | **Verified (1 full live call)** | Attempt #2 (`74.359 s`, `OUTCOME_CONFIRMED_APPLIED`, `0` errors) |
| Optional OpenAI `gpt-6-luna` hybrid | Offline implemented | Billing inactive; `0` live paid requests |
| LiveKit Cloud + Vobiz outbound SIP | Preflight authenticated; **PSTN call unverified** | `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED`; `TLS+SRTP` & pulse pending |
| Unattended production calling | **Blocked** | Blind V5 `76.43%` (`5` FC, `5` missed OO), Vobiz eligibility, DLT/TRAI, npm advisories |

## 4. Complete Technology Stack

- **Backend:** Java 21, Spring Boot 3.4.3, Spring Security, Hibernate 6.6 (`ddl-auto=validate`), Flyway (`V1`–`V16`), Micrometer, PostgreSQL 18.7 (local) / 16-alpine (Docker/CI).
- **Voice Gateway & Worker:** Node.js 24, `@livekit/agents@1.2.6`, `@livekit/rtc-node@0.13.25`, `@livekit/agents-plugin-silero@1.2.6` (local ONNX VAD), `livekit-server-sdk@2.15.1`, `ws`, `node:sqlite` (WAL, `synchronous=FULL`), `openai@6.49.0` (disabled by default).
- **Speech Providers:** Sarvam `saaras:v4` (`codemix`, 16 kHz PCM16 WS STT) and Sarvam `bulbul:v4-flash` (`simran_enhi_customer`, 24 kHz `linear16` WS TTS).
- **Media & Telephony:** Local loopback `livekit-server.exe` `v1.14.1` (dev lab); LiveKit Cloud + Vobiz SIP trunk (preflighted, outbound unverified).
- **Frontend:** React 18.3, Vite 6.4, Tailwind CSS, Zustand, `livekit-client@2.18.2`.
- **Adjacent Services (outside voice loop):** `ocr-service` (FastAPI + PaddleOCR CPU), `ai-service` (FastAPI + Qwen3-VL-2B).

## 5. Architecture and Mermaid Diagrams

### 5.1 High-Level Call Sequence

```mermaid
sequenceDiagram
    participant Ord as "Order Intake (Spring Boot)"
    participant Out as "Dispatch Outbox (PostgreSQL)"
    participant Gw as "Voice Gateway (Node :3104)"
    participant LK as "LiveKit SFU / Cloud"
    participant Wk as "LiveKit Worker (Node :8081)"
    participant Stt as "Sarvam saaras:v4 / bulbul:v4-flash"

    Ord->>Out: Enroll COD order (READY)
    Out->>Gw: Signed POST /v1/calls/dispatch
    Gw->>LK: Create Room + AgentDispatch (no PII)
    LK-->>Wk: Assign Job
    Wk->>LK: Join + greet (bulbul:v4-flash)
    Wk->>Stt: Stream voiced PCM (saaras:v4)
    Stt-->>Wk: Final transcript (hi-IN / en-IN)
    Wk->>Ord: Dual-HMAC POST /webhooks/context
    Ord-->>Wk: Verified sanitized orderContext
    Wk->>Ord: Dual-HMAC POST /webhooks/provider (v2)
    Ord-->>Wk: OutcomeDecision (AUTHORIZED / REVIEW / CLARIFY)
    Wk->>LK: Speak truthful closing + delete room
```

### 5.2 Dispatch Outbox State Machine (`call_dispatches`)

```mermaid
stateDiagram-v2
    [*] --> READY: admit()
    READY --> CLAIMED: claim() (30s lease)
    READY --> CANCELLED: operator stop / revoked
    CLAIMED --> IN_FLIGHT: prepare() passes checks
    CLAIMED --> READY: DND deferred
    CLAIMED --> CANCELLED: eligibility revoked
    IN_FLIGHT --> ACCEPTED: HTTP 200/202 verified
    IN_FLIGHT --> REJECTED: definite 422 rejection
    IN_FLIGHT --> UNKNOWN: timeout / 5xx / unverified
    UNKNOWN --> CHECKING: claim() lookup (max 3)
    CHECKING --> ACCEPTED: positive lookup proof
    CHECKING --> UNKNOWN: inconclusive (< 3 checks)
    CHECKING --> REVIEW: exhausted / unavailable
```

### 5.3 Business Outcome Authorization Flow

```mermaid
flowchart TD
    A["POST /api/v1/calling/webhooks/provider"] --> B{"X-Northstar-Signature valid (<=300s skew)?"}
    B -- No --> C["401 Unauthorized + metric increment"]
    B -- Yes --> D{"Strict JSON + Bean Validation + size <=64KB?"}
    D -- No --> E["400 Bad Request"]
    D -- Yes --> F{"Dual-HMAC X-Northstar-Evidence-Signature valid?"}
    F -- No --> G["REJECTED / UNTRUSTED_CAPTURE (no replay poison)"]
    F -- Yes --> H{"Envelope, order version, DNC, attempt active?"}
    H -- No --> I["STALE_OR_CONFLICTING / REJECTED"]
    H -- Yes --> J{"FULL_ORDER_REF verified + unambiguous final turn?"}
    J -- No --> K["REQUIRES_CLARIFICATION / REQUIRES_HUMAN_REVIEW"]
    J -- Yes --> L{"review-only-mode=false AND merchant autoConfirm=true?"}
    L -- Yes --> M["AUTHORIZED / EXPLICIT_CONFIRMATION (apply order)"]
    L -- No --> N["REQUIRES_HUMAN_REVIEW (applied=false)"]
```

### 5.4 Failure Recovery Flow

```mermaid
flowchart LR
    F1["Muted OS Mic (RMS < 0.0003)"] --> R1["MIC_SILENT_CHECK_1 -> SILENCE_CHECK_2 -> NO_ANSWER"]
    F2["STT WS Unrecoverable Error"] --> R2["STT_UNAVAILABLE_CLOSE -> UNCERTAIN (0 paid retries)"]
    F3["VAD Speech + Empty Transcript"] --> R3["UNINTELLIGIBLE_REPEAT (max 2) -> UNCERTAIN"]
    F4["Worker Crash / Ambiguous 503"] --> R4["Lease Expiry -> Positive STATUS lookup (no blind redial)"]
    F5["Emergency Shutdown"] --> R5["emergency_shutdown=1 -> Delete active pilot room"]
```

### 5.5 Deployment Topology

```mermaid
flowchart TB
    Browser["Browser (React/Vite)"] -->|HTTPS / JWT| BE["Spring Boot Backend (:8080)"]
    Browser -->|WSS WebRTC| LK["LiveKit SFU (:7880) / Cloud"]
    BE -->|JDBC Pool| PG["PostgreSQL 16/18 (:5432/:5433)"]
    BE -->|HMAC HTTP| GW["Voice Gateway (:3104, 1 replica)"]
    GW -->|SQLite WAL| SQ["Local Disk Ledger"]
    GW -->|RPC| LK
    LK <--> WK["LiveKit Voice Worker (:8081)"]
    WK -->|WSS| SV["Sarvam Cloud STT/TTS"]
    WK -->|Dual-HMAC HTTP| BE
    LK -.->|SIP TLS/SRTP (unverified)| VZ["Vobiz Outbound Trunk"]
```

### 5.6 Database Relationships (Calling Schema `V5`–`V16`)

```mermaid
erDiagram
    MERCHANTS ||--o| CALLING_CONFIGURATIONS : configures
    MERCHANTS ||--o{ CUSTOMERS : owns
    CUSTOMERS ||--o{ ORDERS : places
    CUSTOMERS ||--o{ CUSTOMER_CALLING_PREFERENCES : controls
    ORDERS ||--o| CALL_SESSIONS : enrolls
    CALL_SESSIONS ||--o{ CALL_ATTEMPTS : attempts
    CALL_ATTEMPTS ||--o| CALL_DISPATCHES : outbox
    CALL_ATTEMPTS ||--o{ CALL_TRANSCRIPTS : logs
    CALL_SESSIONS ||--o{ CALL_EVENTS : audits
    CALL_SESSIONS ||--o{ CALL_BUSINESS_ACTIONS : proposes
    ORDERS ||--o{ CALL_BUSINESS_ACTIONS : targets
```

## 6. Service Responsibilities

- **Spring Boot (`server/`):** Canonical order state, RBAC, tenant isolation, enrollment, outbox scheduling, dual-HMAC verification, recipient verification, business authorization, action execution, RTO V2 & NBIE updates.
- **Voice Gateway (`voice-service/src/server.js`):** Single-host HMAC-authenticated dispatch & lookup proxy, SQLite idempotency ledger, Voice Lab/pilot gating, `/health`, `/ready`, `/metrics`.
- **LiveKit Worker (`voice-service/src/livekit-worker.js`):** Real-time WebRTC audio loop, Silero VAD, Sarvam adapters, echo suppression, barge-in, anti-silence recovery, telemetry, session budget settlement.
- **Frontend (`src/`):** Merchant console (`/app/calling`) and dev-only Voice Lab (`/dev/voice-lab`).

## 7. End-to-End Call Lifecycle

`READY` → `CLAIMED` → `IN_FLIGHT` → `ACCEPTED` → Room Join → `CLIENT_AUDIO_READY` (lab) / `sip.callStatus=active` (SIP) → Greeting (`bulbul:v4-flash`) → Customer speech (`saaras:v4`) → `/webhooks/context` (`FULL_ORDER_REF`) → Grounded Q&A / decision → `/webhooks/provider` (dual-HMAC v2) → Truthful closing → Room deletion → Ledger settlement → RTO V2 / NBIE sync.

## 8. COD Enrollment and Eligibility

All order creation & mutation paths route through `server/src/main/java/com/ordexa/calling/service/CallingEnrollmentService.java`. Eligible orders: `COD` + `CREATED` + `PENDING` + `UNFULFILLED`. Enrollment commits atomically inside the caller's transaction with `call_dispatches` (`READY`), independent of risk band (subject to consent/opt-out/DND).

## 9. Voice Processing Pipeline

Browser/SIP mic → WebRTC Opus → LiveKit SFU → Worker PCM16 mono conversion (`convertFrameToMonoPcm16`, 48/16 kHz → 16 kHz) → `AudioByteStream` (50 ms chunks) → Echo gate (during TTS + 120 ms tail; permits sustained barge-in) → Energy gate (`0.0005` RMS floor) → Silero ONNX VAD (8 kHz) → Sarvam STT WS → Deterministic engine + independent routing policy → Sarvam TTS WS (`linear16` 24 kHz) → WebRTC audio playout.

## 10. Speech Recognition

Model: `saaras:v4` (`mode: codemix`, `16000 Hz`, `pcm_s16le`, `vad_signals=true`, `flush_signal=true`). Adapter: `voice-service/src/lib/sarvam-adapters.js`. Only forwards explicit ASR confidence (never `language_probability`). Phase 4D.4-R1 distinguishes omitted confidence from genuine `0.0` confidence against `@livekit/agents@1.2.6` (`audio_recognition.js:608`).

## 11. Speech Synthesis

Model: `bulbul:v4-flash`, speaker `simran_enhi_customer`, `24000 Hz`, `linear16`. Normalized via `voice-service/src/lib/tts-normalizer.js` (Indian currency, acronyms, dates). Aborts immediately on barge-in without waiting for `flush`.

## 12. Conversation Orchestration

State machine (`voice-service/src/lib/dialogue-state.js`) + `voice-service/profiles/northstar-cod-verify/agent.js`: 13 dialogue states, bounded identity retries (2), clarifications (2), Q&A detours (3), total turns (16), progressive silence checks (`10s` `MIC_SILENT_CHECK_1` / `SILENCE_CHECK_1` → `20s` `SILENCE_CHECK_2` → `30s` `NO_ANSWER`), empty-transcript recovery (`6s`, max 2), immediate `STT_UNAVAILABLE_CLOSE` on unrecoverable STT WS errors.

## 13. Intent Recognition and Interpretation

Deterministic compositional recognizer (`voice-service/src/lib/intent-recognizer.js`) paired with independent safety/ambiguity policy (`voice-service/src/lib/hybrid-routing-policy.js`) and Java parity verifier (`server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java`).

## 14. Optional LLM Integration

`SARVAM_ONLY` is default. Optional `SARVAM_OPENAI_HYBRID` (`voice-service/src/lib/openai-interpreter.js`, `structured-interpreter.js`, default `gpt-6-luna`) uses `/v1/responses` SSE with PII redaction, strict JSON schema, barge-in cancellation, stale-epoch fencing, circuit breaker, zero automatic retries, and `llm_usage_events` SQLite cap. Never receives pre-verification order details or mutation authority. OpenAI billing is inactive (`0` live calls).

## 15. Recipient Verification

Requires **full buyer name + exact undisclosed order reference** (`FULL_ORDER_REF`, >= 6 chars, spoken normalization via `spoken-reference.js` / `SpokenReferenceNormalizer.java`). Any agent disclosure of the order reference invalidates verification. Context returns only sanitized `{ merchantName, itemSummary, totalItemUnits, totalAmount, currency, paymentMethod }`.

## 16. Business Authorization

`CallingOutcomeAuthorization.java` enforces schema v2, dual-HMAC capture attestation, live snapshot match (`live_order_version`), exact envelope binding, DNC check, `CallingIntentPolicy`, merchant `autoConfirmOrderOnYes` (default **`false`** per `V16`), and global `ordexa.calling.review-only-mode` (default **`true`** in `prod`).

## 17. Database Schema and Relationships

Flyway migrations `V1`–`V16` in `server/src/main/resources/db/migration/`. Core calling tables: `calling_configurations` (`V5`, `V15`, `V16`), `customer_calling_preferences` (`V5`, `V15`), `call_sessions` (`V5`), `call_attempts` (`V5`, `V12`, `V13`), `call_dispatches` (`V13`), `call_transcripts` (`V5`), `call_events` (`V5`), `call_business_actions` (`V14`, `V15`).

## 18. Dispatch Architecture and Recovery

`DispatchOutbox` claims rows using `SELECT ... FOR UPDATE SKIP LOCKED` with 30 s lease tokens and `clock_timestamp()`. Pre-send revocation cancels before network calls. Ambiguous outcomes enter `UNKNOWN` → bounded `CHECKING` (`2s/4s/8s`, max 3 positive lookups) → `REVIEW` (`UNRESOLVED`). Zero blind redials.

## 19. Webhook Contracts

See `docs/AI_CALLING_OUTCOME_CONTRACT.md`. Endpoints: `POST /api/v1/calling/webhooks/context` (max `16,384` chars) and `POST /api/v1/calling/webhooks/provider` (max `65,536` chars), both dual-HMAC attested (`X-Northstar-Signature`, `X-Northstar-Evidence-Signature`, `X-Northstar-Timestamp`, `±300 s` skew).

## 20. API Inventory for Calling Endpoints

- **Merchant APIs (`/api/v1/calling`):** `GET /overview`, `GET /sessions`, `GET /sessions/{id}`, `POST /sessions/{id}/{retry,stop,escalate,simulate-outcome}`, `POST /sync-eligible-orders`, `GET /orders/{orderId}/rto-assessment`, `GET|PUT /configuration`, `GET /actions/summary`, `GET /actions`, `GET /actions/{id}`, `POST /actions/{id}/{schedule-callback,approve-cancellation,approve-address,approve-opt-out,assign,resolve-escalation,reject}`, `POST /customers/{customerId}/restore-contact-eligibility`.
- **Webhooks:** `POST /api/v1/calling/webhooks/{provider,context}`.
- **Dev-Only (`@Profile("!prod")`, property-gated):** `/api/v1/dev/voice-lab/**`, `/api/v1/dev/pstn-pilot/**`.
- **Gateway (`:3104`):** `GET /health`, `GET /ready`, `GET /metrics`, `GET /v1/profiles`, `POST /v1/calls/{dispatch,status}`, plus gated `/v1/dev/voice-lab/*` and `/v1/dev/pstn-pilot/*`.

## 21. Customer Consent and Opt-Out Handling

Independent opt-out detection runs before and after verification in both `SARVAM_ONLY` and hybrid modes. Immediate provisional suppression (`provisional_opt_out_active=true`) blocks further calling/outreach across `VOICE_ONLY` or `ALL_CHANNELS` (`V15`). Restoration requires `ADMIN` role + mandatory audit reason.

## 22. Business Action Workflows

`CallingBusinessActionService.java` handles durable `PENDING_REVIEW` / `SCHEDULED` / `APPROVED` / `REJECTED` / `RESOLVED` proposals with optimistic locking (`expectedOrderVersion`), PIN validation for address updates, merchant timezone quiet-hours scheduling, `12h` overdue callback expiry, and SLA tracking.

## 23. RTO and NBIE Integration

`PostCallIntelligenceService.java` refreshes 4-pillar `RTO_ENGINE_V2` scoring and NBIE recommendations synchronously on outcome authorization and business-action resolution. Operational escalations remain risk-neutral (`0` RTO penalty points) versus evidence-backed refusals.

## 24. Security Architecture

See `docs/AI_CALLING_SECURITY_AUDIT.md`: stateless JWT + RBAC, tenant isolation, dual-HMAC + replay protection, strict Jackson parsing, payload caps, rate limiting (`CallingWebhookRateLimitFilter` + gateway limiter), `@Profile("!prod")` + `CallingProdSecurityGuard`, zero secrets in frontend bundle, log/diagnostic PII redaction.

## 25. Environment Variable Reference

Use placeholders only; never commit populated `.env` files.

| Variable | Default / Safe Value | Required in Prod | Description |
| :--- | :--- | :--- | :--- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USERNAME`, `DB_PASSWORD` | `127.0.0.1`, `5433`, `ordexa_db` | Yes | PostgreSQL connection |
| `JWT_SECRET`, `INTEGRATION_ENCRYPTION_SECRET` | *(empty in prod)* | Yes | Auth & AES-256 secrets |
| `CALLING_WEBHOOK_SECRET`, `CALLING_EVIDENCE_SECRET` | *(no dev fallback in prod)* | Yes (distinct, >=32) | Dual-HMAC signing keys |
| `CALLING_PROVIDER`, `CALLING_DISPATCH_MODE` | `SANDBOX`, `DRY_RUN` | Yes | Keep locked until pilot approved |
| `CALLING_REVIEW_ONLY_MODE` | `true` (`prod`) / `false` (dev test) | Yes (`true`) | Global override blocking auto-confirm |
| `CALLING_TELEPHONY_ENABLED`, `CALLING_PSTN_PILOT_MODE` | `false`, `false` | Locked `false` | Hard kill-switches |
| `CALLING_PILOT_BUDGET_LIMIT_INR` | `0` | Locked `0` | Pilot budget cap |
| `VOICE_PROVIDER_PROFILE` | `SARVAM_ONLY` | Yes | `SARVAM_ONLY` or `SARVAM_OPENAI_HYBRID` |
| `VOICE_SERVICE_REPLICAS` | `1` | Yes (`1`) | Rejects `>1` on single-host SQLite |
| `VOICE_RATE_LIMIT_PER_MIN` | `1200` | Optional | Gateway per-IP limit |
| `SARVAM_API_KEY`, `OPENAI_API_KEY` | *(blank offline)* | Only live | Provider API keys (server/worker only) |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | *(local/blank)* | Live only | LiveKit transport credentials |
| `CALLING_SILENCE_CHECK_MS`, `CALLING_EMPTY_TRANSCRIPT_TIMEOUT_MS` | `10000` (lab), `6000` | Optional | Anti-silence recovery timers |

## 26. Local Installation Instructions

See `docs/AI_CALLING_TEAM_INTEGRATION.md` Section 2 (`npm ci`, `npm --prefix voice-service ci`, Java 21, Node.js 24, PostgreSQL 16+/18.7, `.env` placeholders).

## 27. Exact Startup and Shutdown Commands

- **Offline dev:** PostgreSQL (`:5433`) → `cd server && ./mvnw spring-boot:run -Dspring-boot.run.profiles=dev` → `cd voice-service && node src/server.js` → `npm run dev`.
- **Phase 4D.4 Voice Lab stack (Windows PowerShell):** `scripts/phase4d4-stack.ps1 -StayRunning` (requires local credentials & `livekit-server.exe`).
- **Shutdown:** `Ctrl+C` (triggers Spring graceful shutdown & gateway `SIGINT`/`SIGTERM` drain), or `pg_ctl stop -m fast -s -w` for local PostgreSQL.

## 28. Browser Voice Lab Testing

Route: `/dev/voice-lab` (`ADMIN` only, disabled in `prod`). Pre-selects `LIVE_PROVIDER_WEBRTC`, `SARVAM_ONLY`, Hindi/Hinglish. Includes free **Test Speaker**, **Test Microphone** (now fails on `peakRms < 0.0005` muted/silent mics), **Test LiveKit Audio**, 5 human acceptance scenarios, always-visible 7-field **Live Inbound Audio Diagnostics**, and blank 1–10 human rating controls.

## 29. Vobiz and LiveKit Integration

Read-only preflight (`scripts/telephony-ops.ps1 -Action preflight`) verified LiveKit Cloud authentication, existing outbound trunk discovery (`*.vobiz.ai`), caller-ID association, TLS/SRTP configuration, and `destination_country="in"`. **Still unverified:** `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE`, live `TLS+SRTP` handshake (`488` risk), LiveKit `us`-region fallback, exact `/min` tariff, and billing pulse (`1s` vs `60s`).

## 30. Actual Human Conversation Evidence (Campaign `phase4d4-human-acceptance-v1`)

- **Attempt #1 (`e63180d8-3416-48c4-b369-e7134ee9a894`):** `55.707 s`, `CALLER_DISCONNECTED` — Windows default capture mic (`Microphone Array (Senary Audio)`) was `muted=True` (`peakRms: 0.00006`, `framesForwarded: 0`, `sttInr: 0`, `128` TTS chars, `INR 0.302080` incl. GST).
- **Attempt #2 (`04f96a0d-8158-40f9-bc0f-3a37a1e0bccf`):** **`74.359 s`, `OUTCOME_CONFIRMED_APPLIED`, `CLEANED_UP`, `lastProviderError: null`** — `1,492` recv / `472` fwd / `1,020` echo-suppressed / `0` silent (`peakRms: 0.42273`), `18.656 s` billable STT, `692` TTS chars (`47.818 s`), `0` cached chars, **`INR 1.536357` pre-GST / `INR 1.812901` incl. 18% GST**. Final persisted utterance: `"मेरा order confirm कर दो।"` (`hi-IN`, `explicitConfidenceEvents: 0` — confirming real Sarvam omitted confidence and our Phase 4D.4-R1 fix prevented `@livekit/agents` default-`0` veto).
- **Remaining campaign balance:** `3/5` attempts, **`INR 17.885019 / INR 20.00`** (`INR 2.114981` committed).

## 31. Benchmark Results and Limitations

| Suite | Scenarios | Exact Acc | Safe Outcome | False Confirms | Opt-Out Recall |
| :--- | ---: | ---: | ---: | ---: | ---: |
| V1 (inspected regression) | 560 | `96.79%` | — | `0` | — |
| V2 (inspected regression) | 1,080 | `97.04%` (`98.00%` HO) | — | `0` | `100%` |
| V3 `--blind` (inspected) | 2,130 | `96.15%` (`91.97%` HO) | — | `0` | `100%` |
| Blind V4 (repeated regression) | 560 | `80.89%` | `95.18%` | `1` | `42/44 (95.45%)` |
| **Isolated Blind V5 (`SARVAM_ONLY`)** | **560** | **`76.43%`** (`69.14%` Hinglish) | **`93.39%`** | **`5`** | **`43/48 (89.58%)`** |

Pure deterministic `SARVAM_ONLY` is **not** accurate enough for unattended customer confirmation.

## 32. Cost Calculations and Assumptions

- **Verified published:** Sarvam `saaras:v4` `INR 0.49/min` (per-second), `bulbul:v4-flash` `INR 2.00/1,000 chars`, `18%` GST.
- **Assumed / unverified:** Vobiz PSTN `INR 0.65/min` (`1s` vs `60s` pulse unverified); LiveKit Cloud `~$0.004/min` (`INR 0.342/min` @ ₹85.50).
- **Measured Attempt #2 (`74.36 s`, cold cache):** Sarvam `INR 1.536` pre-GST (`INR 1.813` incl. GST) — TTS is `90.1%` of Sarvam spend. Projected with self-hosted LK + Vobiz (`1s` pulse): `INR 2.342` pre-GST (`INR 2.763` incl. GST). With LK Cloud + Vobiz (`60s` pulse worst-case): `INR 3.260` pre-GST (`INR 3.847` incl. GST).
- **Scale at Attempt #2 profile (incl. 18% GST):** `1k` calls = `INR 1,813` (Sarvam-only) / `INR 3,264` (LK Cloud + Vobiz `1s`) / `INR 3,847` (`60s`); `10k` = `10×`; `100k` = `100×`.

## 33. Performance and Latency

- **Measured Live Attempt #2 (local LiveKit + real Sarvam Cloud):** STT final `avg 4.24 ms` (`max 9.34 ms`, `n=5`); TTS TTFB `avg 266.06 ms` (`p50 251.30 ms`, `max 332.06 ms`, `n=6`); Turn 1 audible `1,309.97 ms` (incl. `624.86 ms` backend `/context`); subsequent turns **`avg 362.00 ms` (`p50 407.28 ms`, `max 414.37 ms`, `n=3`)**; backend `/provider` ACK `242.06 ms`.
- **Measured Local WebRTC fake providers:** `342` packets, `0` lost, `3.057 ms` interruption stop.

## 34. Scalability and Capacity Limitations

- Spring Boot `call_dispatches` (`SKIP LOCKED`) scales horizontally across replicas safely.
- **Single-host bottleneck:** `voice-service` uses local SQLite WAL (`dispatch-ledger.js`, `live-budget-guard.sqlite`, `pstn-pilot-guard.sqlite`). Phase 4E refuses `VOICE_SERVICE_REPLICAS > 1` unless replaced by a shared durable transactional store (e.g., PostgreSQL advisory/row-locked dispatch & budget tables).

## 35. Error Handling and Recovery

Bounded timeouts on every HTTP/RPC/WS hop; zero automatic paid retries; `MIC_SILENT_CHECK_1` / `UNINTELLIGIBLE_REPEAT` / `STT_UNAVAILABLE_CLOSE` eliminate indefinite silence; ambiguous origination locks `0` redials; emergency shutdown persists in SQLite and deletes active pilot rooms.

## 36. Deployment Architecture

See `docs/AI_CALLING_DEPLOYMENT_RUNBOOK.md` and `docker-compose.yml` (non-root containers, `.dockerignore`, health/readiness probes, resource limits, pinned lockfiles, offline GitHub Actions CI `.github/workflows/calling-ci.yml`).

## 37. Monitoring and Incident Response

- Structured sanitized logs (zero phone numbers, transcripts, or secrets).
- Bounded-cardinality counters: Spring Boot Micrometer (`calling.dispatch.transitions`, `calling.webhooks.signature_invalid`, `calling.webhooks.outcomes`, `calling.outcomes.opt_out`) and Gateway Prometheus `GET /metrics`.
- **Proposed alerts (not yet wired to live Alertmanager):** `signature_invalid > 5/min`, `gateway /ready != 200`, `dispatch REVIEW count > 0`, `opt_out spike > 10%/hr`, `STT error rate > 5%`.
- **Incident stop:** set `CALLING_SCHEDULER_ENABLED=false` (backend) and trigger `emergency-shutdown` (pilot gateway).

## 38. Known Defects

See `docs/AI_CALLING_PRODUCTION_HARDENING_REPORT.md` Section 2 (`F-01`–`F-14`). **Resolved in Phase 4F:** `AuthRateLimitFilter` bounded-key eviction (`F-10`), `livekit-worker.js` graceful `SIGINT`/`SIGTERM` drain & bounded `shutdownProcessTimeout` (`F-11`; idle pre-warmed child PID `13832` orphan warning root-caused to Windows timer throttling / `@livekit/agents` `ORPHANED_TIMEOUT`), and `sarvam-adapters.js` late `FINAL_TRANSCRIPT` / final-only timestamp ordering (`F-13`). **Remaining open:** cold live TTS cache (`F-12`), single-host SQLite scaling limit (`F-14`), and `13` high-severity SemVer-major npm advisories audited individually in `docs/AI_CALLING_SECURITY_AUDIT.md` (`F-09`).

## 39. Remaining Production Requirements

1. Confirm Vobiz outbound trial eligibility, `TLS+SRTP` handshake, tariff, and billing pulse.
2. Complete TRAI/DLT Principal Entity & CLI registration.
3. Improve Hinglish accuracy beyond Blind V5 `76.43%` (e.g., evaluate authorized `SARVAM_OPENAI_HYBRID` `gpt-6-luna` on Blind V4/V5).
4. Execute SemVer-major upgrade PRs for `react-router-dom@7.x`, `zod@4.x`, and `@livekit/agents@1.12.x` (see `AI_CALLING_SECURITY_AUDIT.md` Section 5).
5. Verify Docker builds in a Docker-enabled CI runner and deploy live monitoring/alerting + secrets vault.
6. Replace single-host SQLite ledgers with shared PostgreSQL before multi-replica gateway scaling.

## 40. Future Development Roadmap

- **Phase 4D.4 (remaining 3 live mic tests):** Scenarios 3–5 (barge-in/address change, negation/cancellation, frustrated opt-out; `3/5` attempts and `INR 17.885019` remain untouched in `phase4d4-human-acceptance.sqlite`).
- **Completed in Phase 4F:** All `13` high npm advisories investigated individually, `AuthRateLimitFilter` bounded eviction (`10,000` keys), `livekit-worker.js` graceful drain + bounded `shutdownProcessTimeout`, `sarvam-adapters.js` monotonic speech timestamps, clean single-run verification (`109/109` Node, `421/421` executed Java / `V1–V16`, `7/7` backend-attached Playwright E2E), remote audit against `Kanav-prog/Northstar`, and local integration branch `feat/northstar-ai-calling-agent`.
- **Phase 5:** Offline static TTS cache pre-warming (`-17% to -31%` Sarvam spend), authorized `gpt-6-luna` hybrid evaluation on Blind V4/V5, controlled single-call Vobiz mobile pilot (`INR 8.00` cap), SemVer-major dependency upgrade PRs, shared PostgreSQL ledger for horizontal gateway scaling, live Prometheus/Grafana alerts.

## 41. Team Onboarding

Start with `docs/AI_CALLING_TEAM_INTEGRATION.md`, then run `npm ci && npm --prefix voice-service ci`, bring up offline `SANDBOX` stack, and execute CI-equivalent suites.

## 42. Release Readiness Checklist

- [x] `V1`–`V16` migrations validated (additive `V12`–`V16`, `V1`–`V11` unchanged vs `origin/main`) & review-only default enforced
- [x] Dual-HMAC attestation, `@Profile("!prod")`, `CallingProdSecurityGuard`, bounded rate limits (`CallingWebhookRateLimitFilter` + `AuthRateLimitFilter`), strict JSON limits
- [x] Worker graceful `SIGINT`/`SIGTERM` drain & monotonic speech telemetry timestamps (`phase4f-hardening.test.js`)
- [x] Hardened Dockerfiles, `.dockerignore`, `docker-compose.yml`, offline `.github/workflows/calling-ci.yml`
- [x] Complete clean verification: `109/109` Node (`96.05%` line / `88.07%` branch), `421/421` executed Java (`422` total, `1` Docker skip), Vite build, `7/7` backend-attached Playwright E2E, `0` leaked real keys/credentials across outgoing history
- [ ] Vobiz eligibility, TLS/SRTP, tariff & pulse verified
- [ ] Remaining 3 live human mic scenarios + authorized hybrid LLM benchmark
- [ ] SemVer-major `npm audit` upgrade PRs & Docker build verification
- [ ] Live monitoring/alerting, secret vault & TRAI/DLT compliance
