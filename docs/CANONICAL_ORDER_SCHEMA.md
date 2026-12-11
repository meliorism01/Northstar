# ORDEXA — Canonical Order Schema Reference

## 1. Overview

Flyway migration `V7__unified_order_intake_foundation.sql` additively extends the existing `orders`, `order_items`, and `customers` tables and introduces normalized tables for structured addresses, encrypted store connections, import jobs, mapping profiles, webhook event ledgers, WhatsApp conversations/screenshots/messages, and `OrderDraft` staging.

All changes validate cleanly under Hibernate `ddl-auto=validate` on both Supabase PostgreSQL 17 and H2 PostgreSQL-compatibility test mode.

---

## 2. Canonical Relational Tables

### A. `orders` (Extended Additively)
- **Core Identity & Tenant:** `id (UUID PK)`, `merchant_id (UUID FK -> merchants)`, `order_number (VARCHAR)`, `customer_id (UUID FK -> customers)`
- **Source Traceability:**
  - `source`: `MANUAL | SHOPIFY | WOOCOMMERCE | CSV | WHATSAPP_SCREENSHOT | WHATSAPP_BUSINESS | INSTAGRAM | AMAZON | FLIPKART | MARKETPLACE_OTHER`
  - `store_connection_id (UUID FK -> store_connections, nullable)`
  - `import_job_id (UUID FK -> intake_import_jobs, nullable)`
  - `external_order_id (VARCHAR(128))`
  - `external_order_number (VARCHAR(128))`
  - `source_event_id (VARCHAR(160))`
  - `source_payload_ref (VARCHAR(512))`
  - `source_created_at (TIMESTAMPTZ)`
  - `received_at (TIMESTAMPTZ)`
  - `deduplication_key (VARCHAR(255))`
- **Financials:** `currency (CHAR(3))`, `subtotal`, `discount`, `shipping_fee`, `tax_amount`, `total_amount`
- **Payment vs Fulfillment vs Lifecycle (Strictly Separated):**
  - `payment_method`: `COD | PREPAID | UPI | CARD | NETBANKING` (during normalization/draft review: `CanonicalPaymentMode` also includes `UNKNOWN`)
  - `payment_status`: `PENDING | PAID | FAILED | REFUNDED`
  - `fulfillment_status`: `UNFULFILLED | PARTIALLY_FULFILLED | FULFILLED | RESTOCKED`
  - `order_status`: `CREATED | CONFIRMED | PROCESSING | SHIPPED | DELIVERED | CANCELLED`
- **Addresses & Notes:** `shipping_address`, `billing_address`, `notes`, `customer_instructions`

### B. `order_addresses` (Structured Shipping & Billing Addresses)
- `id`, `merchant_id`, `order_id (FK -> orders ON DELETE CASCADE)`
- `address_type`: `SHIPPING | BILLING`
- `house_flat_number`, `address_line1`, `address_line2`, `locality`, `landmark`, `city`, `state`, `pincode`, `country`
- `completeness_status`: `COMPLETE | PARTIAL | INCOMPLETE`

### C. `order_items` (Extended Additively)
- `id`, `merchant_id`, `order_id`, `product_name`, `external_product_id`, `sku`, `quantity`, `unit_price`, `discount`, `variant_title`, `size`, `color`, `line_total`

### D. `customers` (Extended Additively)
- `id`, `merchant_id`, `full_name`, `phone_number`, `email`, `external_customer_id`, `acquisition_source`, `total_orders`, `total_spent`, `first_order_at`, `last_order_at`
- Unique constraint `(merchant_id, phone_number)` enables unified Customer Intelligence across multiple Shopify/WooCommerce stores owned by the same merchant while prohibiting cross-merchant merges.

### E. Intake & Integration Support Tables (`V7`)
- `store_connections`: Merchant-to-store bindings, encrypted credentials (`v1:<iv>:<ciphertext>`), scopes, API version, OAuth state nonce/expiry, sync count, webhook health.
- `intake_import_mapping_profiles`: Reusable merchant CSV column mapping profiles.
- `intake_import_jobs`: Tracked CSV, WhatsApp, Shopify, and WooCommerce batch jobs with row counts and JSONB `error_report`.
- `intake_webhook_events`: Unique `(platform, store_connection_id, webhook_event_id)` ledger with signature verification status, private payload storage key, and `external_updated_at` out-of-order guard.
- `whatsapp_conversations`, `whatsapp_conversation_screenshots`, `whatsapp_conversation_messages`: Grouped multi-screenshot conversations with SHA-256 duplicate prevention and extracted message sequences.
- `intake_order_drafts`: Staged drafts with JSONB `customer_data`, `shipping_address_data`, `items_data`, `financial_data`, `field_provenance`, `missing_fields`, `validation_issues`, and reviewer audit trail.

---

## 3. Canonical Normalization & 10-Validator Rules

| Validator | Validation States Returned | Key Rule |
|---|---|---|
| `MerchantOwnershipValidator` | `VALID`, `INVALID` | Verifies candidate `merchantId` matches active authenticated tenant |
| `SourceIdentifierValidator` | `VALID`, `MISSING`, `INVALID` | External store sources require valid merchant-owned `storeConnectionId` and `externalOrderId` |
| `PhoneNumberValidator` | `VALID`, `MISSING`, `INVALID` | Normalizes `+91` / `0` prefixes to 10-digit Indian mobile (`^[6-9][0-9]{9}$`) |
| `IndianPincodeValidator` | `VALID`, `MISSING`, `INVALID` | Validates syntactic 6-digit Indian PIN (`^[1-9][0-9]{5}$`); never conflated with physical address verification |
| `AddressValidator` | `VALID`, `MISSING`, `NEEDS_REVIEW` | Evaluates street, city, state, PIN, and landmark presence (`COMPLETE` vs `PARTIAL` vs `INCOMPLETE`) |
| `ProductValidator` | `VALID`, `MISSING` | Requires at least one line item with non-blank `productName` |
| `QuantityValidator` | `VALID`, `INVALID` | Requires positive integer quantity (`>= 1`) per item |
| `PriceValidator` | `VALID`, `MISSING`, `INVALID` | Rejects negative unit prices, discounts, shipping fees, or totals |
| `PaymentModeValidator` | `VALID`, `UNKNOWN` | Blocks canonical order creation when `CanonicalPaymentMode == UNKNOWN` |
| `CurrencyValidator` | `VALID`, `INVALID` | Validates 3-letter ISO-4217 currency code (defaults to `INR` when omitted) |
