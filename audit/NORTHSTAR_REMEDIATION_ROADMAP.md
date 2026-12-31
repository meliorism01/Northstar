# NORTHSTAR — Prioritized Remediation Roadmap

---

## Priority 0 — Replace Remaining Mocked Frontend Pages with Real Backend APIs (2–3 Weeks)
1. **NDR Recovery Module (`/api/v1/ndr/*` + `NdrRecoveryPage.jsx`):**
   - Build backend NDR entity/service/controller backed by `courier_events` (`NDR_RAISED`, `DELIVERY_ATTEMPT_FAILED`, `ADDRESS_ISSUE`, `CUSTOMER_UNAVAILABLE`) and connect `NdrRecoveryPage.jsx` to real PostgreSQL state.
2. **Analytics & Financial Intelligence (`/api/v1/analytics/*`, `/api/v1/financial/*`):**
   - Expose merchant-scoped SQL/JPA aggregations for delivery/RTO conversion, courier performance, SKU exposure, and rescued savings; remove `useOrdexaStore` mock arrays from `AnalyticsPage.jsx`, `FinancialIntelligencePage.jsx`, and `DashboardPage.jsx` (`capsuleSeries`).
3. **Persistent Merchant Settings (`SettingsPage.jsx`):**
   - Persist automation rules, privacy flags, and notification preferences in PostgreSQL instead of local Zustand state.

## Priority 1 — Production Security & Database Hardening (1–2 Weeks)
4. **PostgreSQL Row-Level Security (RLS):**
   - Add a `V12` Flyway migration enabling RLS policies scoped to `current_setting('app.current_merchant_id', true)` as defense-in-depth alongside JPA `merchantId` filtering.
5. **Distributed Rate Limiting & Secret Hygiene:**
   - Replace in-memory `AuthRateLimitFilter` with Redis-backed Bucket4j/rate limiting covering `/auth/*`, `/ai/*`, and `/ocr/*`.
   - Enforce `SPRING_PROFILES_ACTIVE=prod` in deployment manifests so dev fallback secrets are never reachable.

## Priority 2 — External Channel Activation (1–2 Weeks + KYC Lead Time)
6. **AI Calling Agent Production Activation (`voice-service/`):**
   - Run `npm install` in `voice-service/`, configure LiveKit Egress recording storage (`call_attempts.recording_url`), complete Vobiz DLT KYC, supply LiveKit/Sarvam/OpenAI secrets, and run controlled staging SIP test calls.
7. **Meta WhatsApp Business Cloud API:**
   - Implement a real `WhatsAppCloudApiProvider` behind `WhatsAppRescueService` (preserving `sandbox_mode=true` for dev/test) and signed webhook ingestion for buyer replies.
8. **Live Store & Courier Connectors:**
   - Run end-to-end verification against staging Shopify, WooCommerce, and courier (Delhivery/Shiprocket) accounts.

## Priority 3 — Automated Frontend & CI/CD Quality Gates (1 Week)
9. **Frontend Unit & E2E Tests + CI Pipeline:**
   - Add Vitest + React Testing Library tests, Playwright E2E smoke tests, and a GitHub Actions workflow running `mvn test`, `npm run build`, and `pytest` (with `working-directory` per Python service).
