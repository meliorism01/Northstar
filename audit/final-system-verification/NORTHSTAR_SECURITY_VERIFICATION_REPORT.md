# NORTHSTAR — Security Verification Report

**Verification Date:** 2026-12-31

---

## 1. Verified Security Controls

| Security Control | Classification | Evidence |
|---|---|---|
| **JWT Authentication & Session Isolation** | **VERIFIED** | Live `401` on unauthenticated `/api/v1/calling/sessions`; `AuthAndMultiTenantIntegrationTest` (`4/4`). |
| **Merchant-Scoped Tenant Isolation** | **VERIFIED** | Live cross-tenant `GET /api/v1/orders/{orderId}` returned `404`; `CallingAgentIntegrationTest` & `UnifiedOrderIntakeIntegrationAndSecurityTest` pass. |
| **Calling Webhook HMAC-SHA256 & Strict JSON** | **VERIFIED** | Live unsigned `POST /api/v1/calling/webhooks/provider` returned `401`; `CallingWebhookControllerTest` (`3/3`) & `CallingPhase4EHardeningTest` (`5/5`) pass. |
| **Rate Limiting (`AuthRateLimitFilter` & `CallingWebhookRateLimitFilter`)** | **VERIFIED (Single JVM)** | Bounded `ConcurrentHashMap` (`MAX_TRACKED_KEYS = 10_000`) with eviction; `CallingPhase4EHardeningTest` verifies `429` throttling. |
| **Fail-Closed Production Guard (`CallingProdSecurityGuard`)** | **VERIFIED** | Enforces non-placeholder `>= 32`-char distinct `CALLING_WEBHOOK_SECRET` and `CALLING_EVIDENCE_SECRET`, and blocks `voice-lab`, `pstn-pilot`, and `simulator` in `prod`. |
| **Voice Lab & PSTN Pilot Isolation** | **VERIFIED** | Annotated `@Profile("!prod")` + `@ConditionalOnProperty` + `@PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")`; `voice-service` `VOICE_LAB_ENABLED=false` returned `404` -> `503` in live test. |

---

## 2. Residual Non-Critical / Architectural Security Gaps

1. **Per-JVM Rate Limiting:** Multi-instance horizontal scaling requires distributed Redis/gateway rate limiting.
2. **PostgreSQL RLS:** Multi-tenancy is enforced in Spring/JPA (`merchantId` scoping) rather than PostgreSQL Row-Level Security policies.
3. **No Critical Vulnerabilities Found** in the merged calling-agent or core NORTHSTAR codebase during this verification.
