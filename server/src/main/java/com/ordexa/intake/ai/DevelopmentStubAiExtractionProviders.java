package com.ordexa.intake.ai;

import com.ordexa.intake.canonical.CanonicalOrderModels.RawAddressInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawCustomerInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawOrderItemInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawSourceOrderInput;
import com.ordexa.intake.model.IntakeEnums.ConversationIntent;
import com.ordexa.intake.model.IntakeEnums.MessageSenderRole;
import com.ordexa.order.entity.OrderSource;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Explicit non-AI development stub implementations for Phase 2 (Unified Order Intake Foundation).
 *
 * Clearly identifies every artifact with {@code providerId = "DEV_STUB_NON_AI"} and
 * {@code stubImplementation = true}. Never fabricates live AI extraction confidence;
 * populates only merchant-supplied hints (if any) and leaves unconfirmed fields missing
 * so the draft enters {@code REVIEW_REQUIRED} for merchant completion and approval.
 *
 * Future Phase 3 providers (PaddleOCR, Google Cloud Vision, Gemini Flash) replace these
 * beans simply by registering concrete beans implementing the 4 contracts.
 */
@Configuration
public class DevelopmentStubAiExtractionProviders {

    public static final String STUB_PROVIDER_ID = "DEV_STUB_NON_AI";

    @Bean
    @ConditionalOnMissingBean(OcrProvider.class)
    public OcrProvider developmentStubOcrProvider() {
        return new OcrProvider() {
            @Override
            public String providerId() {
                return STUB_PROVIDER_ID;
            }

            @Override
            public boolean isDevelopmentStub() {
                return true;
            }

            @Override
            public OcrExtractionResult extractText(OcrScreenshotInput input) {
                String placeholderText = "[DEV_STUB_NON_AI] Screenshot #" + input.sequenceIndex()
                        + " (" + input.originalFilename() + ") stored securely. Real OCR model deferred to AI integration phase.";
                OcrTextBlock block = new OcrTextBlock(
                        0,
                        placeholderText,
                        new BoundingBox(0, 0, 0, 0),
                        0.0);
                return new OcrExtractionResult(
                        OrderExtractionProvider.SCHEMA_VERSION,
                        STUB_PROVIDER_ID,
                        true,
                        input.screenshotId(),
                        placeholderText,
                        List.of(block),
                        0.0);
            }
        };
    }

    @Bean
    @ConditionalOnMissingBean(IntentClassificationProvider.class)
    public IntentClassificationProvider developmentStubIntentClassificationProvider() {
        return new IntentClassificationProvider() {
            @Override
            public String providerId() {
                return STUB_PROVIDER_ID;
            }

            @Override
            public boolean isDevelopmentStub() {
                return true;
            }

            @Override
            public IntentClassificationResult classifyIntent(IntentClassificationInput input) {
                return new IntentClassificationResult(
                        OrderExtractionProvider.SCHEMA_VERSION,
                        STUB_PROVIDER_ID,
                        true,
                        ConversationIntent.ORDER_INTENT,
                        0.0,
                        List.of(ConversationIntent.ORDER_INTENT));
            }
        };
    }

    @Bean
    @ConditionalOnMissingBean(ConversationExtractionProvider.class)
    public ConversationExtractionProvider developmentStubConversationExtractionProvider() {
        return new ConversationExtractionProvider() {
            @Override
            public String providerId() {
                return STUB_PROVIDER_ID;
            }

            @Override
            public boolean isDevelopmentStub() {
                return true;
            }

            @Override
            public ConversationExtractionResult extractConversation(ConversationExtractionInput input) {
                List<ExtractedConversationMessage> messages = new ArrayList<>();
                int seq = 1;
                for (OcrProvider.OcrExtractionResult ocr : input.ocrResults()) {
                    messages.add(new ExtractedConversationMessage(
                            ocr.screenshotId(),
                            seq++,
                            MessageSenderRole.UNKNOWN,
                            ocr.extractedText(),
                            ConversationIntent.ORDER_INTENT,
                            0.0));
                }
                return new ConversationExtractionResult(
                        OrderExtractionProvider.SCHEMA_VERSION,
                        STUB_PROVIDER_ID,
                        true,
                        messages,
                        input.customerHintName(),
                        input.customerHintPhone(),
                        ConversationIntent.ORDER_INTENT,
                        List.of(),
                        null,
                        null,
                        null,
                        null);
            }
        };
    }

