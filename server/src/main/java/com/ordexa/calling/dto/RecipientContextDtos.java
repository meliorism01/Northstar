package com.ordexa.calling.dto;

import com.ordexa.calling.dto.OutcomeProposal.Turn;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

/**
 * Signed, evidence-attested recipient verification & sanitized order-context contract.
 * Protected order context is returned ONLY after Spring Boot verifies recipient identity.
 */
public final class RecipientContextDtos {

    private RecipientContextDtos() {}

    public record RecipientContextRequest(
            @NotBlank @Pattern(regexp = "[a-zA-Z0-9_.:-]{1,128}") String requestId,
            @NotNull Integer schemaVersion,
            @NotNull UUID merchantId,
            @NotNull UUID orderId,
            @NotNull UUID callSessionId,
            @NotNull UUID callAttemptId,
            @NotBlank @Size(max = 32) String provider,
            @Pattern(regexp = "[a-zA-Z0-9_.:-]{1,64}") String providerAccount,
            @NotBlank @Size(max = 32) String executionMode,
            @NotBlank @Size(max = 128) String providerCallId,
            @NotBlank @Size(max = 160) String roomName,
            @NotNull OffsetDateTime occurredAt,
            @NotEmpty @Size(max = 8) List<@NotNull @Valid Turn> transcriptTurns) {}

    public record AuthorizedOrderContext(
            String merchantName,
            String itemSummary,
            int totalItemUnits,
            String totalAmount,
            String currency,
            String paymentMethod) {}

    public record RecipientContextResponse(
            String requestId,
            boolean verified,
            OutcomeDecision.Reason reason,
            AuthorizedOrderContext orderContext) {

        public static RecipientContextResponse denied(String requestId, OutcomeDecision.Reason reason) {
            return new RecipientContextResponse(requestId, false, reason, null);
        }

        public static RecipientContextResponse granted(String requestId, AuthorizedOrderContext orderContext) {
            return new RecipientContextResponse(
                    requestId, true, OutcomeDecision.Reason.EXPLICIT_CONFIRMATION, orderContext);
        }
    }
}
