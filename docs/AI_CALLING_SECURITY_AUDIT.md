# NORTHSTAR — AI Calling Security Audit (Phase 4E)

**Date:** 28 December 2026  
**Scope:** Calling subsystem (`server/src/main/java/com/ordexa/calling/**`, `voice-service/**`, `src/pages/dev/VoiceLabPage.jsx`, `docker-compose.yml`, Dockerfiles, `.gitignore`, Git history `main..HEAD`)  
**Policy:** Zero plaintext secrets or personal identifiers appear in this document.

---

## 1. Authentication, Authorization & Tenant Isolation

- **Dashboard / API endpoints (`/api/v1/calling/**`):** Stateless workspace-scoped JWT (`JwtAuthenticationFilter`) + `@PreAuthorize("@tenantAuth.hasMinimumRole(...)")`:
  - Read endpoints (`overview`, `sessions`, `configuration`, `actions`, `rto-assessment`): `VIEWER`+.
  - Mutating operational endpoints (`retry`, `stop`, `escalate`, `simulate-outcome`, `sync-eligible-orders`, `schedule-callback`, `approve-*`, `assign`, `resolve-escalation`, `reject`): `OPERATOR`+.
  - `PUT /configuration` and `POST /customers/{id}/restore-contact-eligibility`: `ADMIN`+.
- **Cross-tenant resource access prevention:** All lookups enforce `merchantId` scoping against `TenantContextHolder`. Webhook envelopes (`CallingOutcomeAuthorization.matchesEnvelope`) verify exact agreement of `merchantId`, `orderId`, `callSessionId`, `callAttemptId`, `customerId`, `provider`, `providerAccount`, `providerCallId`, and `roomName` before evaluating any decision.
- **Dev-only endpoints (`/api/v1/dev/voice-lab/**`, `/api/v1/dev/pstn-pilot/**`):**
  - Require `ADMIN` role **and** explicit `@ConditionalOnProperty(..., havingValue = "true")` **and** (Phase 4E) **`@Profile("!prod")`**!
  - `CallingProdSecurityGuard` (`@Profile("prod")`) fails application boot if `voiceLabEnabled`, `pstnPilotEnabled`, or `simulatorEnabled` is `true`.

---

## 2. Webhook Security, Replay Protection & Payload Limits

