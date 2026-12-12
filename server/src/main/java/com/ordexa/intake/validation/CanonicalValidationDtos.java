package com.ordexa.intake.validation;

import com.ordexa.intake.model.IntakeEnums.CanonicalValidationStatus;
import com.ordexa.intake.model.IntakeEnums.FieldVerificationState;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

public final class CanonicalValidationDtos {

    private CanonicalValidationDtos() {
    }

    public record ValidationIssueItem(
            String validator,
            String field,
            String code,
            String message,
            String severity
    ) {
    }

    public record FieldValidationResultDto(
            String field,
            String value,
            String normalizedValue,
            FieldVerificationState verificationState,
            String source,
            Double confidence,
            boolean requiresMerchantApproval,
            String note
    ) {
    }

    public record DuplicateWarningItem(
            String matchType,
            UUID existingOrderId,
            String existingOrderNumber,
            String reason,
            String severity
    ) {
    }

    public record CanonicalValidationResultDto(
            UUID validationId,
            String entityType,
            UUID entityId,
            String sourceType,
            CanonicalValidationStatus status,
            int completenessScore,
            List<ValidationIssueItem> errors,
            List<ValidationIssueItem> warnings,
            List<FieldValidationResultDto> fieldResults,
            List<DuplicateWarningItem> duplicateWarnings,
            boolean requiresMerchantReview,
            OffsetDateTime validatedAt
    ) {
    }

    public record FieldCorrectionRequest(
            Map<String, Object> customer,
            Map<String, Object> shippingAddress,
            List<Map<String, Object>> items,
            Map<String, Object> financial,
            String merchantNotes,
            String customerInstructions,
            String reason
    ) {
    }

    public record ClarificationRequest(
            List<String> missingFields,
            String message
    ) {
    }

    public record DraftCorrectionHistoryDto(
            UUID id,
            String fieldPath,
            String previousValue,
            String newValue,
            String actionType,
            UUID actorUserId,
            String reason,
            OffsetDateTime createdAt
    ) {
    }
}
