# ORDEXA — Unified Order Intake & OCR Test Report

## 1. Execution Summary

| Suite | Command | Result | Notes |
|---|---|---|---|
| Python OCR Microservice (`pytest`) | `ocr-service\.venv\Scripts\python.exe -m pytest -v -s tests/test_ocr_service.py` | **8 / 8 PASSED** | Real `PP-OCRv5_mobile_det` + `en_PP-OCRv5_mobile_rec` + `devanagari_PP-OCRv5_mobile_rec` inference on CPU |
| Frontend Production Build | `npm run build` | **PASSED** (`✓ built in 1m 3s`) | Includes `OrderIntakePage.jsx`, `IntegrationsPage.jsx`, `ocrApi.js`, `intakeApi.js` |
| Backend Maven Suite (`mvnw test -B`) | `server\mvnw.cmd test -B` | **81 / 81 Executed PASSED** (`82 run, 0 failures, 0 errors, 1 skipped`) | Covers Auth, Calling, NBIE, Orders, Customer Intelligence, Unified Intake, and OCR Integration (`OcrIntegrationAndSecurityTest`: 4/4) |

## 2. Environment-Dependent Tests
- `PostgresTestcontainersIntegrationTest`: **Skipped (1 skipped)** — Docker daemon is not installed on this Windows host.
- `LivePostgresMultiTenantIntegrationTest`: Excluded by its host reachability guard unless live PostgreSQL test credentials are explicitly targeted.
