package com.ordexa.calling.dto;

import com.ordexa.calling.dto.OutcomeProposal.CallbackPreference;
import com.ordexa.calling.entity.CallBusinessActionStatus;
import com.ordexa.calling.entity.CallBusinessActionType;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.entity.OptOutScope;
import com.ordexa.order.entity.OrderStatus;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.Map;
import java.util.UUID;

public final class CallBusinessActionDtos {

    private CallBusinessActionDtos() {
    }

    public record CallBusinessActionSummaryDto(
            long pendingReviewCount,
            long pendingCallbacksCount,
            long pendingCancellationsCount,
            long pendingAddressReviewsCount,
            long pendingOptOutsCount,
            long pendingHumanEscalationsCount,
            long scheduledCallbacksCount,
            long slaBreachedCount,
            long resolvedCount
    ) {}

    public record CallBusinessActionDto(
            UUID actionId,
            UUID merchantId,
            UUID orderId,
            String orderNumber,
            OrderStatus orderStatus,
            long currentOrderVersion,
            long capturedOrderVersion,
            BigDecimal orderAmount,
            String currency,
            String currentShippingAddress,
            String verifiedShippingAddress,
            UUID customerId,
            String customerName,
            String maskedPhone,
            boolean customerOptedOut,
            UUID callSessionId,
            CallSessionStatus callSessionStatus,
            UUID callAttemptId,
            int attemptCount,
            int maxAttempts,
            CallBusinessActionType actionType,
            CallBusinessActionStatus status,
            String decisionCategory,
            String decisionReason,
            String recognitionSource,
            String sourceState,
            String callbackPreference,
            OffsetDateTime scheduledCallbackAt,
            boolean optOutRequested,
            UUID assignedToUserId,
            String assignedToName,
            OffsetDateTime slaDueAt,
            boolean slaBreached,
            UUID resolvedByUserId,
            String resolvedByName,
            String resolutionCode,
            String resolutionNote,
            UUID rtoAssessmentId,
            Integer rtoRiskScore,
            String rtoRiskBand,
            UUID nbieRecommendationId,
            String nbiePrimaryAction,
            Map<String, Object> sanitizedMetadata,
            OffsetDateTime createdAt,
            OffsetDateTime updatedAt,
            OffsetDateTime resolvedAt
    ) {}

    public record ScheduleCallbackActionRequest(
            CallbackPreference preferredWindow,
            OffsetDateTime scheduledAt,
            Long expectedOrderVersion,
            @Size(max = 512) String note
    ) {}

    public record RejectBusinessActionRequest(
            @NotBlank @Size(max = 512) String note
    ) {}

    public record ApproveCancellationActionRequest(
            @NotNull Long expectedOrderVersion,
            @Size(max = 512) String note
    ) {}

    public record ApproveAddressChangeActionRequest(
            @NotNull Long expectedOrderVersion,
            @NotBlank @Size(min = 16, max = 1024) String verifiedShippingAddress,
            @Size(max = 1024) String customerNotes,
            Boolean scheduleVerificationCallback,
            @Size(max = 512) String note
    ) {}

    public record ApproveOptOutActionRequest(
            @Size(max = 512) String note,
            OptOutScope scope
    ) {
        public ApproveOptOutActionRequest(String note) {
            this(note, null);
        }
    }

    public record RestoreCustomerContactRequest(
            @NotBlank @Size(min = 10, max = 512) String reason,
            Boolean restoreNonVoiceConsent
    ) {
        public RestoreCustomerContactRequest(String reason) {
            this(reason, false);
        }
    }

    public record CustomerContactEligibilityDto(
            UUID customerId,
            boolean voiceCallingSuppressed,
            boolean provisionalSuppressionActive,
            boolean confirmedOptOut,
            OptOutScope optOutScope,
            String statusSummary,
            OffsetDateTime updatedAt
    ) {}

    public record AssignEscalationActionRequest(
            UUID assigneeUserId,
            @Size(max = 160) String assigneeName,
            Integer slaMinutes,
            @Size(max = 512) String note
    ) {}

    public enum HumanEscalationResolutionOutcome {
        CONFIRMED_BY_HUMAN,
        CANCELLED_BY_HUMAN,
        WRONG_RECIPIENT_CONFIRMED,
        RETAINED_PENDING
    }

    public record ResolveEscalationActionRequest(
            @NotNull HumanEscalationResolutionOutcome outcome,
            Long expectedOrderVersion,
            @NotBlank @Size(max = 512) String note
    ) {}
}
