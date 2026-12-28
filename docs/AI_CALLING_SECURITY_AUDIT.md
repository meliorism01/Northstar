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

Run read-only on 28 December 2026 (`0` critical vulnerabilities across both lockfiles):

| Package Lock | Moderate | High | Critical | Total | Key Affected Packages | Remediation Guidance |
| :--- | ---: | ---: | ---: | ---: | :--- | :--- |
| Root frontend (`package-lock.json`) | 1 | 1 | 0 | **2** | `react-router` (high, fix available), `react-router-dom` (moderate, fix available) | Upgrade `react-router-dom` within compatible range in a dedicated UI PR with full route E2E regression. |
| `voice-service/package-lock.json` | 13 | 12 | 0 | **25** | Transitive deps under `@livekit/agents@1.2.6`, `@livekit/agents-plugin-*`, `@huggingface/transformers`, `sharp`, `tar`, `zod`, `@opentelemetry/*`, `glob`, `minimatch` | **Do not** run `npm audit fix --force` blindly (major upgrades break `@livekit/agents` APIs). Plan a dedicated `@livekit/agents` upgrade + full real-WebRTC regression pass prior to public production exposure. |

---

## 6. Remaining Security Risks Before Unattended Production

1. Resolve `react-router` and `@livekit/agents` / `zod` / `tar` / `sharp` advisories prior to external production traffic.
2. Add bounded-map eviction to `AuthRateLimitFilter.java` (`P2`) and place reverse-proxy / WAF rate limiting in front of Spring Boot and LiveKit Cloud.
3. Rotate any locally used development secrets before creating staging/production environments; store production secrets exclusively in a managed secrets vault (e.g., AWS Secrets Manager / GCP Secret Manager / Vault).
4. Complete external VAST/penetration testing and TRAI/DLT Principal Entity + CLI legal sign-off before unattended merchant outreach.
