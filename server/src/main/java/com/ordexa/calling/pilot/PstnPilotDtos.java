package com.ordexa.calling.pilot;

import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import jakarta.validation.Valid;
import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

public final class PstnPilotDtos {
    private PstnPilotDtos() {}

    public record SyntheticPilotOrderFixture(
            String syntheticOrderRef,
            String customerName,
            String merchantName,
            String itemSummary,
            String totalAmount,
            String currency,
            String paymentMethod,
            String canonicalDbIsolationGuarantee) {}

    public record PilotOutcomeReviewRecord(
            OutcomeProposal.Intent proposedIntent,
            OutcomeDecision.Category proposedDecision,
            OutcomeDecision.Reason proposedReason,
            boolean optOutDetected,
            boolean automaticExecutionPrevented,
            boolean canonicalMutationPrevented,
            boolean humanReviewRequired,
            String summary,
            OffsetDateTime recordedAt) {}

    public record PilotReadinessDto(
            boolean pilotModeEnabled,
            boolean generalMerchantDispatchBlocked,
            boolean supervisedReviewOnly,
            boolean automaticOrderMutationsPrevented,
            boolean pilotOptOutSuppressed,
            boolean emergencyShutdownActive,
            String emergencyShutdownReason,
            boolean allowlistValid,
            int allowlistCount,
            String maskedAllowlistedDestination,
            int maxConcurrentCalls,
            int maxAuthorizedAttempts,
            int consumedAttempts,
            int remainingAuthorizedAttempts,
            int maxDurationSeconds,
            int automaticRedialsAllowed,
            BigDecimal budgetLimitInr,
            BigDecimal defaultReservationInr,
            BigDecimal committedSpendInr,
            SyntheticPilotOrderFixture syntheticOrder,
            PilotSessionDto activeOrLastSession,
            Map<String, Object> readinessIndicators,
            Map<String, Object> gatewayPilotReadiness) {}

    public record StartPilotCallRequest(
            @NotBlank String destinationPhone,
            @NotNull Boolean confirmConsentingDeveloperDestination,
            String language,
            @Min(15) @Max(90) Integer maxDurationSeconds,
            @DecimalMin("0.50") @DecimalMax("25.00") BigDecimal reservationInr) {}

    public record PilotSessionDto(
            UUID sessionId,
            UUID callAttemptId,
            String roomName,
            String providerCallId,
            String syntheticOrderRef,
            String maskedDestination,
            String language,
            String status,
            int maxDurationSeconds,
            int redialsAllowed,
            BigDecimal reservedInr,
            OffsetDateTime createdAt,
            OutcomeDecision finalDecision,
            boolean canonicalMutationPrevented,
            PilotOutcomeReviewRecord reviewRecord) {}

    public record PilotOutcomeEvaluationRequest(
            @NotNull OutcomeProposal.Intent outcome,
            Boolean customerOptOut,
            OutcomeProposal.CallbackPreference callbackPreference,
            String failureReason,
            @Valid List<OutcomeProposal.Turn> transcriptTurns) {}

    public record TerminatePilotSessionRequest(String reason) {}

    public record EmergencyShutdownRequest(String reason) {}
}