| Control | Backend (`CallingWebhookController` / `WebhookSignatureVerifier`) | Gateway (`voice-service/src/server.js` / `signature.js`) |
| :--- | :--- | :--- |
| Algorithm | HMAC-SHA256 over `<epochSeconds>.<rawBody>` (`sha256=<hex>`) | HMAC-SHA256 over `<epochSeconds>.<rawBody>` (`sha256=<hex>`) |
| Constant-time compare | `MessageDigest.isEqual` | `crypto.timingSafeEqual` |
| Timestamp skew | `±300 s` (`MAX_SKEW_SECONDS = 300`) | `±300 s` (`MAX_SKEW_SECONDS = 300`) |
| Dual-HMAC capture attestation | Separate `CALLING_EVIDENCE_SECRET` (`>= 32 chars`, non-`northstar-dev-*`, distinct from `CALLING_WEBHOOK_SECRET`) | Attached strictly by `livekit-worker.js` to symbol-sealed `createDialogue` payloads; never exposed to gateway, browser, or LLM |
| Replay protection | `webhook_event_id` unique constraint + `attested:`/`unattested:` keyed payload fingerprint (`DUPLICATE` vs `EVENT_CONFLICT`) | Durable SQLite WAL `dispatch-ledger.js` idempotency (`dispatch:<attemptId>`) |
| Strict JSON & size limits | `STRICT_DUPLICATE_DETECTION`, `FAIL_ON_TRAILING_TOKENS`, `FAIL_ON_UNKNOWN_PROPERTIES`, `FAIL_ON_NUMBERS_FOR_ENUMS`, no string/int coercions; max `65,536` chars (`/provider`), `16,384` chars (`/context`) | Max `1,048,576` bytes (`413 PAYLOAD_TOO_LARGE` + `Connection: close`), malformed JSON returns `400 MALFORMED_JSON` |
| Rate limiting | Phase 4E `CallingWebhookRateLimitFilter`: `600 req/min/IP`, bounded `10,000`-key eviction (`429 RATE_LIMIT_EXCEEDED`) | Phase 4E bounded per-IP limiter: configurable `VOICE_RATE_LIMIT_PER_MIN` (default `1200`), `10,000`-key eviction (`429`) |
| Security headers | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` | `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` |
| HTTP timeouts | Tomcat + `HttpClient` connect `<= 5 s`, request `8 s` | `requestTimeout: 15 s`, `headersTimeout: 10 s`, `keepAliveTimeout: 5 s` |

---

## 3. Secrets, Browser Bundle & Plaintext Test Login Audit

- **Hardcoded dev secret fallback mitigation (Phase 4E):**
  - Removed fallback secrets from `application-prod.yml` and `docker-compose.yml` (`:?must be set`).
  - `CallingProdSecurityGuard` (`@Profile("prod")`) refuses startup with missing, short (`< 32` chars), `northstar-dev-*`, or shared webhook/evidence keys.
  - `voice-service/src/server.js` refuses startup when `NODE_ENV=production` with weak/dev secrets or dev modes enabled.
- **Plaintext local test login audit:**
  - Checked tracked files (`git grep`) and full reachable commit history (`git log --all -S`) for the local Phase 4D.4 Voice Lab test account username and password pattern.
  - **Result:** **`0` matches in tracked files and `0` matches in Git history** (it exists solely in the ignored local PostgreSQL cluster `.pgdata-r2/` and should never be placed into documentation, code, or commits).
- **Provider key scan:**
  - `git grep` hits for `sk-proj-` occur solely in synthetic unit test fixtures (`phase4c`, `phase4d2a-r1`, `phase4d2a-r2`, `phase4d4-campaign-budget-and-readiness`).
  - Zero matches for `SARVAM_API_KEY`, `OPENAI_API_KEY`, `LIVEKIT_API_SECRET`, `CALLING_WEBHOOK_SECRET`, or `CALLING_EVIDENCE_SECRET` in `src/` frontend code or `dist/` production bundle.
- **PII / transcript / diagnostic redaction:**
  - Backend logs emit UUIDs/states/reasons only — zero raw phones, transcripts, or HMAC keys.
  - `voice-service/src/lib/env-loader.js` masks E.164 numbers (`+91******3210`) and redacts secret values before logging or diagnostic output.
  - Voice Lab session diagnostics (`session-*.json`) persist only the final recognized turn + aggregated telemetry/usage — no full caller transcript or raw audio files.

---

## 4. CORS, Exception Handling & Database Access

- **CORS (`CorsProperties.java`):** Explicit origin allowlist (`CORS_ALLOWED_ORIGINS`); wildcard `*` is prohibited when credentials are enabled.
- **Exception responses (`GlobalExceptionHandler.java`):** `server.error.include-message/binding-errors/stacktrace/exception` all `never`/`false`; `DataAccessException` returns generic `503 DATABASE_UNAVAILABLE`; unexpected exceptions return generic `500 INTERNAL_ERROR`.
- **Database access:** Application connects via non-superuser role (`ordexa_app`), JPA `ddl-auto: validate`, Flyway `validate-on-migrate: true`. Private env files outside OneDrive (`%LOCALAPPDATA%\Northstar\*.env`) carry restricted OS ACLs.

---

## 5. Dependency Vulnerability Audit (`npm audit --omit=dev`)

Investigated individually on 28 December 2026 (`0` critical vulnerabilities across both lockfiles). `npm audit fix --omit=dev --dry-run` confirmed **zero** non-breaking semver-compatible patches exist for any of the `13` high-severity advisories (`1` root + `12` `voice-service`). No `--force` upgrades were applied.

| # | Lockfile / Package | Version | Sev | Direct | Advisory Summary | Runtime Exposure in NORTHSTAR | Why Deferred (No `--force`) / Upgrade Path |
| ---: | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| 1 | root: `react-router` | `6.28.0` (via `react-router-dom`) | High | No | Open redirects (CVE-2025-68470 / CVE-2026-53669 / CVE-2026-40181 bypasses), SSR `deserializeErrors()` constructor injection, `matchPath` ReDoS | Low–Moderate: Vite SPA (no SSR hydration); routes are static app paths | Latest `6.x` (`6.30.6`) remains vulnerable; fix requires `react-router-dom@7.18.8` (**SemVer major**). Upgrade in dedicated UI migration PR. |
| 2 | voice: `zod` | `3.25.76` | High | Yes | Memory exhaustion on oversized constrained collections | Low: gateway enforces `1 MB` payload cap & Spring caps webhooks at `64 KB` | Fix requires `zod@4.6.7` (**SemVer major**). Migrate schemas in dedicated PR. |
| 3 | voice: `tar` | `7.5.24` (via `onnxruntime-node@1.21.0`) | High | No | `node-tar` symlink/PAX/DoS advisories (`<8.0.0` / `<8.0.2`) | Very low: not invoked on untrusted archives at runtime; install-time dep only | `onnxruntime-node@1.21.0` requires `^7.0.1`; fix needs `tar@8.x` (**SemVer major**). Wait for `onnxruntime-node` bump. |
| 4 | voice: `sharp` | `0.34.5` | High | No | Inherited `libvips`/`libheif`/`librsvg` CVEs (`<0.35.5`) | None: voice service processes PCM audio only, never untrusted images | Transitive under `@livekit/agents@1.2.6` and `@huggingface/transformers@3.7.2` (`0.35.5` only via major agent stack bump). |
| 5 | voice: `@huggingface/transformers` | `3.7.2` | High | No | Pulls vulnerable `sharp@0.34.5` | None (not invoked in `SARVAM_ONLY` audio path) | `fixAvailable: false` upstream for `@livekit/agents-plugin-livekit`. |
| 6 | voice: `@opentelemetry/propagator-jaeger` | `1.30.1` | High | No | Malformed header DoS (`<2.9.0`) + `@opentelemetry/core` | Very low: OTLP/Jaeger export not exposed to untrusted public ingress | Requires `1.x -> 2.x` major jump bundled with `@livekit/agents@1.12.1`. |
| 7 | voice: `@opentelemetry/sdk-trace-node` | `1.30.1` | High | No | Transitive `@opentelemetry/core` / `propagator-*` | Very low (same as #6) | Requires `1.x -> 2.x` major jump bundled with `@livekit/agents@1.12.1`. |
| 8–13 | voice: `@livekit/agents` + 5 plugins (`elevenlabs`, `livekit`, `openai`, `sarvam`, `silero`) | `1.2.6` | High | Yes | Transitive `@opentelemetry/*` (`1.x`/`0.218`) and `sharp@0.34.5` | Low–Moderate (no untrusted image/Jaeger ingress; `1.12.1` changes `livekit-server-sdk`, `@livekit/av`, `audio_recognition.js`) | `1.2.6 -> 1.12.1` pulls `livekit-server-sdk@^2.20.0`, `@livekit/av@^10.0.0`, `@opentelemetry/core@^2.8.0`, `sharp@0.35.5`; requires dedicated upgrade + full live WebRTC & Silero VAD regression. (`@livekit/agents-plugin-livekit` also shows `fixAvailable: false`.) |

**Moderate summary:** `1` root (`react-router-dom` via `react-router`) + `13` `voice-service` (transitive `@opentelemetry/core <2.8.0` W3C Baggage DoS & related OTEL packages).

**Phase 4F mitigations verified:** Bounded-key eviction added to `AuthRateLimitFilter.java` (`10,000` keys) matching `CallingWebhookRateLimitFilter.java`; `voice-service` enforces `1 MB` payload caps, rate limits, and non-root container defaults.

---

## 6. Remaining Security Risks Before Unattended Production

1. Plan dedicated SemVer-major upgrade PRs for `react-router-dom@7.x`, `zod@4.x`, and `@livekit/agents@1.12.x` (removing unused plugins if confirmed unnecessary) with full WebRTC + E2E regressions prior to external internet exposure.
2. Place reverse-proxy / WAF rate limiting in front of Spring Boot and LiveKit Cloud.
3. Rotate any locally used development secrets before creating staging/production environments; store production secrets exclusively in a managed secrets vault (e.g., AWS Secrets Manager / GCP Secret Manager / Vault).
4. Complete external VAST/penetration testing and TRAI/DLT Principal Entity + CLI legal sign-off before unattended merchant outreach.
