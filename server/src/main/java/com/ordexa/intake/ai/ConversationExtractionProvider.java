package com.ordexa.intake.ai;

import com.ordexa.intake.ai.OcrProvider.OcrExtractionResult;
import com.ordexa.intake.model.IntakeEnums.ConversationIntent;
import com.ordexa.intake.model.IntakeEnums.MessageSenderRole;
import java.util.List;
import java.util.UUID;

/**
 * Provider-independent WhatsApp/Social chat conversation understanding contract
 * (ready for Gemini Flash or other multimodal conversation models).
 */
public interface ConversationExtractionProvider {

    String providerId();

    boolean isDevelopmentStub();

    ConversationExtractionResult extractConversation(ConversationExtractionInput input);

    record ConversationExtractionInput(
            UUID merchantId,
            UUID conversationId,
            String conversationLabel,
            String customerHintName,
            String customerHintPhone,
            List<UUID> screenshotIds,
            List<OcrExtractionResult> ocrResults
    ) {
    }

    record ExtractedConversationMessage(
            UUID screenshotId,
            int sequenceIndex,
            MessageSenderRole senderRole,
            String messageText,
            ConversationIntent detectedIntent,
            double confidence
    ) {
    }

    record ExtractedProductMention(
            String productName,
            Integer quantity,
            String variant,
            String size,
            String color,
            String mentionedPrice,
            UUID sourceScreenshotId,
            double confidence
    ) {
    }

    record ConversationExtractionResult(
            String schemaVersion,
            String providerId,
            boolean stubImplementation,
            List<ExtractedConversationMessage> messages,
            String identifiedCustomerName,
            String identifiedCustomerPhone,
            ConversationIntent orderIntent,
            List<ExtractedProductMention> products,
            String addressSummary,
            String landmarkSummary,
            String customerInstructions,
            String paymentPreference
    ) {
    }
}
