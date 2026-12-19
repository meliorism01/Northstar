package com.ordexa.calling.dto;

import com.ordexa.calling.dto.CallBusinessActionDtos.CallBusinessActionDto;
import com.ordexa.calling.entity.CallAttemptStatus;
import com.ordexa.calling.entity.CallOutcome;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.entity.TranscriptSpeakerRole;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.risk.RtoRiskAssessmentDto;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

public final class CallingDtos {

    private CallingDtos() {
    }

    public record CallingOverviewDto(
            long totalCodOrdersRequiringVerification,
            long callsQueuedOrScheduled,
            long callsInitiated,
            long callsCompleted,
            long confirmedOrders,
            long rejectedOrders,
            long unansweredCalls,
            long cancellationRequests,
            long escalatedCalls,
            long failedCalls,
            boolean inDndWindowNow,
            String activeProvider
    ) {}

    public record CallQueueItemDto(
            UUID sessionId,
            UUID orderId,
            String orderNumber,
            OrderStatus orderStatus,
            PaymentMethod paymentMethod,
            BigDecimal orderAmount,
            String currency,
            String primaryProduct,
            UUID customerId,
            String customerName,
            String maskedPhone,
            String phoneNumber,
            String language,
            int rtoRiskScore,
            String rtoRiskBand,
            CallSessionStatus status,
            CallOutcome outcome,
            int attemptCount,
            int maxAttempts,
            boolean doNotCallFurther,
            String recommendedAction,
            OffsetDateTime lastAttemptAt,
            OffsetDateTime nextAttemptAt,
            OffsetDateTime createdAt
    ) {}

    public record CallAttemptDto(
            UUID attemptId,
            int attemptNumber,
            String provider,
            String providerCallId,
            String roomName,
            CallAttemptStatus status,
            CallOutcome outcome,
            String language,
            Integer durationSeconds,
            String recordingUrl,
            boolean consentDisclosed,
            String failureReason,
            OffsetDateTime startedAt,
            OffsetDateTime answeredAt,
            OffsetDateTime endedAt
    ) {}

    public record CallTranscriptTurnDto(
            UUID transcriptId,
            UUID attemptId,
            int turnIndex,
            TranscriptSpeakerRole speakerRole,
            String utteranceText,
            String language,
            BigDecimal confidence,
            OffsetDateTime occurredAt
    ) {}

    public record CallEventDto(
            UUID eventId,
            UUID attemptId,
            String eventType,
            String actor,
            String details,
            OffsetDateTime createdAt
    ) {}

    public record CallSessionDetailDto(
            CallQueueItemDto session,
            long currentOrderVersion,
            String shippingAddress,
            List<OrderLineBriefDto> orderItems,
            String aiSummary,
            String customerIntent,
            String lastError,
            boolean customerOptedOut,
            RtoRiskAssessmentDto rtoAssessment,
            List<CallAttemptDto> attempts,
            List<CallTranscriptTurnDto> transcript,
            List<CallEventDto> timeline,
            List<CallBusinessActionDto> businessActions
    ) {
        public CallSessionDetailDto(
                CallQueueItemDto session,
                String shippingAddress,
                List<OrderLineBriefDto> orderItems,
                String aiSummary,
                String customerIntent,
                String lastError,
                boolean customerOptedOut,
                RtoRiskAssessmentDto rtoAssessment,
                List<CallAttemptDto> attempts,
                List<CallTranscriptTurnDto> transcript,
                List<CallEventDto> timeline) {
            this(session, 0L, shippingAddress, orderItems, aiSummary, customerIntent,
                    lastError, customerOptedOut, rtoAssessment, attempts, transcript, timeline, List.of());
        }
    }

    public record OrderLineBriefDto(
            String productName,
            String sku,
            int quantity,
            BigDecimal unitPrice,
            BigDecimal totalPrice
    ) {}

