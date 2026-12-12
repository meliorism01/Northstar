# ORDEXA — Complete Codebase Quality Audit Report

## 1. Repository & Architecture Overview

Audited the full ORDEXA repository across all four runtime modules and database migrations:
- **Backend (`server/`):** Spring Boot `3.4.3`, Java `17`/`21`, 18 domain packages, 17 REST controllers, Flyway migrations `V1`–`V11` (`ddl-auto=validate`).
- **Frontend (`src/`):** React `18.3.1`, Vite `6`, Tailwind CSS `3.4.17`, Zustand `5.0.2`, 17 page modules, 11 API client modules.
- **OCR Microservice (`ocr-service/`):** Python `3.12`, FastAPI, OpenCV preprocessing, `PP-OCRv5` detection/recognition (`port 8091`).
- **AI Microservice (`ai-service/`):** Python `3.12`, FastAPI, `Qwen/Qwen3-VL-2B-Instruct` 4-bit NF4 (`port 8092`).
- **Voice Gateway (`voice-service/`):** Node.js LiveKit/Sarvam AI worker (`port 3104`, `DRY_RUN` default).

---

## 2. Quality, Security & Performance Findings

### Critical Issues
- _None identified._ Tenant isolation (`TenantContextHolder`), parameterized JPA queries, BCrypt-10 password hashing, rotated SHA-256 refresh tokens, and `SANDBOX`/`DRY_RUN` communication guards were verified intact.

### High-Priority Issues

| ID | Area | Finding | Resolution | Status |
|---|---|---|---|---|
| **H-01** | Frontend Performance | `src/App.jsx` eagerly imported all 17 page modules into a single `1,255.41 kB` (`336.63 kB` gzip) JS chunk, triggering Vite `>500 kB` bundle warnings. | Implemented `React.lazy()` + `<Suspense>` route-level code splitting in [App.jsx](../src/App.jsx) and Rollup `manualChunks` (`vendor-react`, `vendor-charts`, `vendor-motion`, `vendor-icons`) in [vite.config.js](../vite.config.js). Entry chunk dropped **90.9%** to **`114.37 kB`** (`30.12 kB` gzip) with zero warnings. | **FIXED AND VERIFIED** |
| **H-02** | Backend Query Efficiency | `RtoRiskAssessmentService.assessAndPersist` called `courierEventRepository.findByMerchantIdOrderByEventTimestampDesc(merchantId)`, scanning all courier events across the entire merchant workspace on every single order assessment. | Added `findByMerchantIdAndOrderIdIn` to [CourierEventRepository.java](../server/src/main/java/com/ordexa/risk/repository/CourierEventRepository.java) and scoped [RtoRiskAssessmentService.java](../server/src/main/java/com/ordexa/risk/service/RtoRiskAssessmentService.java) to query only the customer's prior order IDs. | **FIXED AND VERIFIED** |
| **H-03** | Config & Hygiene | `.env.example` contained a duplicate copy-pasted Supabase block with a project-specific username and lacked `ORDEXA_OCR_*`, `ORDEXA_AI_*`, `INTAKE_*`, and store integration variables. | Deduplicated `.env.example`, replaced the project-specific ref with `postgres.<your-project-ref>`, and documented all OCR, Qwen AI, Intake, Store, NBIE, and Calling variables without secrets. | **FIXED AND VERIFIED** |

### Medium-Priority Issues

