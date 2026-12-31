# NORTHSTAR — Frontend Functional Test Report

**Verification Date:** 2026-12-31  
**Build Tool:** Vite `v6.4.6` (`npm run build` -> `2403` modules, `38.14s`, exit code `0`)  
**Live Dev Server:** `http://127.0.0.1:5173/` returned `HTTP 200`

---

## 1. Browser Verification Status

- **Interactive Chrome DevTools Testing:** **BLOCKED** — `chrome_devtools` MCP failed with `ENOENT` on `DevToolsActivePort` (Chrome remote debugging is not enabled on the host).
- **Static + Build + API Connectivity Verification:** **VERIFIED** via `vite build`, `src/App.jsx` route inspection, and live backend API verification.

---

## 2. Route & Data Connectivity Classification

| Route | Component | Data Source | Classification |
|---|---|---|---|
| `/login`, `/register`, `/workspaces` | `LoginPage`, `RegisterPage`, `WorkspaceSelectPage` | Live `authApi.js` | **VERIFIED (API)** / **BLOCKED (Browser UI)** |
| `/app/calling` | `CallingIntelligencePage.jsx` | Live `callingApi.js` (`/calling/sessions`, `/actions`, `/configuration`) | **VERIFIED (API + Build)** / **BLOCKED (Browser UI)** |
| `/dev/voice-lab` | `VoiceLabPage.jsx` (`ADMIN` role) | Live `voiceLabApi.js` + `livekit-client` | **VERIFIED (API + Build)** / **BLOCKED (Browser UI)** |
| `/app/orders`, `/app/intake` | `OrdersPage.jsx`, `OrderIntakePage.jsx` | Live `ordersApi.js`, `intakeApi.js` | **VERIFIED (API + Build)** / **BLOCKED (Browser UI)** |
| `/app/graph`, `/app/rescue`, `/app/interventions` | `CustomerGraphPage`, `RescueCentrePage`, `InterventionsPage` | Live `intelligenceApi.js`, `riskNbieApi.js` | **VERIFIED (API + Build)** / **BLOCKED (Browser UI)** |
| `/app/integrations` | `IntegrationsPage.jsx` | Live `integrationsApi.js` | **PARTIALLY VERIFIED** (live store creds unavailable) |
| `/app/dashboard` | `DashboardPage.jsx` | Hybrid: live KPIs + hardcoded `capsuleSeries` & `useOrdexaStore` NDR/activity | **PARTIALLY VERIFIED (Hybrid Mock)** |
| `/app/settings` | `SettingsPage.jsx` | Hybrid: live `workspaceApi.js` + local `useOrdexaStore` rules/prefs | **PARTIALLY VERIFIED (Hybrid Mock)** |
| `/app/analytics`, `/app/financial`, `/app/ndr` | `AnalyticsPage`, `FinancialIntelligencePage`, `NdrRecoveryPage` | 100% local `useOrdexaStore` mock arrays | **PARTIALLY VERIFIED (Mock Data Only)** |
