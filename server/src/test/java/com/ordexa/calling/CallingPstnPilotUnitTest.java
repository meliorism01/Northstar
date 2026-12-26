package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.entity.CallingConfiguration;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.pilot.PstnPilotController;
import com.ordexa.calling.pilot.PstnPilotDtos.EmergencyShutdownRequest;
import com.ordexa.calling.pilot.PstnPilotDtos.PilotOutcomeEvaluationRequest;
import com.ordexa.calling.pilot.PstnPilotDtos.StartPilotCallRequest;
import com.ordexa.calling.pilot.PstnPilotService;
import com.ordexa.calling.repository.CallBusinessActionRepository;
import com.ordexa.calling.repository.CallingConfigurationRepository;
import com.ordexa.calling.repository.CustomerCallingPreferenceRepository;
import com.ordexa.calling.service.CallingIntentPolicy;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.membership.entity.MerchantRole;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import com.sun.net.httpserver.HttpServer;
import java.math.BigDecimal;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

class CallingPstnPilotUnitTest {

    private final UUID merchantId = UUID.randomUUID();
    private final UUID adminUserId = UUID.randomUUID();
    private final Clock dayClock = Clock.fixed(Instant.parse("2026-12-19T06:00:00Z"), ZoneOffset.UTC); // 11:30 IST
    private final Clock nightClock = Clock.fixed(Instant.parse("2026-12-19T17:00:00Z"), ZoneOffset.UTC); // 22:30 IST
    private final ObjectMapper objectMapper = new ObjectMapper().findAndRegisterModules();

    @BeforeEach
    void setTenant() {
        TenantContextHolder.setContext(new TenantContext(
                adminUserId,
                "admin@test.local",
                "Admin",
                UUID.randomUUID(),
                merchantId,
                "Pilot Merchant",
                "pilot-merchant",
                MerchantRole.ADMIN));
    }

    @AfterEach
    void clearTenant() {
        TenantContextHolder.clear();
    }

