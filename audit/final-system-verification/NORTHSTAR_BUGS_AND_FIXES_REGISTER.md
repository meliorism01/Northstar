# NORTHSTAR — Bugs & Fixes Register

**Verification Date:** 2026-12-31

---

## 1. Bugs Discovered & Fixed During Integration Verification

| ID | Component | Origin | Root Cause | Fix Applied & Commit | Verification |
|---|---|---|---|---|---|
| **BUG-01** | `CallingDispatchRegressionTest`, `CallingDispatchPostgresTest`, `CallingPostgresConcurrencyTest`, `CallingUnifiedEnrollmentPostgresTest` | Post-merge (`feat/northstar-ai-calling-agent` written for JDK 21) | Used Java 19+ `try (var pool = Executors.newFixedThreadPool(...))` (`ExecutorService extends AutoCloseable`), failing `mvn test` compilation under `pom.xml` default `release 17`. | Replaced with Java 17-compatible `try { ... } finally { pool.shutdownNow(); }` in commit `31e5790`. | **FIXED & VERIFIED** (`mvn clean test`: `393` run, `0` errors). |
| **BUG-02** | `voice-service/benchmarks/run-benchmark-v2.mjs` | Post-merge (`feat/northstar-ai-calling-agent` authored on Linux/LF) | Raw `readFileSync(..., 'utf8')` SHA-256 check on `phase4a-benchmark-v1.json` and `improved-phase4a-results.json` failed on Windows CRLF checkouts (`6c29692f...` vs `8e9dc295...`). | Normalized `\r\n` to `\n` before hashing in commit `31e5790`. | **FIXED & VERIFIED** (`voice-service` `100/100` pass). |

---

## 2. Pre-Existing Known Gaps (Outside Merge Scope, Documented)

| ID | Component | Description | Status |
|---|---|---|---|
| **GAP-01** | `AnalyticsPage.jsx`, `FinancialIntelligencePage.jsx`, `NdrRecoveryPage.jsx` | Pages render local `useOrdexaStore` mock arrays instead of backend APIs. | Documented (pre-existing on `main`). |
| **GAP-02** | `DashboardPage.jsx` & `SettingsPage.jsx` | `DashboardPage` `capsuleSeries` chart & NDR/activity widgets and `SettingsPage` rules/prefs use local `useOrdexaStore`. | Documented (pre-existing on `main`). |
| **GAP-03** | `WhatsAppRescueService` | Persists locally with `sandbox_mode = true`; Meta WhatsApp Cloud API is not implemented. | Documented (pre-existing on `main`). |