    public record CallingConfigurationDto(
            UUID merchantId,
            boolean enabled,
            String provider,
            String defaultLanguage,
            List<String> supportedLanguages,
            int maxAttempts,
            int retryBackoffMinutes1,
            int retryBackoffMinutes2,
            int callTimeoutSeconds,
            int dndStartHourIst,
            int dndEndHourIst,
            int dndResumeMinuteIst,
            String merchantTimezone,
            boolean autoConfirmOrderOnYes,
            boolean autoCancelOrderOnRequest
    ) {
        public CallingConfigurationDto(
                UUID merchantId,
                boolean enabled,
                String provider,
                String defaultLanguage,
                List<String> supportedLanguages,
                int maxAttempts,
                int retryBackoffMinutes1,
                int retryBackoffMinutes2,
                int callTimeoutSeconds,
                int dndStartHourIst,
                int dndEndHourIst,
                int dndResumeMinuteIst,
                boolean autoConfirmOrderOnYes,
                boolean autoCancelOrderOnRequest) {
            this(merchantId, enabled, provider, defaultLanguage, supportedLanguages, maxAttempts,
                    retryBackoffMinutes1, retryBackoffMinutes2, callTimeoutSeconds, dndStartHourIst,
                    dndEndHourIst, dndResumeMinuteIst, "Asia/Kolkata", autoConfirmOrderOnYes, autoCancelOrderOnRequest);
        }
    }

    public record UpdateCallingConfigurationRequest(
            @NotNull Boolean enabled,
            @NotBlank String provider,
            @NotBlank String defaultLanguage,
            @NotBlank String supportedLanguages,
            @NotNull @Min(1) @Max(10) Integer maxAttempts,
            @NotNull @Min(1) @Max(1440) Integer retryBackoffMinutes1,
            @NotNull @Min(1) @Max(2880) Integer retryBackoffMinutes2,
            @NotNull @Min(15) @Max(600) Integer callTimeoutSeconds,
            @NotNull @Min(0) @Max(23) Integer dndStartHourIst,
            @NotNull @Min(0) @Max(23) Integer dndEndHourIst,
            @NotNull Boolean autoConfirmOrderOnYes,
            @NotNull Boolean autoCancelOrderOnRequest,
            @Size(max = 64) String merchantTimezone
    ) {
        public UpdateCallingConfigurationRequest(
                Boolean enabled,
                String provider,
                String defaultLanguage,
                String supportedLanguages,
                Integer maxAttempts,
                Integer retryBackoffMinutes1,
                Integer retryBackoffMinutes2,
                Integer callTimeoutSeconds,
                Integer dndStartHourIst,
                Integer dndEndHourIst,
                Boolean autoConfirmOrderOnYes,
                Boolean autoCancelOrderOnRequest) {
            this(enabled, provider, defaultLanguage, supportedLanguages, maxAttempts, retryBackoffMinutes1,
                    retryBackoffMinutes2, callTimeoutSeconds, dndStartHourIst, dndEndHourIst,
                    autoConfirmOrderOnYes, autoCancelOrderOnRequest, null);
        }
    }

    public record ManualCallActionRequest(
            String reason,
            String preferredLanguage,
            Boolean optOutCustomer
    ) {}

    public record SimulateCallOutcomeRequest(
            @NotNull CallOutcome outcome,
            @Min(0) @Max(600) Integer durationSeconds,
            @Pattern(regexp = "[A-Za-z]{2,3}(-[A-Za-z]{2})?") String language,
            @Size(max = 500) String customerUtterance,
            @Size(max = 500) String summaryOverride,
            Boolean customerOptOut
    ) {}

    public enum CallSimulationMode { SANDBOX_PREVIEW }

    public record SimulatedTurnDto(String role, String text) {}

    public record CallSimulationResultDto(
            CallSimulationMode mode,
            CallOutcome outcome,
            String language,
            int durationSeconds,
            String summary,
            boolean customerOptOutRequested,
            List<SimulatedTurnDto> transcript
    ) {}

    public record SyncEligibleOrdersResponse(
            int newlyEnrolledCount,
            int alreadyEnrolledCount,
            int dispatchedImmediatelyCount
    ) {}
}
