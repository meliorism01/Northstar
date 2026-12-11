# ORDEXA — Shopify Integration Guide

## 1. Capabilities Implemented

- **Store Connection Management (`store_connections`):** Merchant-scoped `.myshopify.com` domain validation, connection status (`OAUTH_PENDING`, `CONNECTED`, `DISCONNECTED`, `ERROR`), webhook health (`UNVERIFIED`, `HEALTHY`, `DEGRADED`), last sync/webhook timestamps, and synced order counter.
- **Zero-Plaintext Encrypted Vault:** Access tokens and webhook HMAC secrets are encrypted at rest with `AES-256-GCM` (`CredentialEncryptionService`) and are never returned in API responses.
- **OAuth 2.0 Flow:**
  - `GET /api/v1/integrations/shopify/connect?shopDomain=brand.myshopify.com` generates a 24-byte cryptographic `oauth_state_nonce` with a 15-minute expiry and builds the official Shopify `/admin/oauth/authorize` URL when `SHOPIFY_CLIENT_ID` is configured.
  - `GET /api/v1/integrations/shopify/callback` verifies the state nonce, expiry, shop domain, and query `hmac` signature (constant-time `HmacSHA256`), exchanges `code` for an Admin access token, encrypts credentials, and marks the store `CONNECTED`.
- **Custom App Direct Connection:**
  - `POST /api/v1/integrations/shopify/connect-custom` allows connecting a Shopify Custom App using an Admin API token (`shpat_...`) and Webhook signing secret without Partner App Store publication.
- **HMAC-Verified Webhooks (`POST /api/v1/integrations/shopify/webhooks/orders`):**
  - Verifies `X-Shopify-Hmac-Sha256` Base64 `HMAC-SHA256` over the exact raw request bytes (`byte[]`).
  - Supports `orders/create`, `orders/updated`, `orders/cancelled`, `fulfillments/create`, and `fulfillments/update`.
  - Records every delivery in `intake_webhook_events` (`platform + store_connection_id + webhook_event_id`) to prevent duplicate processing (`DUPLICATE_IGNORED`).
  - Protects against out-of-order webhook deliveries by comparing `updated_at` against the newest processed `external_updated_at` (`OUT_OF_ORDER_IGNORED`).
  - Archives raw webhook payloads in private merchant storage (`IntakeObjectStorageService`).
- **GraphQL Admin API Synchronization (`POST /api/v1/integrations/shopify/sync`):**
  - `ShopifyGraphQlClient` targets configurable official GraphQL API version `2025-01` (`/admin/api/2025-01/graphql.json`) using cursor pagination (`orders(first, after)`).

## 2. Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `SHOPIFY_API_VERSION` | `2025-01` | Shopify Admin GraphQL API version |
| `SHOPIFY_CLIENT_ID` | *(empty)* | Shopify Partner App Client ID (for public OAuth 2.0 flow) |
| `SHOPIFY_CLIENT_SECRET` | *(empty)* | Shopify Partner App Client Secret |
| `SHOPIFY_SCOPES` | `read_orders,read_customers,read_products,read_fulfillments` | Requested OAuth scopes |
| `SHOPIFY_REDIRECT_URI` | `http://localhost:8080/api/v1/integrations/shopify/callback` | OAuth callback URL |
| `STORE_CREDENTIAL_ENCRYPTION_KEY` | *(falls back to JWT secret key derivation in dev)* | 32+ byte key for AES-256-GCM token encryption |
