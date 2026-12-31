package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.dto.CallingDtos.CallSimulationMode;
import com.ordexa.calling.dto.CallingDtos.SimulateCallOutcomeRequest;
import com.ordexa.calling.entity.CallOutcome;
import com.ordexa.calling.entity.CallingConfiguration;
import com.ordexa.calling.repository.CallAttemptRepository;
import com.ordexa.calling.repository.CallSessionRepository;
import com.ordexa.calling.repository.CallingConfigurationRepository;
import com.ordexa.calling.service.CallingSimulatorService;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.membership.entity.MerchantRole;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.security.TenantAuthorizationService;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.mock.env.MockEnvironment;

class CallingSimulatorServiceTest {

    private final UUID session = UUID.randomUUID();
    private final UUID merchant = UUID.randomUUID();
    private final CallSessionRepository sessions = mock(CallSessionRepository.class);
    private final CallAttemptRepository attempts = mock(CallAttemptRepository.class);
    private final CallingConfigurationRepository configurations = mock(CallingConfigurationRepository.class);
    private final TenantAuthorizationService tenantAuth = mock(TenantAuthorizationService.class);
    private final MockEnvironment environment = new MockEnvironment();
    private final SimulateCallOutcomeRequest request =
            new SimulateCallOutcomeRequest(CallOutcome.CONFIRMED, null, null, null, null, null);

    @BeforeEach
    void scopedSession() {
        environment.setActiveProfiles("local");
        when(tenantAuth.verifyActiveWorkspaceRole(MerchantRole.OPERATOR)).thenReturn(
                new TenantContext(UUID.randomUUID(), null, null, null, merchant, null, null, MerchantRole.OPERATOR));
        when(sessions.findLanguageByIdAndMerchantId(session, merchant)).thenReturn(Optional.of("hi-IN"));
    }

    @Test
    void rejectsDisabledMissingProfileProductionAndMixedProfiles() {
        assertConflict(simulator(false, "SANDBOX"));
        environment.setActiveProfiles();
        assertConflict(simulator(true, "SANDBOX"));
        environment.setActiveProfiles("prod");
        assertConflict(simulator(true, "SANDBOX"));
        environment.setActiveProfiles("local", "supabase");
        assertConflict(simulator(true, "SANDBOX"));
        verifyNoInteractions(attempts, configurations);
    }

    @Test
    void rejectsNonSandboxDefaultUnknownMerchantProviderAndNonSandboxHistory() {
        assertConflict(simulator(true, "VOICE_SERVICE"));
        when(configurations.findByMerchantId(merchant))
                .thenReturn(Optional.of(new CallingConfiguration(merchant, "UNKNOWN")));
        assertConflict(simulator(true, "SANDBOX"));
        when(configurations.findByMerchantId(merchant)).thenReturn(Optional.empty());
        when(attempts.existsByCallSession_IdAndMerchantIdAndProviderNot(session, merchant, "SANDBOX"))
                .thenReturn(true);
        assertConflict(simulator(true, "SANDBOX"));
    }

    @Test
    void defaultsToSandboxForUnconfiguredMerchantAndUsesOnlyFixtureText() {
        environment.setActiveProfiles("sandbox");
        var result = simulator(true, "SANDBOX").preview(session, request);
        assertThat(result.mode()).isEqualTo(CallSimulationMode.SANDBOX_PREVIEW);
        assertThat(result.durationSeconds()).isEqualTo(52);
        assertThat(result.customerOptOutRequested()).isFalse();
        assertThat(result.transcript()).hasSize(2);
        assertThat(result.transcript().get(1).text()).startsWith("Haan");
    }

    @Test
    void overridesAreBoundToPreviewAndWhitespaceUsesDefaults() {
        var service = simulator(true, "SANDBOX");
        var result = service.preview(session, new SimulateCallOutcomeRequest(
                CallOutcome.REJECTED, 600, "en-IN", "  Demo utterance  ", "  Demo summary  ", true));
        assertThat(result.durationSeconds()).isEqualTo(600);
        assertThat(result.customerOptOutRequested()).isTrue();
        assertThat(result.summary()).isEqualTo("Demo summary");
        assertThat(result.transcript().get(1).text()).isEqualTo("Demo utterance");

        var defaults = service.preview(session, new SimulateCallOutcomeRequest(
                CallOutcome.REJECTED, 0, "en-IN", " ", " ", false));
        assertThat(defaults.durationSeconds()).isZero();
        assertThat(defaults.summary()).contains("denied");
        assertThat(defaults.transcript().get(1).text()).isEqualTo("I did not place this order.");
    }

    private CallingSimulatorService simulator(boolean enabled, String provider) {
        return new CallingSimulatorService(sessions, attempts, configurations,
                new CallingProperties(null, provider, null, UUID.randomUUID().toString(), null, null, null, null),
                tenantAuth, environment, enabled);
    }

    private void assertConflict(CallingSimulatorService service) {
        assertThatThrownBy(() -> service.preview(session, request))
                .isInstanceOfSatisfying(OrdexaException.class,
                        failure -> assertThat(failure.getHttpStatus()).isEqualTo(HttpStatus.CONFLICT));
    }
}
