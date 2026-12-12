# ORDEXA — End-to-End Intelligence Pipeline Architecture

## 1. Complete Connected Data Flow

```text
WhatsApp Screenshot / Manual / CSV / Store Adapter
        │
        ▼
OCR Microservice (ocr-service, port 8091) -> OcrProcessingService (com.ordexa.ocr)
        │  Extracted regions, bounding boxes, confidence, reading order
        ▼
ConversationReconstructionService (com.ordexa.ai)
        │  Chronological messages + speaker hints (UNKNOWN when ambiguous)
        ▼
ConversationContextBuilder (strictly merchant-scoped)
        │  Matched customer, verified addresses, active orders, merchant policies
        ▼
Qwen3-VL-2B-Instruct (ai-service, port 8092, nf4_4bit)
        │  Multi-intent, chronological modifications, contradictions, JSON
        ▼
AiOutputValidationService (ACCEPTED / ACCEPTED_WITH_WARNINGS / NEEDS_REVIEW / REJECTED / FAILED)
        │  Confidence, enum, message ownership, seller-only guard
        ▼
OrderDraft + CanonicalValidationOrchestrator (V10)
        │  Customer, Address, Product, Order, Payment, Duplicate, Cross-Field
        ▼
Merchant Review & Approval -> CanonicalOrderIngestionService
        │  Persists Customer, Order, OrderItems, OrderAddresses, BehaviouralEvents
        ├──────────────────────────────────────────────────────┐
        ▼                                                      ▼
CustomerIntelligenceService                        RtoRiskAssessmentService (V11)
        │                                          4-Pillar Score (0–100) -> HIGH (55+) / MEDIUM (25–54) / LOW (0–24)
        │                                                      │
        └──────────────────────────────────────────────────────▼
                                                   NBIE (InterventionEngineService + WhatsAppRescueService)
                                                               │
                                                               ▼
                                                   CourierEventNormalizationService -> RescueAnalyticsService
```
