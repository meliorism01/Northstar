# NORTHSTAR — AI Calling Team Integration Guide (Phase 4E)

**Audience:** Platform backend, frontend, DevOps, and QA teammates integrating the AI COD verification calling subsystem from `feat/calling-r2-recovery`.

---

## 1. Subsystem Ownership Boundary

| Component | Repository Path | Owner | Authority |
| :--- | :--- | :--- | :--- |
| Order ingestion, merchant auth, RTO V2, NBIE | `server/src/main/java/com/ordexa/{order,risk,intervention,auth,tenant}/` | Platform team | Calls `CallingEnrollmentService` atomically on order creation/lifecycle change |
| Calling workflow, outbox, authorization, actions | `server/src/main/java/com/ordexa/calling/` | Calling team | **Sole business authority** for call outcomes, opt-outs, approvals, and review holds |
| Voice gateway, LiveKit worker, Sarvam adapters | `voice-service/` | Calling team | Untrusted real-time speech capture & dispatch transport (zero direct DB access) |
| Calling console & Voice Lab UI | `src/pages/CallingIntelligencePage.jsx`, `src/pages/dev/VoiceLabPage.jsx` | Calling / UI | Merchant review console (`/app/calling`) + dev-only WebRTC lab (`/dev/voice-lab`) |
| OCR & Qwen services | `ocr-service/`, `ai-service/` | AI/Intake team | Strictly **outside** the real-time voice loop |

---

## 2. Reproducible Local Setup (Zero Personal Credentials Required)

1. **Prerequisites:** Java 21, Node.js 24, PostgreSQL 16+ (18.7 tested locally), Maven wrapper (`server/mvnw`).
2. **Environment files (copy from examples; never commit real keys):**
   - Root `.env` from `.env.example` (set disposable local `POSTGRES_PASSWORD`, `JWT_SECRET`, `INTEGRATION_ENCRYPTION_SECRET`).
   - `server/.env` (set `CALLING_WEBHOOK_SECRET` and distinct `CALLING_EVIDENCE_SECRET`, each >= 32 random chars, NOT starting with `northstar-dev-`).
   - `voice-service/.env` (keep `SARVAM_API_KEY=` blank for offline fake-provider testing; populate only when running an explicitly authorized live Voice Lab test).
3. **Install dependencies:**
   ```bash
   npm ci
   npm --prefix voice-service ci
   ```
4. **Start offline stack (SANDBOX / DRY_RUN, zero cost):**
   - Start PostgreSQL on `127.0.0.1:5433` (`ordexa_test_db` / `ordexa_app`).
   - Run Spring Boot: `cd server && ./mvnw spring-boot:run -Dspring-boot.run.profiles=dev` (Flyway applies `V1`–`V16`).
   - Run Voice Gateway: `cd voice-service && node src/server.js` (listens `:3104` in `DRY_RUN`).
   - Run Frontend: `npm run dev` (listens `:5173`, proxies `/api` to `:8080`).
5. **Default safety behavior:** All newly created merchants default to `autoConfirmOrderOnYes = false` (`V16`). Production profile additionally forces `ordexa.calling.review-only-mode=true`.

---

## 3. Calling Integration Points for Teammates

- **Order Intake / Lifecycle:** Call `CallingEnrollmentService.enrollCanonicalOrder(merchantId, orderId, true)` inside the order creation transaction; call `reconcileOrderLifecycle(order, actor, reason)` on mutations; call `revokeBeforeDelete(merchantId, orderId, actor)` prior to deletion.
- **Merchant UI Routes:** `/app/calling` (Calling Intelligence & Business Action approval console — `VIEWER` read, `OPERATOR` act, `ADMIN` config & contact restoration).
- **Primary REST APIs (`/api/v1/calling/**`):**
  - `GET /overview`, `GET /sessions`, `GET /sessions/{id}`, `POST /sessions/{id}/{retry,stop,escalate,simulate-outcome}`
  - `POST /sync-eligible-orders`, `GET /orders/{orderId}/rto-assessment`
  - `GET / PUT /configuration` (`PUT` requires `ADMIN`)
  - `GET /actions/summary`, `GET /actions`, `GET /actions/{id}`
  - `POST /actions/{id}/{schedule-callback,approve-cancellation,approve-address,approve-opt-out,assign,resolve-escalation,reject}`
  - `POST /customers/{customerId}/restore-contact-eligibility` (`ADMIN` only, audit reason required)
- **Webhooks (dual-HMAC, never call from browser):**
  - `POST /api/v1/calling/webhooks/context` (post-verification order context)
  - `POST /api/v1/calling/webhooks/provider` (terminal outcome proposals, `schemaVersion: 2`)
  - See `docs/AI_CALLING_OUTCOME_CONTRACT.md` for full payload & response schema.

---

## 4. Database & Migration Rules

- Flyway migrations `V1`–`V16` are immutable — **never edit applied SQL files**.
- Add new columns/tables/constraints only in `V17+`.
- Calling schema uses pessimistic locking in fixed order (`call_sessions` → `orders` → `customers` → `calling_configurations`) to prevent deadlocks. Do not invert lock ordering in adjacent services.
- Never let other services write directly to `call_dispatches` or `call_business_actions`.

---

## 5. Team PR & Merge Checklist

- [ ] CI workflow `.github/workflows/calling-ci.yml` passes (Node offline suite, Java 21 + PG tests, Vite build, secret scan).
- [ ] Safety defaults untouched (`SANDBOX`, `DRY_RUN`, `TELEPHONY_DISABLED`, `PSTN_PILOT_MODE=false`, `SARVAM_ONLY`, `autoConfirmOrderOnYes=false`).
- [ ] No `.env`, `*.sqlite*`, `.pgdata*`, `maven-repo/`, `*.log`, `*.wav`, `dist/`, or `node_modules/` staged.
- [ ] Any change to `CallingIntentPolicy.java`, `intent-recognizer.js`, or `hybrid-routing-policy.js` preserves parity tests (`CallingIntentPolicyTest` + `phase4d2b-r1-safety-and-parity.test.js`).
- [ ] Any UI change verifies zero provider secrets in `dist/`.
