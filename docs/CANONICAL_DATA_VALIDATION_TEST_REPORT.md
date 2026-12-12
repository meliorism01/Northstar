# ORDEXA — Canonical Data Validation Test Report

## 1. Test Scope & Environment

- **Spring Boot Suite:** `./mvnw.cmd test -B` (Java 17 runtime, Spring Boot 3.4.3, H2 PostgreSQL-compatibility test profile `test`).
- **Docker / Testcontainers:** Docker is not installed on the development host; `PostgresTestcontainersIntegrationTest` was **SKIPPED (1 skipped)**.

## 2. Executed Test Results

| Suite | Result | Notes |
|---|---|---|
| `CanonicalValidationEngineIntegrationTest` | **2 / 2 PASSED** | Verified `AiOutputValidationService` outcomes (`ACCEPTED_WITH_WARNINGS`, `FAILED`), seller-only confirmation guard, duplicate intent & unknown messageId warnings, draft validation (`completenessScore=95`), field correction + landmark addition, clarification request, correction history persistence, cross-merchant isolation (`404`), and draft approval into canonical order + RTO scoring. |
| `AiIntelligenceIntegrationAndSecurityTest` | **2 / 2 PASSED** | Mocked `QwenAiClient`; verified reconstruction, idempotency, lifecycle updates, review sync, tenant isolation. |
| `OcrIntegrationAndSecurityTest` | **4 / 4 PASSED** | Verified OCR upload, signed access, retry, and tenant isolation. |
| Full Maven Test Suite (`mvnw.cmd test -B`) | **86 run, 0 failures, 0 errors, 1 skipped** | All unit + H2 integration tests passed. |
| Frontend Production Build (`npm run build`) | **PASSED (`30.21 s`)** | `vite build` succeeded cleanly after UI updates. |
