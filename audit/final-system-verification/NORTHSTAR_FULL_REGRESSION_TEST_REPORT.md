# NORTHSTAR — Full System Regression Test Report

**Verification Date:** 2026-12-31  
**Branch & Commit:** `main` (`31e57901c5e4ae906cc4bc68cc80b64b6b84fa9e`)

---

## 1. Automated Test Suite Summary

| Suite | Command | Total | Passed | Failed | Errors | Skipped | Duration |
|---|---|---:|---:|---:|---:|---:|---|
| **Spring Boot (`server/`)** | `mvn clean test` | 393 | 392 | 0 | 0 | 1 (`PostgresTestcontainersIntegrationTest`) | `02:11 min` |
| **Voice Service (`voice-service/`)** | `node --test --test-concurrency=1 --experimental-test-coverage <offline>` | 100 | 100 | 0 | 0 | 0 *(3 live WebRTC suites excluded)* | `122s` (`94.28%` line cov) |
| **OCR Microservice (`ocr-service/`)** | `pytest -q` | 8 | 8 | 0 | 0 | 0 | `61.01s` |
| **AI Microservice (`ai-service/`)** | `pytest -q` | 5 | 5 | 0 | 0 | 0 | `278.74s` |
| **Frontend Build (`vite`)** | `npm ci && npm run build` | — | Build OK (`2403` modules) | 0 | 0 | — | `38.14s` |

*(Note: 8 native PostgreSQL integration classes in `server/` report `tests=0` under default local runs because `PostgresTestEnv.ensureReachable(...)` aborts `@BeforeAll` via JUnit `assumeTrue` when `NORTHSTAR_TEST_PG_URL` is not configured.)*

---

## 2. Original NORTHSTAR Module Regression Matrix

| Module | Classification | Verification Evidence |
|---|---|---|
| **A. Authentication & Multi-Tenant Security** | **VERIFIED** | `AuthAndMultiTenantIntegrationTest` (`4/4`), `AuthSecurityAndTenantUnitTest` (`7/7`), live `POST /api/v1/auth/register` & `/login` (`201`/`200`), cross-tenant `404`. |
| **B. Order Management & Unified Intake** | **VERIFIED** | `OrderAndCustomerManagementIntegrationTest` (`4/4`), `OrderLifecycleAndCustomerUnitTest` (`4/4`), `UnifiedOrderIntakeIntegrationAndSecurityTest` (`5/5`), `CanonicalValidationEngineIntegrationTest` (`2/2`), live `POST /api/v1/intake/manual` (`201`). |
| **C. Customer Intelligence Graph** | **VERIFIED** | `CustomerIntelligenceIntegrationTest` (`2/2`), `CustomerIntelligenceCalculatorUnitTest` (`5/5`), live `GET /api/v1/intelligence/overview` (`200`). |
| **D. AI RTO Rescue Engine (`RTO_ENGINE_V2`)** | **VERIFIED** | `Phase4And5RtoNbieIntegrationTest` (`1/1`), live `POST /api/v1/risk/orders/{id}/assess` (`200`, score `34`, `MEDIUM`). |
| **E. WhatsApp Intelligence (OCR + Qwen)** | **VERIFIED** | `OcrIntegrationAndSecurityTest` (`4/4`), `AiIntelligenceIntegrationAndSecurityTest` (`2/2`), `EndToEndIntelligencePipelineTest` (`1/1`), `ocr-service` (`8/8`), `ai-service` (`5/5`). Live Meta WhatsApp Cloud API is `NOT IMPLEMENTED`. |
| **F. NBIE** | **VERIFIED** | `NbieIntegrationAndSecurityTest` (`2/2`), `NbieRuleEngineAndFeasibilityUnitTest` (`11/11`), live `POST /api/v1/interventions/orders/{id}/evaluate` (`200`). |
| **G. Financial Intelligence** | **PARTIALLY VERIFIED (Frontend Mock)** | `FinancialIntelligencePage.jsx` compiles in `vite build`, but reads exclusively from local `useOrdexaStore` mock arrays (no backend ledger API). |
| **H. NDR Recovery** | **PARTIALLY VERIFIED (Frontend Mock)** | `NdrRecoveryPage.jsx` compiles in `vite build`, but reads exclusively from local `useOrdexaStore` mock arrays (no backend NDR workflow API). |
| **I. Shopify & WooCommerce** | **PARTIALLY VERIFIED (Unit/Adapter)** / **BLOCKED (Live Store)** | `UnifiedIntakeNormalizationAndValidationUnitTest` (`7/7`) & `WooCommerceOrderAdapter` compile/pass unit checks; live Shopify/WooCommerce store sync is `BLOCKED` without external store credentials. |
| **J. Existing AI Infrastructure** | **VERIFIED** | `ocr-service` (`8/8` pytest) & `ai-service` (`5/5` pytest) pass without regression. |