    @Bean
    @ConditionalOnMissingBean(OrderExtractionProvider.class)
    public OrderExtractionProvider developmentStubOrderExtractionProvider() {
        return new OrderExtractionProvider() {
            @Override
            public String providerId() {
                return STUB_PROVIDER_ID;
            }

            @Override
            public boolean isDevelopmentStub() {
                return true;
            }

            @Override
            public StructuredOrderExtractionResult extractStructuredOrder(OrderExtractionInput input) {
                UUID primaryScreenshot = input.screenshotIds().isEmpty() ? null : input.screenshotIds().get(0);
                var conv = input.conversationResult();

                Map<String, FieldProvenanceMetadata> provenance = new LinkedHashMap<>();
                if (conv.identifiedCustomerName() != null && !conv.identifiedCustomerName().isBlank()) {
                    provenance.put("customer.fullName", new FieldProvenanceMetadata(
                            "UPLOAD_HINT", STUB_PROVIDER_ID, true, 0.5, primaryScreenshot,
                            "Seeded from merchant upload hint; requires verification"));
                } else {
                    provenance.put("customer.fullName", new FieldProvenanceMetadata(
                            "DEV_STUB_PENDING_AI", STUB_PROVIDER_ID, true, 0.0, primaryScreenshot,
                            "Awaiting OCR/LLM provider or manual merchant entry"));
                }

                if (conv.identifiedCustomerPhone() != null && !conv.identifiedCustomerPhone().isBlank()) {
                    provenance.put("customer.phone", new FieldProvenanceMetadata(
                            "UPLOAD_HINT", STUB_PROVIDER_ID, true, 0.5, primaryScreenshot,
                            "Seeded from merchant upload hint; requires verification"));
                } else {
                    provenance.put("customer.phone", new FieldProvenanceMetadata(
                            "DEV_STUB_PENDING_AI", STUB_PROVIDER_ID, true, 0.0, primaryScreenshot,
                            "Awaiting OCR/LLM provider or manual merchant entry"));
                }

                provenance.put("payment.paymentMode", new FieldProvenanceMetadata(
                        "DEV_STUB_PENDING_AI", STUB_PROVIDER_ID, true, 0.0, primaryScreenshot,
                        "Payment mode intentionally left UNKNOWN until confirmed (never assumed COD)"));
                provenance.put("shippingAddress", new FieldProvenanceMetadata(
                        "DEV_STUB_PENDING_AI", STUB_PROVIDER_ID, true, 0.0, primaryScreenshot,
                        "Awaiting address extraction or merchant entry"));
                provenance.put("items", new FieldProvenanceMetadata(
                        "DEV_STUB_PENDING_AI", STUB_PROVIDER_ID, true, 0.0, primaryScreenshot,
                        "Awaiting line-item extraction or merchant entry"));

                RawCustomerInput customer = new RawCustomerInput(
                        null,
                        null,
                        conv.identifiedCustomerName(),
                        conv.identifiedCustomerPhone(),
                        null);

                RawAddressInput shipping = new RawAddressInput(
                        conv.addressSummary(), null, conv.addressSummary(), null, null,
                        conv.landmarkSummary(), null, null, null, "India");

                List<RawOrderItemInput> items = new ArrayList<>();
                for (var pm : conv.products()) {
                    items.add(new RawOrderItemInput(
                            null,
                            pm.productName(),
                            null,
                            pm.quantity() != null ? pm.quantity().toString() : "1",
                            pm.mentionedPrice(),
                            null,
                            pm.variant(),
                            pm.size(),
                            pm.color(),
                            null));
                }

                RawSourceOrderInput raw = new RawSourceOrderInput(
                        input.merchantId(),
                        OrderSource.WHATSAPP_SCREENSHOT,
                        null,
                        input.importJobId(),
                        "WA-CONV-" + input.conversationId(),
                        null,
                        null,
                        "WA_EXTRACT_" + input.conversationId(),
                        "whatsapp-conversation:" + input.conversationId(),
                        null,
                        "INR",
                        conv.paymentPreference(), // null -> normalized to CanonicalPaymentMode.UNKNOWN
                        null,
                        "UNFULFILLED",
                        "CREATED",
                        null,
                        null,
                        null,
                        null,
                        null,
                        customer,
                        shipping,
                        null,
                        items,
                        "Staged from WhatsApp screenshot conversation (" + input.screenshotIds().size() + " screenshot(s))",
                        conv.customerInstructions(),
                        Map.of("stubProvider", true, "schemaVersion", SCHEMA_VERSION));

                List<String> missing = new ArrayList<>();
                if (conv.identifiedCustomerName() == null || conv.identifiedCustomerName().isBlank()) missing.add("customer.fullName");
                if (conv.identifiedCustomerPhone() == null || conv.identifiedCustomerPhone().isBlank()) missing.add("customer.phone");
                if (items.isEmpty()) missing.add("items");
                missing.add("shippingAddress.addressLine1");
                missing.add("shippingAddress.pincode");
                missing.add("payment.paymentMode");

                List<String> warnings = List.of(
                        "Development stub active (DEV_STUB_NON_AI): OCR & multimodal LLM extraction deferred to Phase 3. Review and complete fields before approving.");

                return new StructuredOrderExtractionResult(
                        SCHEMA_VERSION,
                        STUB_PROVIDER_ID,
                        true,
                        raw,
                        provenance,
                        missing,
                        warnings,
                        List.copyOf(input.screenshotIds()));
            }
        };
    }
}
