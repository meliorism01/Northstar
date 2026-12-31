# NORTHSTAR — Database & Migration Integrity Report

**Verification Date:** 2026-12-31  
**Migrations Audited:** `V1` through `V16` (including newly merged `V12`–`V16`)

---

## 1. Migration & Schema Verification Results

| Target Environment | Result | Details |
|---|---|---|
| **H2 PostgreSQL Compatibility Mode (`test` profile)** | **VERIFIED** | Flyway `V1`–`V16` applied cleanly during `mvn clean test` (`393` tests) and live `mvn spring-boot:test-run` with Hibernate `ddl-auto: validate`. |
| **Supabase Cloud PostgreSQL (`.env`)** | **BLOCKED** | Connection attempt failed at Flyway startup: `FATAL: (ENOTFOUND) tenant/user postgres.cumzjxsxjxvhhldsjluj not found` (paused/unavailable Supabase project). |
| **Local PostgreSQL 18 (`127.0.0.1:5432`)** | **BLOCKED** | Service `postgresql-x64-18` is running, but `ordexa_test_db` / `ordexa_app` credentials (`NORTHSTAR_TEST_PG_*`) are not configured (`fe_sendauth: no password supplied`). |
| **Testcontainers PostgreSQL 16** | **BLOCKED** | `PostgresTestcontainersIntegrationTest` skipped (`1` skipped) because Docker is not installed on the host. |

*(Note: 8 native PostgreSQL integration test suites exist and compiled cleanly, but aborted in `@BeforeAll` via `PostgresTestEnv.ensureReachable(...)` when `NORTHSTAR_TEST_PG_URL` was unset. H2 compatibility is verified, while native PostgreSQL 16/17 execution of `V12`–`V16` remains **BLOCKED** locally until a PostgreSQL instance with test credentials or Docker is available.)*
