# ORDEXA — Unified Order Intake API Reference

All merchant-facing endpoints require a valid JWT `Authorization: Bearer <accessToken>` with an active selected merchant workspace (`TenantContextHolder`). Webhook and signed-screenshot endpoints enforce cryptographic HMAC signature verification.

---

## 1. Unified Order Intake (`/api/v1/intake`)

| Method | Path | Min Role | Description |
|---|---|---|---|
| `GET` | `/api/v1/intake/overview` | `VIEWER` | Total orders, orders by source, pending/failed imports, drafts awaiting review, connected stores, recent jobs & drafts |
| `GET` | `/api/v1/intake/sources` | `VIEWER` | Catalog of active, foundation-ready, and coming-soon order intake channels |
| `GET` | `/api/v1/intake/jobs` | `VIEWER` | Paginated list of merchant import & sync jobs |
| `GET` | `/api/v1/intake/jobs/{jobId}` | `VIEWER` | Single import job detail & row error report |
| `POST` | `/api/v1/intake/manual` | `OPERATOR` | Create canonical manual order (with RTO assessment) or stage as `OrderDraft` (`saveAsDraft=true`) |

## 2. CSV Import (`/api/v1/intake/csv`)

| Method | Path | Min Role | Description |
|---|---|---|---|
| `POST` | `/api/v1/intake/csv/upload` | `OPERATOR` | Multipart CSV upload (`file`), header detection, auto-suggested canonical mapping, sample rows |
| `GET` | `/api/v1/intake/csv/profiles` | `VIEWER` | List merchant's saved reusable CSV column mapping profiles |
| `POST` | `/api/v1/intake/csv/profiles` | `OPERATOR` | Save or update a reusable CSV column mapping profile |
| `POST` | `/api/v1/intake/csv/{jobId}/mapping` | `OPERATOR` | Apply column-to-canonical-field mapping to an uploaded CSV job |
| `GET` | `/api/v1/intake/csv/{jobId}/preview` | `VIEWER` | Preview normalized orders, 5-state validation diagnostics, and duplicates |
| `POST` | `/api/v1/intake/csv/{jobId}/process` | `OPERATOR` | Execute batch import of valid non-duplicate CSV orders |
| `GET` | `/api/v1/intake/csv/{jobId}/errors` | `VIEWER` | Structured row-level error & duplicate report |

## 3. WhatsApp Screenshots & Order Drafts (`/api/v1/intake/whatsapp`)

| Method | Path | Auth / Min Role | Description |
|---|---|---|---|
| `POST` | `/api/v1/intake/whatsapp/screenshots` | `OPERATOR` | Multipart upload (`files`) of PNG/JPG/JPEG/WEBP screenshots; groups conversation & stages `OrderDraft` |
| `GET` | `/api/v1/intake/whatsapp/screenshots/{screenshotId}/signed-content` | Expiring HMAC `sig` | Streams private screenshot bytes (`Cache-Control: private, no-store`) |
| `GET` | `/api/v1/intake/whatsapp/conversations` | `VIEWER` | Paginated list of merchant WhatsApp screenshot conversations |
| `GET` | `/api/v1/intake/whatsapp/conversations/{id}` | `VIEWER` | Conversation detail, signed screenshot URLs, message sequence, and linked `OrderDraft` |
| `GET` | `/api/v1/intake/whatsapp/drafts` | `VIEWER` | Paginated list of merchant `OrderDraft` records (optional `?status=REVIEW_REQUIRED`) |
| `GET` | `/api/v1/intake/whatsapp/drafts/{id}` | `VIEWER` | Full draft detail with field provenance, confidence, missing fields, and validation issues |
| `PATCH` | `/api/v1/intake/whatsapp/drafts/{id}` | `OPERATOR` | Edit draft fields (marks edited fields `MERCHANT_CONFIRMED`) and re-run canonical validation |
| `POST` | `/api/v1/intake/whatsapp/drafts/{id}/approve` | `OPERATOR` | Approve validated draft -> creates canonical `Order`, associates `Customer`, evaluates RTO |
| `POST` | `/api/v1/intake/whatsapp/drafts/{id}/reject` | `OPERATOR` | Reject draft with audit note without creating a canonical order |

## 4. Storefront Integrations (`/api/v1/integrations`)

| Method | Path | Auth / Min Role | Description |
|---|---|---|---|
| `GET` | `/api/v1/integrations/stores` | `VIEWER` | Connected stores, verified webhook event ledger, and sync job history (zero secrets exposed) |
| `POST` | `/api/v1/integrations/stores/{storeId}/disconnect` | `ADMIN` | Disconnect store and scrub encrypted credentials |
| `GET` | `/api/v1/integrations/shopify/connect` | `ADMIN` | Initiate Shopify OAuth 2.0 with cryptographic `oauth_state_nonce` |
| `POST` | `/api/v1/integrations/shopify/connect-custom` | `ADMIN` | Connect Shopify Custom App with AES-256-GCM encrypted token & webhook secret |
| `GET` | `/api/v1/integrations/shopify/callback` | Shopify OAuth HMAC + Nonce | Complete Shopify OAuth token exchange |
| `POST` | `/api/v1/integrations/shopify/webhooks/orders` | `X-Shopify-Hmac-Sha256` | Process Shopify order & fulfillment webhooks idempotently |
| `GET` | `/api/v1/integrations/shopify/stores` | `VIEWER` | List merchant Shopify store connections |
| `POST` | `/api/v1/integrations/shopify/sync` | `OPERATOR` | Paginated Shopify Admin GraphQL `2025-01` order synchronization |
| `POST` | `/api/v1/integrations/woocommerce/connect` | `ADMIN` | Connect WooCommerce store with AES-256-GCM encrypted REST v3 credentials |
| `POST` | `/api/v1/integrations/woocommerce/webhooks/orders` | `X-WC-Webhook-Signature` | Process WooCommerce order webhooks idempotently |
| `GET` | `/api/v1/integrations/woocommerce/stores` | `VIEWER` | List merchant WooCommerce store connections |
| `POST` | `/api/v1/integrations/woocommerce/sync` | `OPERATOR` | Paginated WooCommerce REST `wc/v3` order synchronization |
