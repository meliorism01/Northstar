# ORDEXA — AI Model Integration Contract (Phase 3 Readiness)

## 1. Plug-and-Play Architecture

All AI dependencies are isolated behind four Spring-managed interfaces in `com.ordexa.intake.ai` using versioned schema `EXTRACTION_SCHEMA_V1`.

In Phase 2, `DevelopmentStubAiExtractionProviders` registers `@ConditionalOnMissingBean` fallback beans (`providerId = "DEV_STUB_NON_AI"`, `isDevelopmentStub() = true`). Registering real provider beans in Phase 3 automatically overrides the stubs with **zero changes** to `WhatsAppScreenshotIntakeService`, `OrderDraftService`, `CanonicalOrderIngestionService`, Flyway tables, or React UI components.

---

## 2. The Four Provider Contracts

### 1. `OcrProvider` (`com.ordexa.intake.ai.OcrProvider`)
- **Target Models:** PaddleOCR, Google Cloud Vision OCR
- **Input (`OcrScreenshotInput`):** `merchantId`, `conversationId`, `screenshotId`, `sequenceIndex`, `storageBucket`, `storageObjectKey`, `originalFilename`, `mimeType`, `fileSizeBytes`
- **Output (`OcrExtractionResult`):** `schemaVersion`, `providerId`, `stubImplementation`, `screenshotId`, `extractedText`, `List<OcrTextBlock>` (`blockIndex`, `text`, `BoundingBox{x,y,width,height}`, `confidence`), `overallConfidence`

### 2. `ConversationExtractionProvider` (`com.ordexa.intake.ai.ConversationExtractionProvider`)
- **Target Models:** Gemini 2.0/2.5 Flash Multimodal, Vertex AI Gemini
- **Input (`ConversationExtractionInput`):** `merchantId`, `conversationId`, `conversationLabel`, `customerHintName`, `customerHintPhone`, `screenshotIds`, `List<OcrExtractionResult>`
- **Output (`ConversationExtractionResult`):** ordered `List<ExtractedConversationMessage>` (`BUYER | SELLER | UNKNOWN`), `identifiedCustomerName`, `identifiedCustomerPhone`, `orderIntent`, `List<ExtractedProductMention>`, `addressSummary`, `landmarkSummary`, `customerInstructions`, `paymentPreference`

### 3. `IntentClassificationProvider` (`com.ordexa.intake.ai.IntentClassificationProvider`)
- **Supported `ConversationIntent` Enum Values:**
  - `ORDER_INTENT`
  - `PRODUCT_SELECTION`
  - `QUANTITY_UPDATE`
  - `VARIANT_UPDATE`
  - `ADDRESS_UPDATE`
  - `PAYMENT_PREFERENCE`
  - `ORDER_CONFIRMATION`
  - `CANCELLATION_INTENT`
  - `ORDER_STATUS_QUERY`
  - `OTHER`
- **Output (`IntentClassificationResult`):** `primaryIntent`, `confidence`, `detectedIntents`

### 4. `OrderExtractionProvider` (`com.ordexa.intake.ai.OrderExtractionProvider`)
- **Input (`OrderExtractionInput`):** `merchantId`, `conversationId`, `importJobId`, `screenshotIds`, `ConversationExtractionResult`, `IntentClassificationResult`
- **Output (`StructuredOrderExtractionResult`):**
  - `rawOrderCandidate` (`RawSourceOrderInput` — feeds directly into `OrderNormalizationService`!)
  - `fieldProvenance` (`Map<String, FieldProvenanceMetadata>` with `origin`, `providerId`, `stub`, `confidence`, `sourceScreenshotId`, `note`)
  - `missingFields`
  - `validationWarnings`
  - `sourceScreenshotReferences`
