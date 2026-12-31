# AI Calling Agent — Regression & Integration Test Report

**Date:** 2026-12-31  
**Branch Verified:** `integration/calling-agent-verify` (identical tree merged to `main` at `31e5790`)

---

## 1. Executed Test Suites (Actual Results)

| Suite | Command | Result | Notes |
|---|---|---|---|
| **Spring Boot Backend** | `cd server && mvn clean test` | **393 run, 0 failures, 0 errors, 1 skipped** (`BUILD SUCCESS`, `02:11 min`) | Compiles 346 main + 50 test Java files under JDK 17. `PostgresTestcontainersIntegrationTest` skipped (Docker unavailable). Live PG suites (`*PostgresTest`) skip gracefully when `NORTHSTAR_TEST_PG_URL` is unset. |
| **Voice Service (Offline)** | `cd voice-service && node --test --test-concurrency=1 <offline tests>` | **100 passed, 0 failed, 0 skipped** (`114.3s`) | Excludes 3 live-network/WebRTC suites (`real-webrtc-livekit.test.js`, `phase3c2-r1-live-audio-pipeline.test.js`, `phase4d4-r1-inbound-audio-recovery.test.js`). Includes 1,080-scenario Benchmark V2, dispatch ledger, restart recovery, and Phase 4E/4F hardening. |
| **Voice Telephony Preflight** | `cd voice-service && node scripts/livekit-vobiz-preflight.mjs --offline --json --pilot-env /nonexistent-ci-pilot.env` | **PASS (Fail-Closed Verified)** | `overallStatus=BLOCKED`, `callsPlaced=0`, `readOnlyNonBillable=true`. |
| **Frontend Production Build** | `npm ci && npm run build` | **PASS (`2403` modules transformed, `38.14s`)** | `VoiceLabPage` and `vendor-livekit` bundled cleanly. No frontend unit/E2E suite configured. |
| **OCR Microservice** | `cd ocr-service && .\.venv\Scripts\python.exe -m pytest -q` | **8 passed, 3 warnings (`61.01s`)** | Zero regression. |
| **AI Microservice** | `cd ai-service && .\.venv\Scripts\python.exe -m pytest -q` | **5 passed (`278.74s`)** | Zero regression. |
