package com.ordexa.intake.ai;

import com.ordexa.intake.ai.ConversationExtractionProvider.ConversationExtractionResult;
import com.ordexa.intake.ai.IntentClassificationProvider.IntentClassificationResult;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawSourceOrderInput;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Provider-independent structured order extraction contract producing versioned
 * extraction provenance, field confidence, missing fields, and validation warnings
 * for staging into an {@code OrderDraft} (never directly into a confirmed {@code Order}).
 */
public interface OrderExtractionProvider {

    String SCHEMA_VERSION = "EXTRACTION_SCHEMA_V1";

    String providerId();

    boolean isDevelopmentStub();

    StructuredOrderExtractionResult extractStructuredOrder(OrderExtractionInput input);

    record OrderExtractionInput(
            UUID merchantId,
            UUID conversationId,
            UUID importJobId,
            List<UUID> screenshotIds,
            ConversationExtractionResult conversationResult,
            IntentClassificationResult intentResult
    ) {
    }

    record FieldProvenanceMetadata(
            String origin,
            String providerId,
            boolean stub,
            double confidence,
            UUID sourceScreenshotId,
            String note
    ) {
    }

    record StructuredOrderExtractionResult(
            String schemaVersion,
            String providerId,
            boolean stubImplementation,
            RawSourceOrderInput rawOrderCandidate,
            Map<String, FieldProvenanceMetadata> fieldProvenance,
            List<String> missingFields,
            List<String> validationWarnings,
            List<UUID> sourceScreenshotReferences
    ) {
    }
}
