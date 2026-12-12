# ORDEXA — End-to-End Pipeline Test Report

## 1. Test Execution Summary

- **Full Spring Boot Suite (`mvnw.cmd test -B`):** All unit + integration tests including `EndToEndIntelligencePipelineTest`, `Phase4And5RtoNbieIntegrationTest`, `CanonicalValidationEngineIntegrationTest`, `AiIntelligenceIntegrationAndSecurityTest`, and `OcrIntegrationAndSecurityTest` executed under H2 PostgreSQL-compatibility mode; `PostgresTestcontainersIntegrationTest` skipped (`1 skipped`, Docker unavailable).
- **Python AI Service (`pytest tests/test_ai_service.py -v`):** `5/5` passed in `164.42 s` against live `Qwen/Qwen3-VL-2B-Instruct` (`nf4_4bit` on RTX 4050).
- **Frontend Production Build (`npm run build`):** Passed cleanly (`vite build`).

## 2. Limitations & Environment Dependencies

- Live Spring Boot ↔ `ocr-service` ↔ `ai-service` ↔ Supabase end-to-end execution requires host `.env` Supabase credentials and concurrent startup of ports `8091`, `8092`, `8080`, and `5173`.
