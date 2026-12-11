# ORDEXA — WooCommerce Integration Guide

## 1. Capabilities Implemented

- **Encrypted Store Connection (`POST /api/v1/integrations/woocommerce/connect`):**
  - Validates store domain/URL and stores WooCommerce REST Consumer Key (`ck_...`), Consumer Secret (`cs_...`), and Webhook Secret encrypted with `AES-256-GCM` in `store_connections`.
  - Plaintext secrets are never returned to the frontend.
- **Signature-Verified Webhooks (`POST /api/v1/integrations/woocommerce/webhooks/orders`):**
  - Resolves the connected WooCommerce store via `?storeId=<uuid>` or `X-WC-Webhook-Source`.
  - Verifies `X-WC-Webhook-Signature` (`Base64(HMAC-SHA256(webhookSecret, rawBodyBytes))`) using constant-time comparison; rejects invalid signatures with `401 UNAUTHORIZED`.
  - Deduplicates webhook deliveries via `X-WC-Webhook-Delivery-ID` (or payload SHA-256 fallback) in `intake_webhook_events`.
  - Prevents out-of-order overwrites using `date_modified_gmt`.
  - Routes `order.created` / `order.updated` payloads into `WooCommerceOrderAdapter` -> `OrderNormalizationService` -> `CanonicalOrderIngestionService` (no WooCommerce-specific order tables exist).
- **Paginated REST v3 Synchronization (`POST /api/v1/integrations/woocommerce/sync`):**
  - `WooCommerceRestClient` queries `/wp-json/wc/v3/orders?per_page=...&page=...` over HTTPS Basic Auth and tracks progress in `intake_import_jobs`.
- **Cross-Store Customer Graph Unification:**
  - When the same buyer mobile number places orders on both a merchant's Shopify store and WooCommerce store, `CanonicalOrderIngestionService` resolves the single merchant-scoped `Customer` record (`uq_customers_merchant_phone`), aggregating total orders and RTO history cleanly within that merchant workspace.
