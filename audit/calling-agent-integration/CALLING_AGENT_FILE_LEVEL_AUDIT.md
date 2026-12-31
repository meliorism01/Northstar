# AI Calling Agent — File-Level Audit (`feat/northstar-ai-calling-agent` -> `main`)

**Audit Date:** 2026-12-31  
**Source Branch:** `origin/feat/northstar-ai-calling-agent` (`598cb0b`)  
**Target Branch:** `main` (merged via `--no-ff` commit `cedbc32` + compatibility fix `31e5790`)  
**Total Files Changed:** 256 files (211 added, 45 modified, 0 deleted)

---

## 1. Summary Inventory by Layer

| Layer | Added | Modified | Total | Compatibility & Audit Verdict |
|---|---:|---:|---:|---|
| **Backend Calling Core (`com.ordexa.calling.*`)** | 33 | 16 | 49 | Complete; fail-closed guards, outbox dispatch, business actions, Voice Lab & PSTN Pilot isolated behind `@Profile("!prod")`. |
| **Backend Shared Core (`auth`, `config`, `order`, `intake`, `integration`, `risk`, `intervention`)** | 0 | 20 | 20 | Clean integration; bounded rate-limit eviction in `AuthRateLimitFilter`, transactional calling enrollment, RTO/NBIE outcome wiring. |
| **Flyway Migrations (`V12`–`V16`)** | 5 | 0 | 5 | Strictly additive after `V11`; compatible with Hibernate `ddl-auto: validate` and PostgreSQL 16/17 + H2. |
| **Backend Tests & Resources** | 25 | 3 | 28 | 4 test files patched in `31e5790` for Java 17 `ExecutorService` compatibility (`try-finally` instead of Java 19+ `AutoCloseable`). |
| **Frontend (`src/`, `package.json`, `vite.config.js`)** | 2 | 5 | 7 | `CallingIntelligencePage.jsx`, `callingApi.js`, `VoiceLabPage.jsx` (`/dev/voice-lab` ADMIN-only), `livekit-client` chunked cleanly. |
| **Voice Service (`voice-service/`)** | 69 | 6 | 75 | Full Sarvam v4 + OpenAI hybrid + LiveKit worker + SQLite ledger + 100 offline unit/E2E tests (`run-benchmark-v2.mjs` LF-normalized in `31e5790`). |
| **Deployment, CI, Scripts & Docs** | 77 | 2 | 79 | `.github/workflows/calling-ci.yml`, `docker-compose.yml` hardened to `prod`/`DRY_RUN`, `deploy/telephony/*`, `scripts/*`, 37 docs. |

---

## 2. Key Modified Shared NORTHSTAR Files

| File | Purpose of Change | Regression Risk |
|---|---|---|
| `AuthRateLimitFilter.java` | Added `MAX_TRACKED_KEYS = 10_000` bounded eviction | Low (positive hardening) |
| `SecurityConfig.java` | Added `CallingWebhookRateLimitFilter` + permitted `/api/v1/calling/webhooks/context` (HMAC-verified) | Low |
| `OrderService.java` & `CanonicalOrderIngestionService.java` | Transactional calling enrollment (`CallingEnrollmentService`), lifecycle reconciliation, delete revocation | Low (tested by `CallingUnifiedEnrollmentIntegrationTest`) |
| `WooCommerceOrderAdapter.java` | Maps unpaid WooCommerce COD `pending`/`processing`/`on-hold` to `CREATED` | Low |
| `RtoRiskAssessmentService.java` | Records `orderStatus`, `callStatus`, `callOutcome`, `pendingActionType` in `inputSnapshotJson`; deduplicates unchanged assessments; guarantees microsecond `assessedAt` monotonicity | Low (tested by `Phase4And5RtoNbieIntegrationTest`) |
| `InterventionInputAssembler.java` | Reads `CallBusinessAction` provisional opt-outs (`VOICE_ONLY` vs `ALL_CHANNELS`) and merchant timezone | Low |
| `application-prod.yml` & `docker-compose.yml` | Fail-closed defaults (`DRY_RUN`, `SANDBOX`, `review-only-mode: true`, `voice-lab: false`, `pstn-pilot: false`, `simulator: false`) | Low (positive hardening) |

---

## 3. Compatibility Modifications Made During Integration (`31e5790`)

1. `server/src/test/java/com/ordexa/calling/CallingDispatchRegressionTest.java` — Replaced Java 19+ `try (var pool = Executors.newFixedThreadPool(2))` with `try { ... } finally { pool.shutdownNow(); }`.
2. `server/src/test/java/com/ordexa/calling/CallingDispatchPostgresTest.java` — Same Java 17 `ExecutorService` compatibility fix.
3. `server/src/test/java/com/ordexa/calling/CallingPostgresConcurrencyTest.java` — Same Java 17 `ExecutorService` compatibility fix.
4. `server/src/test/java/com/ordexa/calling/CallingUnifiedEnrollmentPostgresTest.java` — Same Java 17 `ExecutorService` compatibility fix (2 blocks: `pool` and `burstPool`).
5. `voice-service/benchmarks/run-benchmark-v2.mjs` — Normalized `\r\n` to `\n` before computing SHA-256 checksums on frozen Phase 4A JSON artifacts so Windows Git checkouts match Linux CI hashes.
