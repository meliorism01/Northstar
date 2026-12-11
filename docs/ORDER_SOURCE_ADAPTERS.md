# ORDEXA — Order Source Adapters

## 1. Shared Adapter Contract

All channel adapters implement `com.ordexa.intake.adapter.OrderSourceAdapter<T>`:

```java
public interface OrderSourceAdapter<T> {
    OrderSource supportedSource();
    boolean supports(OrderSource source);
    AdapterParseResult parse(AdapterContext context, T sourcePayload);
}
```

Adapters **only** parse channel-specific payloads into `RawSourceOrderInput` while preserving source identifiers, payload references, and event IDs. Adapters never perform Customer Graph updates or RTO risk scoring directly; all adapters hand off to `OrderNormalizationService` -> `OrderValidationEngine` -> `OrderDeduplicationService` -> `CanonicalOrderIngestionService` (or `OrderDraftService` for drafts).

---

## 2. Registered Source Adapters

| Adapter Class | `OrderSource` | Input Type | Notes |
|---|---|---|---|
| `ManualOrderAdapter` | `MANUAL` | `ManualOrderIntakeRequest` | Supports existing customer selection, new customer creation, structured address + landmark, multi-item/custom items, and `saveAsDraft` flag |
| `CsvOrderAdapter` | `CSV` | `CsvMappedOrderGroup` | Aggregates multi-row CSV items sharing an Order ID into one multi-item canonical candidate |
| `WhatsAppScreenshotAdapter` | `WHATSAPP_SCREENSHOT` | `OrderDraft` | Converts merchant-reviewed `OrderDraft` JSON structures into `RawSourceOrderInput` upon approval |
| `ShopifyOrderAdapter` | `SHOPIFY` | `JsonNode` | Dual-mode parser supporting both Shopify REST webhook JSON (`orders/create`, `orders/updated`) and Shopify Admin GraphQL `2025-01` `Order` nodes |
| `WooCommerceOrderAdapter` | `WOOCOMMERCE` | `JsonNode` | Maps WooCommerce REST `wc/v3/orders` and webhook payloads (including guest checkout `customer_id = 0` and billing-fallback shipping addresses) |
| `FutureMarketplaceAdapter` | `INSTAGRAM`, `WHATSAPP_BUSINESS`, `AMAZON`, `FLIPKART`, `MARKETPLACE_OTHER` | `JsonNode` | Registered extension boundary returning structured `CONNECTOR_COMING_SOON` status until external platform API credentials/permissions are enabled |

`OrderSourceAdapterRegistry` injects all `OrderSourceAdapter<?>` beans for runtime lookup by `OrderSource`.
