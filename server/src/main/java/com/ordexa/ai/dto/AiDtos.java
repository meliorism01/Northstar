package com.ordexa.ai.dto;

import com.ordexa.ai.entity.AiAnalysisStatus;
import com.ordexa.ai.entity.AiReviewStatus;
import com.ordexa.intake.model.IntakeEnums.AiValidationOutcome;
import com.ordexa.intake.model.IntakeEnums.ConversationIntent;
import com.ordexa.intake.model.IntakeEnums.IntentLifecycleStatus;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

public final class AiDtos {

    private AiDtos() {
    }

    public record ReconstructedMessageDto(
            String messageId,
            int sequence,
            String senderRole,
            String text,
            String timestampHint,
            Double ocrConfidence,
            String screenshotId,
            List<Integer> ocrRegionSequences,
            boolean ambiguousSpeaker,
            boolean unreadable
    ) {
    }

    public record ActiveOrderContextDto(
            String orderId,
            String orderNumber,
            String status,
            String paymentMethod,
            String totalAmount,
            String shippingAddressSummary
    ) {
    }

    public record BusinessContextDto(
            String matchedCustomerId,
            String matchedCustomerName,
            List<String> existingVerifiedAddresses,
            List<ActiveOrderContextDto> activeOrders,
            Map<String, Object> merchantPolicies
    ) {
    }

    public record AiAnalyzeRequestDto(
            String conversationId,
            String sourceType,
            String conversationLabel,
            String customerHintName,
            String customerHintPhone,
            List<ReconstructedMessageDto> messages,
            BusinessContextDto context,
            List<String> screenshotImagesBase64
    ) {
    }

    public record DetectedIntentDto(
            String type,
            String status,
            double confidence,
            List<String> evidence,
            List<String> messageReferences,
            boolean requiresVerification
    ) {
    }

    public record ExtractedOrderItemDto(
            String productName,
            String productId,
            Integer quantity,
            String size,
            String colour,
            String variant,
            String specifications,
            String unitPrice,
            double confidence
    ) {
        public ExtractedOrderItemDto(
                String productName,
                String productId,
                Integer quantity,
                String size,
                String colour,
                String variant,
                String specifications,
                double confidence) {
            this(productName, productId, quantity, size, colour, variant, specifications, null, confidence);
        }
    }

    public record ContradictionRecordDto(
            String field,
            String earlierValue,
            String latestValue,
            String earlierMessageRef,
            String latestMessageRef,
            String resolution
    ) {
    }

    public record ExtractedOrderPayloadDto(
            List<ExtractedOrderItemDto> items,
            String paymentPreference,
            String codOrPrepaid,
            String paymentAmount,
            String advancePaymentInfo,
            String paymentConfirmationEvidence,
            String orderIntent,
            String orderConfirmation,
            List<String> modifications,
            List<String> cancellationRequests,
            String customerInstructions
    ) {
    }

    public record ExtractedCustomerDto(
            String name,
            String phone,
            String email,
            List<String> customerIdentifiers,
            double confidence
    ) {
    }

    public record ExtractedAddressDto(
            String houseNumber,
            String building,
            String street,
            String locality,
            String landmark,
            String city,
            String state,
            String pinCode,
            String country,
            double confidence
    ) {
    }

    public record AiInferencePayloadDto(
            String conversationId,
            String processingStatus,
            String modelId,
            String quantizationMode,
            String deviceUsed,
            String schemaVersion,
            List<DetectedIntentDto> detectedIntents,
            ExtractedOrderPayloadDto order,
            ExtractedCustomerDto customer,
            ExtractedAddressDto address,
            Map<String, Double> fieldConfidence,
            List<String> missingFields,
            List<String> ambiguities,
            List<ContradictionRecordDto> contradictions,
            boolean requiresMerchantReview,
            double overallConfidence,
            long latencyMs,
            double gpuMemoryAllocatedMb,
            double ramUsageMb,
            String errorCode,
            String errorMessage,
            String analyzedAt
    ) {
    }

    public record AiValidationReportDto(
            boolean valid,
            AiValidationOutcome outcome,
            List<String> warnings,
            List<String> errors,
            List<String> sanitizedMissingFields
    ) {
        public AiValidationReportDto(
                boolean valid,
                List<String> warnings,
                List<String> errors,
                List<String> sanitizedMissingFields) {
            this(
                    valid,
                    valid
                            ? (warnings != null && !warnings.isEmpty()
                                    ? AiValidationOutcome.ACCEPTED_WITH_WARNINGS
                                    : AiValidationOutcome.ACCEPTED)
                            : AiValidationOutcome.REJECTED,
                    warnings,
                    errors,
                    sanitizedMissingFields);
        }
    }

    public record AiIntentRecordDto(
            UUID id,
            ConversationIntent intentType,
            IntentLifecycleStatus lifecycleStatus,
            BigDecimal confidence,
            boolean requiresVerification,
            List<String> evidence,
            List<String> messageReferences,
            UUID supersedesIntentId,
            String resolutionNote,
            OffsetDateTime createdAt,
            OffsetDateTime updatedAt
    ) {
    }

    public record AiAnalysisDetailDto(
            UUID id,
            UUID conversationId,
            String sourceType,
            AiAnalysisStatus processingStatus,
            String modelId,
            String quantizationMode,
            String deviceUsed,
            String schemaVersion,
            boolean duplicateReused,
            List<ReconstructedMessageDto> reconstructedMessages,
            BusinessContextDto contextSummary,
            AiInferencePayloadDto structuredExtraction,
            AiValidationReportDto validationReport,
            List<AiIntentRecordDto> intents,
            BigDecimal overallConfidence,
            boolean requiresMerchantReview,
            AiReviewStatus reviewStatus,
            String reviewNote,
            int attemptCount,
            Long latencyMs,
            String errorCode,
            String errorMessage,
            OffsetDateTime createdAt,
            OffsetDateTime completedAt,
            OffsetDateTime reviewedAt
    ) {
    }

    public record AiHealthDto(
            String status,
            String service,
            String version,
            boolean modelReady,
            String modelId,
            String quantizationMode,
            String deviceUsed,
            long startupDurationMs,
            double gpuMemoryAllocatedMb,
            String message
    ) {
    }

    public record AnalyzeConversationRequest(
            String sourceType,
            List<String> textMessages,
            Boolean includeImages,
            Boolean forceReanalyze
    ) {
    }

    public record UpdateIntentLifecycleRequest(
            IntentLifecycleStatus lifecycleStatus,
            String resolutionNote
    ) {
    }

    public record ReviewAiAnalysisRequest(
            AiReviewStatus reviewStatus,
            String reviewNote,
            Map<String, Object> correctedCustomerData,
            Map<String, Object> correctedAddressData,
            List<Map<String, Object>> correctedItemsData,
            String correctedPaymentMode,
            Boolean syncToOrderDraft
    ) {
    }
}
