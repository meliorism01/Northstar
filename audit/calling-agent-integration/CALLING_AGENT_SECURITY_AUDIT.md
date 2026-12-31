# AI Calling Agent — Security & Production-Hardening Audit

**Date:** 2026-12-31

---

## 1. Verified Security Controls

| Control | Implementation | Assessment |
|---|---|---|
| **Fail-Closed Production Startup Guard** | `CallingProdSecurityGuard.java` (`@Profile("prod")`) | Rejects placeholder `northstar-dev-` secrets, secrets `< 32` chars, identical webhook/evidence secrets, or enabled `voice-lab` / `pstn-pilot` / `simulator` flags. |
| **Webhook Signature & Replay Protection** | `CallingWebhookController.java`, `WebhookSignatureVerifier.java` | Verifies HMAC-SHA256 (`X-Northstar-Timestamp` + `X-Northstar-Signature`) over exact raw body; enforces strict Jackson deserialization (`STRICT_DUPLICATE_DETECTION`, `FAIL_ON_UNKNOWN_PROPERTIES`, no string-to-number coercion); optional `X-Northstar-Evidence-Signature`. |
| **Rate Limiting** | `CallingWebhookRateLimitFilter.java`, `AuthRateLimitFilter.java` | Both use bounded-memory `ConcurrentHashMap` (`MAX_TRACKED_KEYS = 10_000`) with time-window eviction (`600 req/min` on webhooks, `60 req/min` on auth). |
| **Tenant Isolation & RBAC** | `CallingController.java`, `VoiceLabController.java`, `PstnPilotController.java` | `@PreAuthorize("@tenantAuth.hasMinimumRole(...)")` (`VIEWER`/`OPERATOR`/`ADMIN`) + `merchantId` scoping on all queries and pessimistic locking (`OrderRepository.lockByIdAndMerchantId`). |
| **Dev-Only Isolation** | `VoiceLabController`, `PstnPilotController` | Annotated with `@Profile("!prod")` AND `@ConditionalOnProperty(..., havingValue = "true")`. |
| **Consent, DND & Opt-Out** | `CallingDndPolicy.java`, `V15__calling_opt_out_scope_and_timezone.sql` | Merchant timezone quiet hours (`Asia/Kolkata` default) and `VOICE_ONLY` vs `ALL_CHANNELS` opt-out enforcement across calling, NBIE, and WhatsApp. |
| **Container & CI Hardening** | `docker-compose.yml`, `.github/workflows/calling-ci.yml` | `docker-compose.yml` defaults to `prod`, `DRY_RUN`, `SWAGGER_ENABLED="false"`, non-root/resource limits, and CI runs secret-pattern scans on `src/`, `dist/`, `server/`, `voice-service/`. |

---

## 2. Residual Production Risks (Documented)

1. **In-Memory Rate Limiting:** `AuthRateLimitFilter` and `CallingWebhookRateLimitFilter` are per-JVM `ConcurrentHashMap` instances; multi-replica deployments require Redis/API-gateway rate limiting.
2. **PostgreSQL Row-Level Security (RLS):** Flyway `V1`–`V16` enforce multi-tenancy in the Spring/JPA layer, not via PostgreSQL RLS policies.
3. **Single-Replica Voice Ledger:** `voice-service` uses a local SQLite ledger (`VOICE_LEDGER_PATH`), so `VOICE_SERVICE_REPLICAS` must remain `"1"` until migrated to shared Postgres/Redis state.