    @Test
    void pilotServiceEnforcesProdBlockAllowlistDndBudgetProvisionalOptOutGatewayForwardAndLifecycleBranches()
            throws Exception {
        CallingConfigurationRepository cfgRepo = mock(CallingConfigurationRepository.class);
        CustomerRepository custRepo = mock(CustomerRepository.class);
        CustomerCallingPreferenceRepository prefRepo = mock(CustomerCallingPreferenceRepository.class);
        CallBusinessActionRepository actRepo = mock(CallBusinessActionRepository.class);
        CallingIntentPolicy intentPolicy = new CallingIntentPolicy();
        String secret = "wh_unit_pilot_secret_min_32_characters_long_01";

        // 1. Production profile block
        MockEnvironment prodEnv = new MockEnvironment();
        prodEnv.setActiveProfiles("production");
        CallingProperties baseProps = new CallingProperties(
                true, "SANDBOX", "default", "http://127.0.0.1:1", secret, false, 15000L, 15, 5);
        WebhookSignatureVerifier baseSigner = new WebhookSignatureVerifier(baseProps, dayClock);
        PstnPilotService prodSvc = new PstnPilotService(
                baseProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                baseSigner, objectMapper, prodEnv, dayClock,
                "+919876543210", 90, new BigDecimal("5.00"), new BigDecimal("3.00"), false);
        assertThatThrownBy(prodSvc::getReadiness).isInstanceOf(OrdexaException.class);

        // 2. Invalid / multi-number / empty allowlist blocks admission
        MockEnvironment devEnv = new MockEnvironment();
        devEnv.setActiveProfiles("local");
        for (String badAllow : new String[] { "", "+919876543210,+919876543211", "+14155552671", "invalid" }) {
            PstnPilotService badAllowSvc = new PstnPilotService(
                    baseProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                    baseSigner, objectMapper, devEnv, dayClock,
                    badAllow, 90, new BigDecimal("5.00"), new BigDecimal("3.00"), false);
            assertThat(badAllowSvc.getReadiness().allowlistValid()).isFalse();
            assertThatThrownBy(() -> badAllowSvc.admitPilotCall(
                    new StartPilotCallRequest("+919876543210", true, "en-IN", 60, null)))
                    .isInstanceOf(OrdexaException.class);
        }

        // 3. Invalid language & DND quiet-hours block & zero budget block & provisional opt-out block
        CallingConfiguration cfg = new CallingConfiguration(merchantId, "SANDBOX");
        when(cfgRepo.findByMerchantId(merchantId)).thenReturn(Optional.of(cfg));

        PstnPilotService nightSvc = new PstnPilotService(
                baseProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                new WebhookSignatureVerifier(baseProps, nightClock), objectMapper, devEnv, nightClock,
                "+919876543210", 90, new BigDecimal("5.00"), new BigDecimal("3.00"), false);
        assertThatThrownBy(() -> nightSvc.admitPilotCall(
                new StartPilotCallRequest("+919876543210", true, "fr-FR", null, null)))
                .isInstanceOf(OrdexaException.class);
        assertThatThrownBy(() -> nightSvc.admitPilotCall(
                new StartPilotCallRequest("+919876543210", true, null, null, null)))
                .isInstanceOf(OrdexaException.class);

        PstnPilotService zeroBudgetSvc = new PstnPilotService(
                baseProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                baseSigner, objectMapper, devEnv, dayClock,
                "+919876543210", 90, BigDecimal.ZERO, new BigDecimal("3.00"), false);
        assertThatThrownBy(() -> zeroBudgetSvc.admitPilotCall(
                new StartPilotCallRequest("+919876543210", true, "hi-IN", null, null)))
                .isInstanceOf(OrdexaException.class);

        Customer provOptCust = new Customer(UUID.randomUUID(), merchantId, "Dev", "+919876543210", null);
        when(custRepo.findByMerchantIdOrderByCreatedAtDesc(merchantId)).thenReturn(List.of(provOptCust));
        when(prefRepo.findByMerchantIdAndCustomerId(merchantId, provOptCust.getId())).thenReturn(Optional.empty());
        when(actRepo.existsByMerchantIdAndCustomerIdAndProvisionalOptOutActiveTrue(merchantId, provOptCust.getId()))
                .thenReturn(true);
        PstnPilotService provOptSvc = new PstnPilotService(
                baseProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                baseSigner, objectMapper, devEnv, dayClock,
                "+919876543210", 90, new BigDecimal("5.00"), new BigDecimal("3.00"), false);
        assertThatThrownBy(() -> provOptSvc.admitPilotCall(
                new StartPilotCallRequest("+919876543210", true, "hi-IN", null, null)))
                .isInstanceOf(OrdexaException.class);

        // 4. Gateway HTTP forwarding (202 success, 403 rejection, unreachable) + Controller + Double-close & Abort
        when(custRepo.findByMerchantIdOrderByCreatedAtDesc(merchantId)).thenReturn(List.of());
        AtomicInteger gwStatus = new AtomicInteger(202);
        HttpServer gw = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        gw.createContext("/v1/dev/pstn-pilot/readiness", ex -> {
            byte[] body = "{\"gatewayPilotEnabled\":true}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(gwStatus.get() >= 400 ? 404 : 200, body.length);
            ex.getResponseBody().write(body);
            ex.close();
        });
        gw.createContext("/v1/dev/pstn-pilot/originate", ex -> {
            byte[] body = "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(gwStatus.get(), body.length);
            ex.getResponseBody().write(body);
            ex.close();
        });
        gw.start();
        try {
            String gwUrl = "http://127.0.0.1:" + gw.getAddress().getPort();
            CallingProperties gwProps = new CallingProperties(
                    true, "SANDBOX", null, gwUrl, secret, false, 15000L, 15, 5);
            WebhookSignatureVerifier gwSigner = new WebhookSignatureVerifier(gwProps, dayClock);

            // Gateway 403 rejection
            gwStatus.set(403);
            PstnPilotService rejectGwSvc = new PstnPilotService(
                    gwProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                    gwSigner, objectMapper, devEnv, dayClock,
                    "+919876543210", 90, new BigDecimal("10.00"), new BigDecimal("3.00"), true);
            assertThat(rejectGwSvc.getReadiness().gatewayPilotReadiness()).containsEntry("gatewayPilotEnabled", false);
            assertThatThrownBy(() -> rejectGwSvc.admitPilotCall(
                    new StartPilotCallRequest("+919876543210", true, "en-IN", null, null)))
                    .isInstanceOf(OrdexaException.class);

            // Gateway 202 success + Controller methods + Confirmed dialogue + Duplicate evaluation 409 + Missing 404
            gwStatus.set(202);
            PstnPilotService okGwSvc = new PstnPilotService(
                    gwProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                    gwSigner, objectMapper, devEnv, dayClock,
                    "+919876543210", 90, new BigDecimal("10.00"), new BigDecimal("3.00"), true);
            PstnPilotController controller = new PstnPilotController(okGwSvc, dayClock);
            assertThat(controller.getReadiness().getBody().data().gatewayPilotReadiness())
                    .containsEntry("gatewayPilotEnabled", true);

            var created = controller.startPilotCall(
                    new StartPilotCallRequest("+919876543210", true, "en-IN", 60, new BigDecimal("3.00")))
                    .getBody().data();
            assertThatThrownBy(() -> controller.evaluatePilotOutcome(
                    UUID.randomUUID(),
                    new PilotOutcomeEvaluationRequest(OutcomeProposal.Intent.NO_ANSWER, false, null, null, null)))
                    .isInstanceOf(OrdexaException.class);

            OffsetDateTime t0 = OffsetDateTime.now(dayClock);
            var eval = controller.evaluatePilotOutcome(
                    created.sessionId(),
                    new PilotOutcomeEvaluationRequest(
                            OutcomeProposal.Intent.CONFIRMED,
                            false,
                            null,
                            null,
                            List.of(
                                    new OutcomeProposal.Turn(0, "AGENT",
                                            "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name and order reference. Never share OTPs.",
                                            "en-IN", null, t0),
                                    new OutcomeProposal.Turn(1, "CUSTOMER", "Rohan Verma PILOT-ORD-472951", "en-IN", BigDecimal.ONE, t0),
                                    new OutcomeProposal.Turn(2, "AGENT",
                                            "Thank you. Your COD order from Kaveri Crafts for Handwoven Cotton Kurta Set totals INR 1499.00. Would you like to confirm this order?",
                                            "en-IN", null, t0),
                                    new OutcomeProposal.Turn(3, "CUSTOMER", "Yes, confirm my order.", "en-IN", BigDecimal.ONE, t0))))
                    .getBody().data();
            // Phase 4D.3 supervised pilot safety: NEVER auto-executes confirmation; records proposal for human review!
            assertThat(eval.canonicalMutationPrevented()).isTrue();
            assertThat(eval.finalDecision().decision()).isEqualTo(
                    com.ordexa.calling.dto.OutcomeDecision.Category.REQUIRES_HUMAN_REVIEW);
            assertThat(eval.finalDecision().reason()).isEqualTo(
                    com.ordexa.calling.dto.OutcomeDecision.Reason.SUPERVISED_PILOT_REVIEW_ONLY);
            assertThat(eval.finalDecision().applied()).isFalse();
            assertThat(eval.finalDecision().reviewRequired()).isTrue();
            assertThat(eval.reviewRecord()).isNotNull();
            assertThat(eval.reviewRecord().proposedReason()).isEqualTo(
                    com.ordexa.calling.dto.OutcomeDecision.Reason.EXPLICIT_CONFIRMATION);
            assertThat(eval.reviewRecord().automaticExecutionPrevented()).isTrue();
            assertThat(eval.reviewRecord().humanReviewRequired()).isTrue();

            assertThatThrownBy(() -> controller.evaluatePilotOutcome(
                    created.sessionId(),
                    new PilotOutcomeEvaluationRequest(OutcomeProposal.Intent.NO_ANSWER, false, null, null, null)))
                    .isInstanceOf(OrdexaException.class);

            // Manual single-session termination endpoint + opt-out suppression check
            PstnPilotService termSvc = new PstnPilotService(
                    gwProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                    gwSigner, objectMapper, devEnv, dayClock,
                    "+919876543210", 90, new BigDecimal("10.00"), new BigDecimal("3.00"), true);
            PstnPilotController termCtrl = new PstnPilotController(termSvc, dayClock);
            var termSess = termCtrl.startPilotCall(new StartPilotCallRequest("+919876543210", true, "en-IN", null, null))
                    .getBody().data();
            var terminated = termCtrl.terminatePilotSession(termSess.sessionId(),
                    new com.ordexa.calling.pilot.PstnPilotDtos.TerminatePilotSessionRequest("Manual test stop"))
                    .getBody().data();
            assertThat(terminated.status()).isEqualTo("TERMINATED_BY_OPERATOR_NO_REDIAL");
            assertThat(terminated.canonicalMutationPrevented()).isTrue();
            assertThatThrownBy(() -> termCtrl.terminatePilotSession(termSess.sessionId(), null))
                    .isInstanceOf(OrdexaException.class);
            assertThatThrownBy(() -> termCtrl.terminatePilotSession(UUID.randomUUID(), null))
                    .isInstanceOf(OrdexaException.class);

            // Emergency shutdown while a session is active aborts it cleanly
            PstnPilotService abortSvc = new PstnPilotService(
                    gwProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                    gwSigner, objectMapper, devEnv, dayClock,
                    "+919876543210", 90, new BigDecimal("10.00"), new BigDecimal("3.00"), true);
            PstnPilotController abortCtrl = new PstnPilotController(abortSvc, dayClock);
            abortCtrl.startPilotCall(new StartPilotCallRequest("+919876543210", true, "hi-IN", null, null));
            var halted = abortCtrl.triggerEmergencyShutdown(new EmergencyShutdownRequest("   ")).getBody().data();
            assertThat(halted.emergencyShutdownActive()).isTrue();
            assertThat(halted.activeOrLastSession().status()).isEqualTo("ABORTED_EMERGENCY_SHUTDOWN");
        } finally {
            gw.stop(0);
        }

        // Unreachable gateway during forward throws clean OrdexaException
        PstnPilotService unreachableSvc = new PstnPilotService(
                baseProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                baseSigner, objectMapper, devEnv, dayClock,
                "+919876543210", 90, new BigDecimal("10.00"), new BigDecimal("3.00"), true);
        assertThatThrownBy(() -> unreachableSvc.admitPilotCall(
                new StartPilotCallRequest("+919876543210", true, "en-IN", null, null)))
                .isInstanceOf(OrdexaException.class);

        // Additional guard branches: "prod" profile, null constructor defaults, cfg=null, non-matching/eligible customer,
        // reservation > budgetLimit, cross-merchant session lookup, and null emergency-shutdown request
        MockEnvironment shortProdEnv = new MockEnvironment();
        shortProdEnv.setActiveProfiles("prod");
        PstnPilotService shortProdSvc = new PstnPilotService(
                baseProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                baseSigner, objectMapper, shortProdEnv, dayClock,
                null, 5, null, null, false);
        assertThatThrownBy(shortProdSvc::getReadiness).isInstanceOf(OrdexaException.class);

        when(cfgRepo.findByMerchantId(merchantId)).thenReturn(Optional.empty());
        Customer otherCust = new Customer(UUID.randomUUID(), merchantId, "Other", "+919811000000", null);
        Customer cleanCust = new Customer(UUID.randomUUID(), merchantId, "Clean", "+919876543210", null);
        when(custRepo.findByMerchantIdOrderByCreatedAtDesc(merchantId)).thenReturn(List.of(otherCust, cleanCust));
        when(prefRepo.findByMerchantIdAndCustomerId(merchantId, cleanCust.getId())).thenReturn(Optional.empty());
        when(actRepo.existsByMerchantIdAndCustomerIdAndProvisionalOptOutActiveTrue(merchantId, cleanCust.getId()))
                .thenReturn(false);

        PstnPilotService edgeSvc = new PstnPilotService(
                baseProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                baseSigner, objectMapper, devEnv, dayClock,
                " +919876543210 , ", 90, new BigDecimal("5.00"), new BigDecimal("3.00"), false);
        PstnPilotController edgeCtrl = new PstnPilotController(edgeSvc, dayClock);
        assertThatThrownBy(() -> edgeSvc.admitPilotCall(
                new StartPilotCallRequest("invalid-phone", true, "   ", null, null)))
                .isInstanceOf(OrdexaException.class);
        assertThatThrownBy(() -> edgeSvc.admitPilotCall(
                new StartPilotCallRequest("+919876543210", true, "   ", null, new BigDecimal("99.00"))))
                .isInstanceOf(OrdexaException.class);
        var edgeAdmitted = edgeSvc.admitPilotCall(
                new StartPilotCallRequest("+919876543210", true, "   ", null, null));
        TenantContextHolder.setContext(new TenantContext(
                adminUserId, "admin@test.local", "Admin", UUID.randomUUID(),
                UUID.randomUUID(), "Other Merchant", "other-merchant", MerchantRole.ADMIN));
        assertThatThrownBy(() -> edgeSvc.evaluatePilotOutcome(
                edgeAdmitted.sessionId(),
                new PilotOutcomeEvaluationRequest(OutcomeProposal.Intent.NO_ANSWER, null, null, null, null)))
                .isInstanceOf(OrdexaException.class);
        setTenant();

        PstnPilotService idleStopSvc = new PstnPilotService(
                baseProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                baseSigner, objectMapper, devEnv, dayClock,
                "+919876543210", 90, new BigDecimal("5.00"), new BigDecimal("3.00"), false);
        assertThat(new PstnPilotController(idleStopSvc, dayClock).triggerEmergencyShutdown(null)
                .getBody().data().emergencyShutdownActive()).isTrue();
    }
}