| ID | Area | Finding | Resolution | Status |
|---|---|---|---|---|
| **M-01** | HTTP Security Headers | `SecurityConfig.java` did not explicitly configure `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, or `Permissions-Policy` headers. | Added explicit security headers (`nosniff`, `DENY`, `strict-origin-when-cross-origin`, `camera=(), microphone=(), geolocation=()`) in [SecurityConfig.java](../server/src/main/java/com/ordexa/config/SecurityConfig.java) and added regression assertions in [EndToEndIntelligencePipelineTest.java](../server/src/test/java/com/ordexa/pipeline/EndToEndIntelligencePipelineTest.java). | **FIXED AND VERIFIED** |
| **M-02** | API Input Validation | `RtoRiskController.ingestCourierEvent` and `NbieRescueController.sendWhatsApp` lacked `@Valid` + `@NotNull` on `orderId`. | Added `@NotNull` on `orderId` DTOs and `@Valid` on controller endpoints; verified `400 Bad Request` regression test. | **FIXED AND VERIFIED** |
| **M-03** | Python AI Memory Hygiene | `ai-service/app/engine.py` decoded base64 PIL images without a payload size guard or explicit `img.close()` in `finally:`. | Added `16 MB` base64 length guard and explicit `img.close()` cleanup in [engine.py](../ai-service/app/engine.py). | **FIXED AND VERIFIED** |
| **M-04** | Container Parity | `ai-service/` lacked a `Dockerfile` unlike `server/`, `ocr-service/`, and `voice-service/`. | Created non-root [ai-service/Dockerfile](../ai-service/Dockerfile) with `/health` `HEALTHCHECK` and external `/app/models` mount. | **FIXED BUT NOT LIVE-VERIFIED** (Docker unavailable on host) |
| **M-05** | Frontend Network Resilience | `src/services/api/apiClient.js` had no `AbortController` timeout or `signal` forwarding. | Added configurable `timeoutMs` (`120000ms` default) and `signal` support in [apiClient.js](../src/services/api/apiClient.js). | **FIXED AND VERIFIED** |
| **M-06** | Database Analytics Indexes | `V11` lacked merchant-wide timestamp indexes on `rto_risk_assessments` and `rescue_effectiveness_records` for `/analytics` queries. | Added `idx_rto_assess_merchant_assessed` and `idx_rescue_eff_merchant_created` to [V11__phase4_rto_and_phase5_nbie_rescue.sql](../server/src/main/resources/db/migration/V11__phase4_rto_and_phase5_nbie_rescue.sql). | **FIXED AND VERIFIED** |

### Low-Priority Issues & Remaining Technical Debt

| ID | Area | Finding | Notes | Status |
|---|---|---|---|---|
| **L-01** | Frontend Component Size | `OrderIntakePage.jsx` (~2,700 lines) and `OrdersPage.jsx` (~1,670 lines) are large single-file route modules. | Lazy-loaded per route so initial bundle is unaffected; splitting into sub-components is deferred to avoid churn across working forms. | **IDENTIFIED — NOT FIXED** |
| **L-02** | Spring Test Deprecation | `@MockBean` in `OcrIntegrationAndSecurityTest`, `AiIntelligenceIntegrationAndSecurityTest`, and `EndToEndIntelligencePipelineTest` emits a Spring Boot 3.4 deprecation warning (favoring `@MockitoBean`). | Functional and non-breaking in Spring Boot 3.4.3. | **IDENTIFIED — NOT FIXED** |
| **L-03** | Dev Fallback Secrets in `application.yml` | `application.yml` defines dev fallback strings for `calling.webhook-secret` and `integrations.encryption-secret` when env vars are unset. | Acceptable for local/test profiles; `SPRING_PROFILES_ACTIVE=prod` deployments must supply strong secrets via environment variables. | **IDENTIFIED — NOT FIXED** |
| **L-04** | Docker Testcontainers | `PostgresTestcontainersIntegrationTest` cannot execute on the current Windows host because Docker is not installed. | Skipped cleanly (`1 skipped`). | **BLOCKED** |

---

## 3. Files Modified & Created in Quality Pass

- **Backend:** [SecurityConfig.java](../server/src/main/java/com/ordexa/config/SecurityConfig.java), [CourierEventRepository.java](../server/src/main/java/com/ordexa/risk/repository/CourierEventRepository.java), [RtoRiskAssessmentService.java](../server/src/main/java/com/ordexa/risk/service/RtoRiskAssessmentService.java), [CourierEventNormalizationService.java](../server/src/main/java/com/ordexa/risk/service/CourierEventNormalizationService.java), [RtoRiskController.java](../server/src/main/java/com/ordexa/risk/controller/RtoRiskController.java), [WhatsAppRescueService.java](../server/src/main/java/com/ordexa/intervention/service/WhatsAppRescueService.java), [NbieRescueController.java](../server/src/main/java/com/ordexa/intervention/controller/NbieRescueController.java), [V11__phase4_rto_and_phase5_nbie_rescue.sql](../server/src/main/resources/db/migration/V11__phase4_rto_and_phase5_nbie_rescue.sql), [EndToEndIntelligencePipelineTest.java](../server/src/test/java/com/ordexa/pipeline/EndToEndIntelligencePipelineTest.java).
- **Frontend:** [App.jsx](../src/App.jsx), [vite.config.js](../vite.config.js), [apiClient.js](../src/services/api/apiClient.js).
- **Python AI Service:** [ai-service/app/engine.py](../ai-service/app/engine.py), [ai-service/Dockerfile](../ai-service/Dockerfile).
- **Root Config & Docs:** [.env.example](../.env.example), [README.md](../README.md), [docs/COMPLETE_CODEBASE_QUALITY_AUDIT.md](../docs/COMPLETE_CODEBASE_QUALITY_AUDIT.md).
