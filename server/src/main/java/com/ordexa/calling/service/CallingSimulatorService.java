package com.ordexa.calling.service;

import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.dto.CallingDtos.CallSimulationMode;
import com.ordexa.calling.dto.CallingDtos.CallSimulationResultDto;
import com.ordexa.calling.dto.CallingDtos.SimulateCallOutcomeRequest;
import com.ordexa.calling.dto.CallingDtos.SimulatedTurnDto;
import com.ordexa.calling.entity.CallOutcome;
import com.ordexa.calling.entity.CallingConfiguration;
import com.ordexa.calling.integration.SandboxVoiceCallingProvider;
import com.ordexa.calling.repository.CallAttemptRepository;
import com.ordexa.calling.repository.CallSessionRepository;
import com.ordexa.calling.repository.CallingConfigurationRepository;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.membership.entity.MerchantRole;
import com.ordexa.tenant.security.TenantAuthorizationService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.validation.annotation.Validated;

@Service
@Validated
public class CallingSimulatorService {

    private static final Logger log = LoggerFactory.getLogger(CallingSimulatorService.class);
    private static final Set<String> SANDBOX_PROFILES = Set.of("local", "test", "sandbox");
    private static final String SANDBOX = SandboxVoiceCallingProvider.CODE;

    private final CallSessionRepository sessions;
    private final CallAttemptRepository attempts;
    private final CallingConfigurationRepository configurations;
    private final CallingProperties calling;
    private final TenantAuthorizationService tenantAuth;
    private final Environment environment;
    private final boolean enabled;

    public CallingSimulatorService(
            CallSessionRepository sessions,
            CallAttemptRepository attempts,
            CallingConfigurationRepository configurations,
            CallingProperties calling,
            TenantAuthorizationService tenantAuth,
            Environment environment,
            @Value("${ordexa.calling.simulator-enabled:false}") boolean enabled) {
        this.sessions = sessions;
        this.attempts = attempts;
        this.configurations = configurations;
        this.calling = calling;
        this.tenantAuth = tenantAuth;
        this.environment = environment;
        this.enabled = enabled;
    }

    @Transactional(readOnly = true)
    public CallSimulationResultDto preview(UUID sessionId, @Valid @NotNull SimulateCallOutcomeRequest request) {
        var context = tenantAuth.verifyActiveWorkspaceRole(MerchantRole.OPERATOR);
        var merchantId = context.merchantId();
        String sessionLanguage = sessions.findLanguageByIdAndMerchantId(sessionId, merchantId)
                .orElseThrow(() -> new ResourceNotFoundException("Call session not found in active merchant workspace"));

        String[] profiles = environment.getActiveProfiles();
        if (!enabled || profiles.length == 0
                || !SANDBOX_PROFILES.containsAll(Arrays.asList(profiles))
                || !SANDBOX.equalsIgnoreCase(calling.provider())) {
            throw unavailable("Calling previews require an enabled sandbox environment");
        }

        String merchantProvider = configurations.findByMerchantId(merchantId)
                .map(CallingConfiguration::getProvider)
                .orElse(calling.provider());
        if (!SANDBOX.equalsIgnoreCase(merchantProvider)
                || attempts.existsByCallSession_IdAndMerchantIdAndProviderNot(sessionId, merchantId, SANDBOX)) {
            throw unavailable("Calling previews require a sandbox configuration and sandbox-only attempt history");
        }

        String language = request.language() == null ? sessionLanguage : request.language();
        Example example = exampleFor(request.outcome());
        int duration = request.durationSeconds() == null ? example.durationSeconds() : request.durationSeconds();
        String summary = request.summaryOverride() == null || request.summaryOverride().isBlank()
                ? example.summary() : request.summaryOverride().strip();
        List<SimulatedTurnDto> transcript = example.durationSeconds() == 0
                ? List.of(new SimulatedTurnDto("SYSTEM", example.summary()))
                : spokenPreview(language, request.customerUtterance(), example);

        log.info("[calling-preview] merchantId={} operatorId={} sessionId={} outcome={}",
                merchantId, context.userId(), sessionId, request.outcome());
        return new CallSimulationResultDto(CallSimulationMode.SANDBOX_PREVIEW, request.outcome(),
                language, duration, summary, Boolean.TRUE.equals(request.customerOptOut()), transcript);
    }

    private static OrdexaException unavailable(String message) {
        return new OrdexaException(message, ErrorCode.CALL_ACTION_NOT_ALLOWED, HttpStatus.CONFLICT);
    }

    private static List<SimulatedTurnDto> spokenPreview(String language, String utterance, Example example) {
        boolean hindi = language.toLowerCase(Locale.ROOT).startsWith("hi");
        String agent = hindi ? "Namaste, kya aap demo order confirm karte hain?"
                : "Hello, would you confirm the demo order?";
        String buyer = utterance == null || utterance.isBlank()
                ? (hindi ? example.hindi() : example.english()) : utterance.strip();
        return List.of(new SimulatedTurnDto("AGENT", agent), new SimulatedTurnDto("CUSTOMER", buyer));
    }

    private static Example exampleFor(CallOutcome outcome) {
        return switch (outcome) {
            case CONFIRMED -> new Example(52, "The demo buyer confirmed the order.",
                    "Yes, please send the order.", "Haan ji, order bhej dijiye.");
            case REJECTED -> new Example(38, "The demo recipient denied placing the order.",
                    "I did not place this order.", "Maine yeh order nahi kiya.");
            case CANCELLATION_REQUESTED -> new Example(44, "The demo buyer requested cancellation.",
                    "Please cancel my order.", "Mera order cancel kar dijiye.");
            case HUMAN_ESCALATION -> new Example(61, "The demo buyer requested human support.",
                    "Could I speak to customer support?", "Kya main customer support se baat kar sakta hoon?");
            case UNCERTAIN -> new Example(34, "The demo buyer's intent was unclear.",
                    "I am not sure yet.", "Abhi main sure nahi hoon.");
            case NO_ANSWER -> new Example(0, "The demo call reached no answer.", "", "");
            case BUSY -> new Example(0, "The demo line was busy.", "", "");
            case INVALID_NUMBER -> new Example(0, "The demo destination was invalid.", "", "");
            case CALL_FAILED -> new Example(0, "The demo provider reported a call failure.", "", "");
        };
    }

    private record Example(int durationSeconds, String summary, String english, String hindi) {}
}
