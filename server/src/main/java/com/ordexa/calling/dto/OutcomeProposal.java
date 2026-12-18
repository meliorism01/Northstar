package com.ordexa.calling.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

/** Signed input. Proposal values deliberately cannot be assigned to a session outcome. */
public record OutcomeProposal(
        @NotBlank @Pattern(regexp = "[a-zA-Z0-9_.:-]{1,128}") String eventId,
        @NotBlank @Size(max = 48) String eventType,
        UUID callSessionId, UUID callAttemptId,
        @Size(max = 128) String providerCallId, @Size(max = 160) String roomName,
        Intent outcome, @Min(0) @Max(600) Integer durationSeconds,
        @Size(max = 512) String recordingUrl, @Size(max = 2000) String aiSummary,
        @Size(max = 512) String customerIntent, Boolean customerOptOut, @Size(max = 512) String failureReason,
        @Size(max = 32) List<@NotNull @Valid Turn> transcriptTurns,
        Integer schemaVersion, UUID merchantId, UUID orderId, @Size(max = 32) String provider,
        @Pattern(regexp = "[a-zA-Z0-9_.:-]{1,64}") String providerAccount,
        @Size(max = 32) String executionMode, OffsetDateTime occurredAt, CallbackPreference callbackPreference,
        @Valid ActionProposal actionProposal) {

    public OutcomeProposal(
            String eventId, String eventType, UUID callSessionId, UUID callAttemptId,
            String providerCallId, String roomName, Intent outcome, Integer durationSeconds,
            String recordingUrl, String aiSummary, String customerIntent, Boolean customerOptOut,
            String failureReason, List<Turn> transcriptTurns, Integer schemaVersion,
            UUID merchantId, UUID orderId, String provider, String providerAccount,
            String executionMode, OffsetDateTime occurredAt, CallbackPreference callbackPreference) {
        this(eventId, eventType, callSessionId, callAttemptId, providerCallId, roomName, outcome,
                durationSeconds, recordingUrl, aiSummary, customerIntent, customerOptOut, failureReason,
                transcriptTurns, schemaVersion, merchantId, orderId, provider, providerAccount,
                executionMode, occurredAt, callbackPreference, null);
    }

    public enum Intent {
        CONFIRMED, REJECTED, CANCELLATION_REQUESTED, NO_ANSWER, BUSY, UNCERTAIN,
        INVALID_NUMBER, HUMAN_ESCALATION, CALL_FAILED, WRONG_RECIPIENT,
        CALLBACK_REQUESTED, ADDRESS_CHANGE_REQUESTED
    }

    public enum CallbackPreference { LATER, MORNING, AFTERNOON, EVENING }

    public enum ActionType {
        COD_CONFIRMATION,
        CANCELLATION_REQUEST,
        CALLBACK_REQUEST,
        ADDRESS_CHANGE_REQUEST,
        WRONG_RECIPIENT,
        OPT_OUT,
        HUMAN_ASSISTANCE,
        UNCERTAIN_OUTCOME
    }

    public record ActionProposal(
            @NotNull ActionType actionType,
            @NotBlank @Size(max = 48) String sourceState,
            @NotBlank @Pattern(regexp = "FAST_PATH|LLM_TOOL|WATCHDOG|SYSTEM") String recognitionSource,
            CallbackPreference requestedCallbackWindow,
            Boolean optOutRequested,
            @Min(0) @Max(16) Integer clarificationCount,
            @Min(0) @Max(16) Integer questionsAnswered) {}

    public record Turn(@NotNull @Min(0) Integer turnIndex, @NotBlank @Size(max = 16) String role,
                       @NotNull @Size(max = 500) String text, @Size(max = 16) String language,
                       @DecimalMin("0") @DecimalMax("1") BigDecimal confidence,
                       OffsetDateTime occurredAt) {}
}
