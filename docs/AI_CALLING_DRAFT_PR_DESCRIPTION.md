# Draft Pull Request — NORTHSTAR AI Voice Calling Agent (`feat/northstar-ai-calling-agent` → `main`)

**Repository:** `https://github.com/Kanav-prog/Northstar.git`  
**Base Branch:** `main` (`5a48e833b04094fb0670a67d16a531a16f2e8df9`)  
**Head Branch:** `feat/northstar-ai-calling-agent`  
**Default Operating Mode:** `CALLING_PROVIDER=SANDBOX` · `CALLING_DISPATCH_MODE=DRY_RUN` · `CALLING_TELEPHONY_ENABLED=false` · `CALLING_PSTN_PILOT_MODE=false` · `CALLING_PILOT_BUDGET_LIMIT_INR=0` · `VOICE_PROVIDER_PROFILE=SARVAM_ONLY` · `CALLING_REVIEW_ONLY_MODE=true` (in `prod`)

---

## Summary

Delivers the complete, production-hardened **NORTHSTAR AI Voice Calling Agent** subsystem across Java 21 Spring Boot, PostgreSQL 18.7 (Flyway `V12`–`V16`), Node.js 24 LiveKit Voice Gateway & Worker, Sarvam `saaras:v4` / `bulbul:v4-flash` adapters, optional OpenAI `gpt-6-luna` hybrid scaffold (disabled by default), React merchant console (`/app/calling`), isolated developer Voice Lab (`/dev/voice-lab`), Vobiz/LiveKit Cloud read-only preflight, offline CI (`.github/workflows/calling-ci.yml`), hardened Dockerfiles/Compose, security audit, and operational runbooks.

This PR is **strictly additive** with respect to `main` (`0` incoming commits, `V1`–`V11` unchanged, `0` conflicts, `0` live telephony/billing enabled by default).

---

## Key Changes

1. **Authoritative Backend (`server/`):**
   - Unified transactional COD calling enrollment across order intake paths (`CallingEnrollmentService`).
   - 9-state durable `call_dispatches` outbox (`V13`), dual-HMAC attestation (`CALLING_WEBHOOK_SECRET` + distinct `CALLING_EVIDENCE_SECRET`), replay/idempotency protection, and `FULL_ORDER_REF` recipient verification (`CallingOutcomeAuthorization`, `CallingIntentPolicy`).
   - Durable business action execution (`V14`), immediate provisional opt-out suppression with `VOICE_ONLY` / `ALL_CHANNELS` scope and timezone-aware callbacks (`V15`), `ADMIN`-gated restoration, and post-call RTO/NBIE integration.
   - **Safety-by-default (`V16`):** `auto_confirm_order_on_yes` defaults to `FALSE`; `ordexa.calling.review-only-mode=true` in `prod`; `@Profile("!prod")` on `VoiceLabController` & `PstnPilotController`; fail-closed `CallingProdSecurityGuard`.
   - Bounded-memory (`10,000`-key eviction) rate limiters on both `CallingWebhookRateLimitFilter` (`600/min/IP`) and `AuthRateLimitFilter` (`60/min/IP`), plus bounded-cardinality Micrometer counters.
