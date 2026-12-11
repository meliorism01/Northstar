# ORDEXA — Unified Order Intake Architecture (Phase 2)

## 1. Architectural Principle

Every incoming order — whether originating from **Shopify**, **WooCommerce**, **CSV uploads**, **Manual entry**, **WhatsApp chat screenshots**, or future social/marketplace connectors — enters **one standardized canonical order-processing pipeline**.

ORDEXA maintains **one** Customer Intelligence Graph, **one** Four-Pillar RTO Risk Scoring Engine, **one** Next-Best-Intervention Engine (NBIE), and **one** Canonical Order Store (`orders`, `order_items`, `order_addresses`).

---

## 2. End-to-End Ingestion Flow

```text
ORDER SOURCES
  ├── Shopify (OAuth 2.0 / Custom App + HMAC Webhooks + GraphQL 2025-01)
  ├── WooCommerce (Encrypted REST wc/v3 + X-WC-Webhook-Signature Webhooks)
  ├── CSV Batch Upload (Streaming Header Detection + Reusable Column Mapping Profiles)
  ├── Manual Order Entry (Existing/New Customer + Structured Address + Save-as-Draft)
  ├── WhatsApp Chat Screenshots (Private Storage + OCR/LLM Contract Stubs)
  └── Future Marketplace Connectors (Instagram, WhatsApp Business, Amazon, Flipkart)
               │
               ▼
       SOURCE ADAPTERS (OrderSourceAdapter<T>)
               │
               ▼
    NORMALIZATION ENGINE (OrderNormalizationService)
               │
               ▼
     10-VALIDATOR ENGINE (OrderValidationEngine: VALID | INVALID | MISSING | NEEDS_REVIEW | UNKNOWN)
               │
               ├───────► [WhatsApp Screenshots / Manual Drafts]
               │                 ▼
               │         ORDER DRAFT SYSTEM (intake_order_drafts)
               │                 ▼
               │         MERCHANT REVIEW & APPROVAL (PATCH / POST approve / POST reject)
               │                 │
               ◄─────────────────┘
               ▼
    DEDUPLICATION ENGINE (OrderDeduplicationService + DB Uniqueness Constraints)
               │
               ▼
     CANONICAL ORDER STORE (CanonicalOrderIngestionService)
      ├── orders + order_items + order_addresses + order_status_history
      ├── Customer Intelligence Graph (CustomerService + CustomerBehaviouralEvent)
      └── Four-Pillar RTO Assessment (RtoRiskScoringService — non-blocking, no auto-calling)
```

---

## 3. Core Backend Packages

| Package | Responsibility |
|---|---|
| `com.ordexa.order.entity` | Extended `Order`, `OrderItem`, `OrderSource`, `FulfillmentStatus`, `OrderAddress`, `OrderAddressType`, `AddressCompletenessStatus` |
| `com.ordexa.customer.entity` | Extended `Customer` (`externalCustomerId`, `acquisitionSource`) |
| `com.ordexa.store.*` | `StoreConnection`, `StorePlatform`, `StoreConnectionStatus`, `WebhookHealthStatus`, and AES-256-GCM `CredentialEncryptionService` |
| `com.ordexa.intake.canonical` | `CanonicalOrderModels` (`RawSourceOrderInput` -> `CanonicalOrderCandidate`) |
| `com.ordexa.intake.adapter` | `OrderSourceAdapter`, `ManualOrderAdapter`, `CsvOrderAdapter`, `WhatsAppScreenshotAdapter`, `ShopifyOrderAdapter`, `WooCommerceOrderAdapter`, `FutureMarketplaceAdapter`, `OrderSourceAdapterRegistry` |
| `com.ordexa.intake.normalization` | `OrderNormalizationService` |
| `com.ordexa.intake.validation` | `OrderValidationEngine` (10 deterministic validators) |
| `com.ordexa.intake.dedup` | `OrderDeduplicationService` |
| `com.ordexa.intake.ai` | `OcrProvider`, `ConversationExtractionProvider`, `IntentClassificationProvider`, `OrderExtractionProvider`, and `DevelopmentStubAiExtractionProviders` |
| `com.ordexa.intake.storage` | `IntakeObjectStorageService` & `SupabaseAndLocalPrivateStorageService` |
| `com.ordexa.intake.job` | `IntakeBackgroundJobExecutor` |
| `com.ordexa.intake.service` | `CanonicalOrderIngestionService`, `ManualOrderIntakeService`, `CsvIntakeService`, `WhatsAppScreenshotIntakeService`, `OrderDraftService`, `IntakeOverviewService` |
| `com.ordexa.integration.shopify` | `ShopifyGraphQlClient`, `ShopifyIntegrationService` |
| `com.ordexa.integration.woocommerce` | `WooCommerceRestClient`, `WooCommerceIntegrationService` |

---

## 4. Safety & Authority Boundaries

1. **No Fabricated Payment Modes:** Unknown or blank payment mode normalizes to `CanonicalPaymentMode.UNKNOWN` and is **never** silently assumed to be `COD`.
2. **No Premature RTO Scoring or Auto-Calling:** `OrderDraft` records are never scored by `RtoRiskScoringService` until reviewed and approved by a merchant operator. Approved/ingested canonical orders run `RtoRiskScoringService.assessOrder(...)` observably without triggering automated PSTN/WhatsApp/SMS calls (`CALLING_PROVIDER=SANDBOX`, `CALLING_DISPATCH_MODE=DRY_RUN`).
3. **Zero-Plaintext Store Credentials:** Store tokens, consumer keys/secrets, and webhook secrets are encrypted via `AES-256-GCM` (`CredentialEncryptionService`) and omitted from all DTOs and logs.
4. **Private Screenshot Storage:** WhatsApp screenshots are stored outside PostgreSQL in private merchant-scoped object paths (`merchants/{merchantId}/whatsapp-screenshots/...`) and streamed only via short-lived HMAC-signed URLs.
5. **Strict Multi-Tenant Isolation:** Every entity carries `merchant_id`, and every query/mutation derives `merchantId` from the authenticated `TenantContextHolder` principal (or verified store webhook HMAC).
