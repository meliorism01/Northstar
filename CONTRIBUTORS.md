# NORTHSTAR Contributors

This file recognizes the verified contributors to **NORTHSTAR** ([meliorism01/Northstar](https://github.com/meliorism01/Northstar)) based on the repository's Git commit history on `main`.

---

## Core Contributors

### Manik Mehra (`meliorism01`)
- **Role:** Project development and integration
- **Verified Contributions:**
  - Core NORTHSTAR (formerly ORDEXA) platform architecture, multi-tenant authentication, RBAC, and workspace isolation.
  - Unified Order Intake (`OrderSourceAdapter` pipeline for Manual, CSV, WhatsApp Screenshots, Shopify, and WooCommerce) and Phase 2 Canonical Data Validation Engine (`V1`–`V10`).
  - Vision OCR microservice (`ocr-service`, `PP-OCRv5`) and Qwen AI microservice (`ai-service`, `Qwen/Qwen3-VL-2B-Instruct`).
  - Customer Intelligence Graph (`V4`), Phase 4 Four-Pillar RTO Risk Engine (`RTO_ENGINE_V2`), and Phase 5 NBIE Intelligent Rescue Engine (`V6`, `V11`).
  - React 18 + Vite merchant dashboard, system integration of the AI Calling Agent into `main`, cross-platform compatibility fixes, and platform documentation.

### Kanav Sharma (`Kanav-prog`)
- **Role:** AI Calling Agent architecture and development
- **Verified Contributions (`47` original commits on `feat/northstar-ai-calling-agent`, merged into `main` via `cedbc32`):**
  - **Calling Safety & Outcome Authorization (Phases 2A–2B):** Isolated sandbox simulator from live dispatch/canonical state; implemented `CallingOutcomeAuthorization`, `CallingIntentPolicy`, and evidence-backed outcome sealing.
  - **Durable Dispatch & Unified Enrollment (Phases 2C–2D):** Built `DispatchOutbox`, `DispatchCoordinator`, `DispatchWorker`, `CallingEnrollmentService`, and Flyway migrations `V12`–`V13` for atomic COD enrollment and crash recovery.
  - **Voice Runtime & Sarvam/LiveKit Integration (Phases 3A–3C):** Implemented `voice-service` dialogue state machine, `SpokenReferenceNormalizer`, Sarvam v4 STT/TTS adapters (`SARVAM_ONLY` profile), LiveKit WebRTC worker runtime, and developer-only `VoiceLabController` / `VoiceLabPage.jsx`.
  - **Business Actions & Post-Call Intelligence (Phase 3D):** Built `CallingBusinessActionService`, `PostCallIntelligenceService`, `CallingIntelligencePage.jsx` Business Action Queue, and Flyway `V14`.
  - **Hybrid Intelligence, Telephony Preflight & Production Hardening (Phases 4A–4F):** Added `CallingProdSecurityGuard`, `CallingWebhookRateLimitFilter`, `CallingDndPolicy` timezone & opt-out scoping (`V15`), review-only default (`V16`), OpenAI hybrid routing policy, supervised PSTN pilot preflight (`PstnPilotController`), `.github/workflows/calling-ci.yml`, and 1,080-scenario multilingual benchmarks.

---

## GitHub Attribution & Collaborator Note

- **Commit Attribution:** All `47` commits by `Kanav-prog <kanavsharmahprr@gmail.com>` are preserved intact in `main` via non-squashing merge commit `cedbc32` and are recognized by the GitHub Contributors API.
- **Repository Access:** Git commit authorship does not automatically grant repository write permissions; collaborator access is managed separately by the repository owner in **GitHub Settings → Collaborators and teams**.