2. **Real-Time Voice Gateway & Worker (`voice-service/`):**
   - Single-host SQLite WAL idempotent dispatch ledger (`dispatch-ledger.js`), isolated campaign/pilot budget guards, `SARVAM_ONLY` default runtime, optional `SARVAM_OPENAI_HYBRID` adapter (inactive), centralized `hybrid-routing-policy.js`, and read-only LiveKit Cloud + Vobiz preflight (`cloud-preflight.js`).
   - Hardened `server.js` (`413` with non-destructive drain + `Connection: close`, `400 MALFORMED_JSON`, security headers, bounded rate limit, `GET /ready`, bounded Prometheus `GET /metrics`, HTTP timeouts, `SIGINT`/`SIGTERM` drain, `NODE_ENV=production` fail-closed guards, `VOICE_SERVICE_REPLICAS > 1` SQLite guard).
   - Graceful `SIGINT`/`SIGTERM` delegation + bounded `shutdownProcessTimeout` (`10 s`) in `livekit-worker.js`, and monotonic speech telemetry timestamp ordering in `sarvam-adapters.js`.
   - Verified end-to-end live human bidirectional Voice Lab conversation (Phase 4D.4 Attempt #2: `74.359 s`, `INR 1.536357` pre-GST / `INR 1.812901` GST-incl., `lastProviderError: null`).
3. **Frontend & Operations:**
   - `/app/calling` Business Action & Escalation merchant console and isolated `/dev/voice-lab` 5-scenario human testing UI with 7-field live inbound audio diagnostics.
   - Hardened `voice-service/Dockerfile` (non-root `USER node`, `npm ci --omit=dev`, `HEALTHCHECK /ready`), `.dockerignore` files, `docker-compose.yml` (required env secrets, zero hardcoded fallbacks), and offline `.github/workflows/calling-ci.yml`.
4. **Documentation:**
   - `docs/CALLING_INFRASTRUCTURE_CURRENT_REPORT.md` (42 sections + 6 Mermaid diagrams)
   - `docs/AI_CALLING_PRODUCTION_HARDENING_REPORT.md` (P0–P3 findings matrix)
   - `docs/AI_CALLING_SECURITY_AUDIT.md` (auth/RBAC, HMAC, secrets, all 13 high npm advisories)
   - `docs/AI_CALLING_DEPLOYMENT_RUNBOOK.md` & `docs/AI_CALLING_TEAM_INTEGRATION.md`
   - `docs/ENGINEERING_HANDOVER.md`

---

## Database Migrations (`V12`–`V16`, Strictly Additive)

- `V12__calling_dispatch_evidence.sql`
- `V13__calling_dispatch_outbox.sql`
- `V14__calling_business_actions.sql`
- `V15__calling_opt_out_scope_and_timezone.sql`
- `V16__calling_review_only_default.sql` (`ALTER TABLE calling_configurations ALTER COLUMN auto_confirm_order_on_yes SET DEFAULT FALSE;`)

`V1`–`V11` are **byte-for-byte unchanged** relative to `main`.

---

## Verification Results (Clean Single Runs — Phase 4F)

- **Node.js 24 (`voice-service`):** `109/109` passed (`0` fail, `0` skipped, `96.05%` line / `88.07%` branch / `96.25%` func; `--test-force-exit` used for Windows `@livekit/rtc-node` native handle; open-handle check showed only `stdout`/`stderr` left). Includes real local WebRTC with fake providers & `phase4f-hardening.test.js` (`3/3`).
- **Java 21 Maven + Native PostgreSQL 18.7:** `421/421` executed passed (`422` total, `0` fail, `0` err, `1` Docker-dependent skip in `PostgresTestcontainersIntegrationTest`; `338/338` Calling, `28/28` native PG 18.7, `7/7` `AuthSecurityAndTenantUnitTest`, `5/5` `CallingPhase4EHardeningTest`, Flyway `V1`–`V16` all `success=t`, `BUILD SUCCESS`).
- **Frontend Vite production build:** Passed (`43.87 s`, `2,403` modules); `dist/` secret scan clean.
- **Backend-attached Playwright E2E (`scripts/verify-e2e-stack.mjs`):** `7/7` passed (`0` `pageErrors`, `0` `5xx`, `0` `4xx`; `/app/dashboard` `2,068` chars, `/app/calling` `1,594` chars, `/dev/voice-lab` `4,576` chars).
- **Outgoing Git history secret scan:** `0` real keys, `0` `.env`/`.sqlite*`/`.pgdata*`/private-key files (`sk-proj-` only in synthetic test fixtures and audit docs).
- **Multi-turn sim & DB backup/restore (Phase 4E):** `268/268` conversations passed; disposable PG 18.7 `pg_dump`/`pg_restore` `MATCH=True`.

---

## Known Limitations & External Blockers (Not Ready for Unattended Production)

- **Deterministic NLU ceiling (`SARVAM_ONLY`):** Blind V5 exact accuracy `76.43%` (`Hinglish 69.14%`, `5` false confirmations, `5` missed opt-outs). Mitigated by `review-only` default (`V16` + `ordexa.calling.review-only-mode=true`).
- **Supervised mobile pilot external blockers:** `VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=UNVERIFIED`, `TLS+SRTP` handshake, billing pulse (`1 s` vs `60 s`), and explicit `INR 8.00` single-call spend authorization.
- **Dependency advisories (`0` critical, `13` high):** All require SemVer-major upgrades (`react-router-dom@7.x`, `zod@4.x`, `tar@8.x`, `@opentelemetry/* 2.x`, `@livekit/agents@1.12.x`) — tracked in `docs/AI_CALLING_SECURITY_AUDIT.md` Section 5 for dedicated follow-up PRs.
- **Host/infra items:** Docker build not yet executed locally (no Docker daemon on dev workstation); single-host SQLite ledgers limit `voice-service` to `1` replica until migrated to shared PostgreSQL; live Prometheus/Grafana scraping, managed secrets vault, and TRAI/DLT registration remain required before unattended merchant rollout.

---

## Reviewer Checklist

- [ ] Confirm `main` remains protected (no auto-merge; require CI green on GitHub Actions `calling-ci.yml`).
- [ ] Verify Flyway `V12`–`V16` against staging PostgreSQL snapshot.
- [ ] Confirm `CALLING_PROVIDER=SANDBOX`, `CALLING_DISPATCH_MODE=DRY_RUN`, `CALLING_TELEPHONY_ENABLED=false`, and `CALLING_REVIEW_ONLY_MODE=true` in deployment manifests.
- [ ] Confirm zero secrets or personal data in PR diff.
- [ ] Schedule follow-up PRs for SemVer-major dependency upgrades and Docker CI verification.
