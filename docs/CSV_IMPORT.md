# ORDEXA — CSV Order Import System

## 1. Workflow Lifecycle

1. **Upload (`POST /api/v1/intake/csv/upload`):**
   - Stores raw CSV bytes in private merchant-scoped object storage (`IntakeObjectStorageService`).
   - Streams header row (stripping UTF-8 BOM if present) and up to 8 sample rows without loading large files blindly into memory.
   - Auto-suggests column mappings for common Indian e-commerce formats (Shiprocket, Shopify exports, custom D2C spreadsheets) or applies the merchant's default saved `ImportMappingProfile`.
   - Creates an `ImportJob` (`intake_import_jobs`) in `READY_TO_PROCESS` state.
2. **Column Mapping & Reusable Profiles (`POST /api/v1/intake/csv/{jobId}/mapping`, `GET/POST /api/v1/intake/csv/profiles`):**
   - Maps arbitrary CSV headers (e.g., `customer_mobile`, `delivery_pincode`, `payment_type`) to 31 typed canonical fields (`customer.phone`, `shippingAddress.pincode`, `payment.mode`, etc.).
   - Validates that essential mappings (`customer.phone` and `item.productName`) are present.
   - Optionally saves or updates a named reusable `ImportMappingProfile` per merchant.
3. **Normalized Preview (`GET /api/v1/intake/csv/{jobId}/preview`):**
   - Groups multi-row orders sharing an `order.orderNumber` / `order.externalOrderId`.
   - Runs `CsvOrderAdapter` -> `OrderNormalizationService` -> `OrderValidationEngine` -> `OrderDeduplicationService`.
   - Returns valid, invalid, and duplicate counts plus row-by-row 5-state validation diagnostics.
4. **Batch Processing & Error Report (`POST /api/v1/intake/csv/{jobId}/process`, `GET /api/v1/intake/csv/{jobId}/errors`):**
   - Executes via `IntakeBackgroundJobExecutor`, persisting valid non-duplicate orders into the Canonical Order Store and recording structured `{row, groupKey, code, message}` entries for invalid or duplicate rows.

## 2. Deduplication Rules for CSV

- If an explicit `externalOrderId` or `orderNumber` is mapped, deduplication enforces merchant-scoped uniqueness (`CSV:ORDNUM:<ORDER_NUMBER>` / `uq_orders_merchant_order_number`).
- If no order number column is present in the CSV, deduplication hashes `CSVFILE:<merchantId>:<fileSha256>:ROW:<lineNum>` so retrying or re-uploading the same file cannot duplicate rows, while legitimate repeat orders in a new batch for an existing customer phone number are permitted.
