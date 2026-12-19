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

    public record PilotReadinessDto(
            boolean pilotModeEnabled,
            boolean generalMerchantDispatchBlocked,
            boolean emergencyShutdownActive,
            String emergencyShutdownReason,
            boolean allowlistValid,
            int allowlistCount,
            String maskedAllowlistedDestination,
            int maxConcurrentCalls,
            int maxAuthorizedAttempts,
            int consumedAttempts,
            int maxDurationSeconds,
            int automaticRedialsAllowed,
            BigDecimal budgetLimitInr,
            BigDecimal defaultReservationInr,
            BigDecimal committedSpendInr,
            SyntheticPilotOrderFixture syntheticOrder,
            PilotSessionDto activeOrLastSession,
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
            OutcomeDecision finalDecision) {}

    public record PilotOutcomeEvaluationRequest(
            @NotNull OutcomeProposal.Intent outcome,
            Boolean customerOptOut,
            OutcomeProposal.CallbackPreference callbackPreference,
            String failureReason,
            @Valid List<OutcomeProposal.Turn> transcriptTurns) {}

    public record EmergencyShutdownRequest(String reason) {}
}
