package com.ordexa.intake.ai;

import com.ordexa.intake.model.IntakeEnums.ConversationIntent;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Provider-independent conversation intent classifier contract.
 */
public interface IntentClassificationProvider {

    String providerId();

    boolean isDevelopmentStub();

    IntentClassificationResult classifyIntent(IntentClassificationInput input);

    record IntentClassificationInput(
            UUID merchantId,
            UUID conversationId,
            List<String> messageTexts,
            Map<String, Object> metadata
    ) {
    }

    record IntentClassificationResult(
            String schemaVersion,
            String providerId,
            boolean stubImplementation,
            ConversationIntent primaryIntent,
            double confidence,
            List<ConversationIntent> detectedIntents
    ) {
    }
}
