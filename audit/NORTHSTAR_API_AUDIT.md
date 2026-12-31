# NORTHSTAR — REST API Audit & Inventory

**Total Backend Controllers:** `16`  
**Frontend API Clients (`src/services/api/`):** `apiClient.js`, `authApi.js`, `workspaceApi.js`, `ordersApi.js`, `customersApi.js`, `intelligenceApi.js`, `intakeApi.js`, `ocrApi.js`, `aiApi.js`, `callingApi.js`, `interventionsApi.js`, `riskNbieApi.js`, `integrationsApi.js`.

---

## 1. Controller-by-Controller Inventory & Verification Status

| Controller | Base Path | Key Endpoints | Auth / Role Guard | Verification |
|---|---|---|---|---|
| `HealthController` | `/api/v1/health` | `GET /`, `GET /envelope` | Public (`permitAll`) | Live-verified (`200 UP`) |
| `AuthController` | `/api/v1/auth` | `POST /register`, `/login`, `/refresh`, `/logout`, `GET /workspaces`, `POST /select-workspace` | Public + Auth | Live-verified (`200`/`201`) |
| `UserController` | `/api/v1/users` | `GET /me` | Authenticated | Verified in Maven tests |
| `MerchantWorkspaceController` | `/api/v1/merchants` | `GET /current`, `GET/PATCH /{id}`, `GET/POST /{id}/members` | `VIEWER` / `ADMIN` / `OWNER` | Verified in Maven tests |
| `OrderController` | `/api/v1/orders` | `GET /`, `GET /{id}`, `POST /`, `PATCH /{id}`, `POST /{id}/status`, `POST /import-csv(/file)` | `VIEWER` / `OPERATOR` | Live-verified (`200`) |
| `CustomerController` | `/api/v1/customers` | `GET /`, `GET /{id}`, `GET /{id}/orders` | `VIEWER` | Live-verified (`200`) |
| `CustomerIntelligenceController` | `/api/v1/intelligence` | `GET /overview`, `/graph`, `/customers/**`, `/segments/**`, `/products/**` | `VIEWER` | Live-verified (`200`) |
| `OrderIntakeController` | `/api/v1/intake` | `/overview`, `/sources`, `/jobs`, `/manual`, `/csv/*`, `/whatsapp/screenshots`, `/whatsapp/drafts/*`, `/drafts/{id}/validate`, `/validation`, `/fields`, `/approve`, `/reject`, `/clarification`, `/history` | `VIEWER` / `OPERATOR` (signed URLs HMAC-verified) | Live-verified (`200`/`201`) |
| `OcrDocumentController` | `/api/v1/ocr` | `POST /documents`, `GET /documents/{id}(/result)`, `POST /retry`, `GET /signed-content`, `GET /health` | `VIEWER` / `OPERATOR` | Live-verified (`200`/`201`) |
| `AiIntelligenceController` | `/api/v1/ai` | `POST /conversations/{id}/analyze`, `GET /analysis`, `GET /intents`, `PATCH /intents/{id}`, `POST /analyses/{id}/review`, `GET /health` | `VIEWER` / `OPERATOR` | Live-verified (`200`/`201`) |
| `RtoRiskController` | `/api/v1/risk` | `GET /assessments`, `GET /orders/{id}`, `POST /orders/{id}/assess`, `GET /history`, `GET /analytics`, `GET/PUT /configuration`, `GET /calibration`, `POST/GET /courier-events`, `GET /pincodes/{pin}` | `VIEWER` / `OPERATOR` / `ADMIN` | Live-verified (`200`) |
| `InterventionController` | `/api/v1/interventions` | `GET /overview`, `POST /orders/{id}/evaluate`, `GET /queue`, `GET /recommendations/{id}`, `POST /items/{id}/approve\|reject\|execute\|outcomes`, `GET/PUT /policy`, `/consent` | `VIEWER` / `OPERATOR` / `ADMIN` | Live-verified (`200`) |
| `NbieRescueController` | `/api/v1/nbie` | `POST /orders/{id}/recommend`, `GET /interventions`, `POST /interventions/{id}/approve\|reject\|cancel\|execute`, `POST /whatsapp/send\|respond`, `POST /outcomes/{id}`, `GET /analytics`, `GET/PUT /policies` | `VIEWER` / `OPERATOR` / `ADMIN` | Live-verified (`200`) |
| `CallingController` | `/api/v1/calling` | `GET /overview`, `GET /sessions(/{id})`, `POST /retry\|stop\|escalate\|simulate-outcome`, `POST /sync-eligible-orders`, `GET /orders/{id}/rto-assessment`, `GET/PUT /configuration` | `VIEWER` / `OPERATOR` / `ADMIN` | Verified in Maven + QA |
| `CallingWebhookController` | `/api/v1/calling/webhooks` | `POST /provider` | HMAC-SHA256 raw body signature | Verified in Maven tests |
| `StoreIntegrationsController` | `/api/v1/integrations` | Shopify (`/connect`, `/oauth/start`, `/callback`, `/webhooks/orders`, `/stores`, `/sync`) & WooCommerce (`/connect`, `/webhooks/orders`, `/stores`, `/sync`) | `VIEWER` / `OPERATOR` / `ADMIN` / HMAC webhooks | Code complete; `BLOCKED` on live store keys |

---

## 2. Missing Backend APIs (Required by Mocked Frontend Pages)
- **Analytics API (`/api/v1/analytics/*`):** Not implemented (`AnalyticsPage.jsx` and `DashboardPage.jsx` capsule chart use local mock data).
- **Financial / RTO Ledger API (`/api/v1/financial/*`):** Not implemented (`FinancialIntelligencePage.jsx` uses local `useOrdexaStore`).
- **NDR Exception Recovery API (`/api/v1/ndr/*`):** Not implemented (`NdrRecoveryPage.jsx` uses local `useOrdexaStore`).
- **Merchant Automation / Notification Preferences API:** Not implemented (`SettingsPage.jsx` toggles are local-only).
