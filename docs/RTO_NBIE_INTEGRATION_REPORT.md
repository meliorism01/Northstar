# ORDEXA — Phase 4 & Phase 5 Integration Report

## 1. Integration Summary

- **Order Intake -> RTO -> NBIE:** Canonical orders flow into `RtoRiskAssessmentService` (`RTO_ENGINE_V2`), then `InterventionEngineService` -> `WhatsAppRescueService` / `SandboxVoiceInterventionAdapter` -> `CourierEventNormalizationService` -> `RescueAnalyticsService`.
- **Frontend:** [RescueCentrePage.jsx](../src/pages/RescueCentrePage.jsx) and [riskNbieApi.js](../src/services/api/riskNbieApi.js) connect directly to `/api/v1/risk/**` and `/api/v1/nbie/**` (`vite build` passed in `7.50 s`).
- **Sandbox & Compliance:** WhatsApp and AI Calling run strictly in `SANDBOX` / `DRY_RUN` mode; customer consent (`GRANTED`) and DND opt-outs are enforced before any outbound contact.
