package com.ordexa.calling.lab;

import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal.Turn;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

public final class VoiceLabDtos {

    private VoiceLabDtos() {}

    public enum LabMode {
        OFFLINE_DETERMINISTIC,
        LOCAL_WEBRTC_FAKE_PROVIDERS,
        LIVE_PROVIDER_WEBRTC,
        TELEPHONY_DISABLED
    }

    public record SyntheticOrderFixture(
            String buyerName,
            String orderReference,
            String merchantName,
            String itemSummary,
            int totalItemUnits,
            String totalAmount,
            String currency,
            String paymentMethod,
            String deliveryDate,
            String isolationScope
    ) {
        public SyntheticOrderFixture(
                String buyerName,
                String orderReference,
                String merchantName,
                String itemSummary,
                int totalItemUnits,
                String totalAmount,
                String currency,
                String paymentMethod) {
            this(buyerName, orderReference, merchantName, itemSummary, totalItemUnits,
                    totalAmount, currency, paymentMethod, "Unconfirmed", "SYNTHETIC_IN_MEMORY_ONLY_ZERO_DB_WRITES");
        }
    }

    public record StartLabSessionRequest(
            @NotNull LabMode mode,
            @Pattern(regexp = "^(en-IN|hi-IN)$") String language,
            @Size(max = 64) String scenarioPreset
    ) {}

    public record OfflineTurnRequest(
            @NotBlank @Size(max = 500) String customerUtterance,
            @Pattern(regexp = "^(en-IN|hi-IN)$") String language
    ) {}

    public record TtsDiagnosticRequest(
            @Pattern(regexp = "^(STAGE_B_FAKE|STAGE_C_SARVAM_WS|STAGE_C_SARVAM_REST|STAGE_C_SARVAM_COMPARE)$")
            String mode,
            boolean authorizePaidTts
    ) {}

    public record StartLabSessionResponse(
            UUID sessionId,
            UUID callAttemptId,
            LabMode mode,
            boolean simulatedProviders,
            String language,
            String wsUrl,
            String roomName,
            String participantIdentity,
            String participantToken,
            OffsetDateTime startedAt,
            OffsetDateTime expiresAt,
            SyntheticOrderFixture syntheticFixture,
            List<Turn> transcriptTurns
    ) {}

    public record LabSessionStatusDto(
            UUID sessionId,
            UUID callAttemptId,
            LabMode mode,
            String status,
            String language,
            String roomName,
            boolean recipientVerified,
            OffsetDateTime startedAt,
            OffsetDateTime expiresAt,
            SyntheticOrderFixture syntheticFixture,
            OutcomeDecision finalDecision,
            List<Turn> transcriptTurns
    ) {}

    public record VoiceLabEnvironmentDto(
            boolean enabled,
            List<String> modes,
            String telephonyStatus,
            SyntheticOrderFixture syntheticFixture,
            LabSessionStatusDto activeSession,
            Map<String, Object> gatewayReadiness
    ) {}
}
