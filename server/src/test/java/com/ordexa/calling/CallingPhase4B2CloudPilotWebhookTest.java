package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.controller.CallingWebhookController;
import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextRequest;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.lab.VoiceLabController;
import com.ordexa.calling.lab.VoiceLabService;
import com.ordexa.calling.pilot.PstnPilotDtos.StartPilotCallRequest;
import com.ordexa.calling.pilot.PstnPilotService;
import com.ordexa.calling.repository.CallBusinessActionRepository;
import com.ordexa.calling.repository.CallingConfigurationRepository;
import com.ordexa.calling.repository.CustomerCallingPreferenceRepository;
import com.ordexa.calling.service.CallingIntentPolicy;
import com.ordexa.calling.service.CallingWorkflowService;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.membership.entity.MerchantRole;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import com.sun.net.httpserver.HttpServer;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import java.math.BigDecimal;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

class CallingPhase4B2CloudPilotWebhookTest {

    private static final String WH_SECRET = "wh_phase4b2_java_webhook_secret_min_32_bytes_01";
    private static final String EV_SECRET = "ev_phase4b2_java_evidence_secret_min_32_bytes_02";

    private final UUID merchantId = UUID.randomUUID();
    private final UUID adminUserId = UUID.randomUUID();
    private final Clock clock = Clock.fixed(Instant.parse("2026-12-20T06:30:00Z"), ZoneOffset.UTC);
    private final ObjectMapper objectMapper = new ObjectMapper().findAndRegisterModules();
    private final Validator validator = Validation.buildDefaultValidatorFactory().getValidator();

    @BeforeEach
    void setUpTenant() {
        TenantContextHolder.setContext(new TenantContext(
                adminUserId,
                "admin@northstar.local",
                "Admin",
                UUID.randomUUID(),
                merchantId,
                "Northstar Pilot",
                "northstar-pilot",
                MerchantRole.ADMIN));
    }

    @AfterEach
    void tearDownTenant() {
        TenantContextHolder.clear();
    }

    @Test
    void webhookControllerRoutesPilotRoomsToPstnPilotServiceWithZeroCanonicalWorkflowCallsAndSupportsSpokenPilotRef()
            throws Exception {
        CallingWorkflowService canonicalWorkflow = mock(CallingWorkflowService.class);
        CallingConfigurationRepository cfgRepo = mock(CallingConfigurationRepository.class);
        CustomerRepository custRepo = mock(CustomerRepository.class);
        CustomerCallingPreferenceRepository prefRepo = mock(CustomerCallingPreferenceRepository.class);
        CallBusinessActionRepository actRepo = mock(CallBusinessActionRepository.class);
        when(cfgRepo.findByMerchantId(merchantId)).thenReturn(Optional.empty());
        when(custRepo.findByMerchantIdOrderByCreatedAtDesc(merchantId)).thenReturn(List.of());

        AtomicReference<String> emergencyStopPayload = new AtomicReference<>();
        AtomicReference<String> preflightPayload = new AtomicReference<>();
        HttpServer gw = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        gw.createContext("/v1/dev/pstn-pilot/originate", ex -> {
            byte[] resp = "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(202, resp.length);
            ex.getResponseBody().write(resp);
            ex.close();
        });
        gw.createContext("/v1/dev/pstn-pilot/readiness", ex -> {
            byte[] resp = "{\"gatewayPilotEnabled\":true}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(200, resp.length);
            ex.getResponseBody().write(resp);
            ex.close();
        });
        gw.createContext("/v1/dev/pstn-pilot/emergency-stop", ex -> {
            emergencyStopPayload.set(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] resp = "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(200, resp.length);
            ex.getResponseBody().write(resp);
            ex.close();
        });
        gw.createContext("/v1/dev/voice-lab/telephony-preflight", ex -> {
            preflightPayload.set(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] resp = "{\"ok\":true,\"preflight\":{\"overallStatus\":\"PROVIDER_ELIGIBILITY_UNVERIFIED\"}}"
                    .getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(200, resp.length);
            ex.getResponseBody().write(resp);
            ex.close();
        });
        gw.start();

        try {
            String gwUrl = "http://127.0.0.1:" + gw.getAddress().getPort();
            CallingProperties props = new CallingProperties(
                    true, "SANDBOX", "default", gwUrl, WH_SECRET, false, 15000L, 15, 5);
            WebhookSignatureVerifier verifier = new WebhookSignatureVerifier(props, clock);
            CallingIntentPolicy intentPolicy = new CallingIntentPolicy();
            MockEnvironment env = new MockEnvironment().withProperty("spring.profiles.active", "local");
            env.setActiveProfiles("local");

            PstnPilotService pilotService = new PstnPilotService(
                    props, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                    verifier, objectMapper, env, clock,
                    "+919876543210", 90, new BigDecimal("5.00"), new BigDecimal("3.50"), true);
            VoiceLabService labService = new VoiceLabService(
                    props, verifier, intentPolicy, objectMapper, env, clock, 90);
            VoiceLabController labController = new VoiceLabController(labService, clock);

            // Verify Voice Lab read-only telephony preflight proxy endpoint
            var pfResp = labController.getTelephonyPreflight(true).getBody().data();
            assertThat(pfResp).containsEntry("ok", true);
            assertThat(preflightPayload.get()).contains("\"liveCloud\":true");

            CallingWebhookController webhookController = new CallingWebhookController(
                    verifier, canonicalWorkflow, objectMapper, validator, clock, props,
                    EV_SECRET, Optional.of(labService), Optional.of(pilotService));

            assertThat(pilotService.isPilotRoom("northstar-pilot-default-123")).isTrue();
            assertThat(pilotService.isPilotRoom("voice-lab-123")).isFalse();
            assertThat(pilotService.isPilotRoom(null)).isFalse();

            // Admit synthetic pilot call
            var session = pilotService.admitPilotCall(
                    new StartPilotCallRequest("+919876543210", true, "en-IN", 60, new BigDecimal("3.50")));
            UUID syntheticOrderId = UUID.nameUUIDFromBytes("PILOT-ORD-472951".getBytes(StandardCharsets.UTF_8));
            OffsetDateTime t0 = OffsetDateTime.now(clock);
            long ts = clock.instant().getEpochSecond();

            // 1. Test spoken compound `pilot dash ord dash ...` recipient context verification via webhook controller
            List<String> spokenPilotVariants = List.of(
                    "My name is Rohan Verma order reference pilot dash ord dash four seven two nine five one",
                    "Rohan Verma pilot ord 472951",
                    "मेरा नाम Rohan Verma है पायलट डैश ओ आर डी डैश चार सात दो नौ पाँच एक");
            for (String spokenUtt : spokenPilotVariants) {
                RecipientContextRequest ctxReq = new RecipientContextRequest(
                        "ctx-" + UUID.randomUUID(),
                        2,
                        merchantId,
                        syntheticOrderId,
                        session.sessionId(),
                        session.callAttemptId(),
                        "VOICE_SERVICE",
                        "default",
                        "LIVE",
                        session.providerCallId(),
                        session.roomName(),
                        t0,
                        List.of(
                                new OutcomeProposal.Turn(0, "AGENT",
                                        "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name and order reference. Never share OTPs.",
                                        "en-IN", null, t0),
                                new OutcomeProposal.Turn(1, "CUSTOMER", spokenUtt, "en-IN", BigDecimal.ONE, t0)));
                String rawCtx = objectMapper.writeValueAsString(ctxReq);
                String whSig = verifier.computeSignature(ts, rawCtx);
                String evSig = WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, ts, rawCtx);

                // Unattested request denied
                var unattestedCtx = webhookController.verifyRecipientContext(
                        Long.toString(ts), whSig, null, rawCtx).getBody().data();
                assertThat(unattestedCtx.verified()).isFalse();
                assertThat(unattestedCtx.reason()).isEqualTo(OutcomeDecision.Reason.UNTRUSTED_CAPTURE);

                // Attested request granted with synthetic pilot order context
                var grantedCtx = webhookController.verifyRecipientContext(
                        Long.toString(ts), whSig, evSig, rawCtx).getBody().data();
                assertThat(grantedCtx.verified()).isTrue();
                assertThat(grantedCtx.orderContext().merchantName()).isEqualTo("Kaveri Crafts");
            }

            // Wrong room / binding mismatch on pilot context
            RecipientContextRequest badCtxReq = new RecipientContextRequest(
                    "ctx-bad",
                    2,
                    merchantId,
                    syntheticOrderId,
                    UUID.randomUUID(),
                    session.callAttemptId(),
                    "VOICE_SERVICE",
                    "default",
                    "LIVE",
                    session.providerCallId(),
                    session.roomName(),
                    t0,
                    List.of(
                            new OutcomeProposal.Turn(0, "AGENT",
                                    "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name and order reference. Never share OTPs.",
                                    "en-IN", null, t0),
                            new OutcomeProposal.Turn(1, "CUSTOMER", "Rohan Verma PILOT-ORD-472951", "en-IN", BigDecimal.ONE, t0)));
            String rawBadCtx = objectMapper.writeValueAsString(badCtxReq);
            var deniedBadCtx = webhookController.verifyRecipientContext(
                    Long.toString(ts),
                    verifier.computeSignature(ts, rawBadCtx),
                    WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, ts, rawBadCtx),
                    rawBadCtx).getBody().data();
            assertThat(deniedBadCtx.verified()).isFalse();
            assertThat(deniedBadCtx.reason()).isEqualTo(OutcomeDecision.Reason.BINDING_MISMATCH);

            // Failed identity utterance on pilot context
            RecipientContextRequest wrongPersonReq = new RecipientContextRequest(
                    "ctx-wrong",
                    2,
                    merchantId,
                    syntheticOrderId,
                    session.sessionId(),
                    session.callAttemptId(),
                    "VOICE_SERVICE",
                    "default",
                    "LIVE",
                    session.providerCallId(),
                    session.roomName(),
                    t0,
                    List.of(
                            new OutcomeProposal.Turn(0, "AGENT",
                                    "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name and order reference. Never share OTPs.",
                                    "en-IN", null, t0),
                            new OutcomeProposal.Turn(1, "CUSTOMER", "Someone Else ORD-000000", "en-IN", BigDecimal.ONE, t0)));
            String rawWrongCtx = objectMapper.writeValueAsString(wrongPersonReq);
            var deniedWrongCtx = webhookController.verifyRecipientContext(
                    Long.toString(ts),
                    verifier.computeSignature(ts, rawWrongCtx),
                    WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, ts, rawWrongCtx),
                    rawWrongCtx).getBody().data();
            assertThat(deniedWrongCtx.verified()).isFalse();

            // 2. Outcome proposal webhook for `northstar-pilot-*`: unattested rejected, attested authorized, replay deduplicated, second event closed
            OutcomeProposal proposal = new OutcomeProposal(
                    "evt-pilot-confirm-1",
                    "CALL_COMPLETED",
                    session.sessionId(),
                    session.callAttemptId(),
                    session.providerCallId(),
                    session.roomName(),
                    OutcomeProposal.Intent.CONFIRMED,
                    22,
                    null,
                    null,
                    null,
                    false,
                    null,
                    List.of(
                            new OutcomeProposal.Turn(0, "AGENT",
                                    "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name and order reference. Never share OTPs.",
                                    "en-IN", null, t0),
                            new OutcomeProposal.Turn(1, "CUSTOMER",
                                    "Rohan Verma pilot ord 472951",
                                    "en-IN", BigDecimal.ONE, t0),
                            new OutcomeProposal.Turn(2, "AGENT",
                                    "Thank you. Your COD order from Kaveri Crafts for Handwoven Cotton Kurta Set totals INR 1499.00. Would you like to confirm this order?",
                                    "en-IN", null, t0),
                            new OutcomeProposal.Turn(3, "CUSTOMER",
                                    "Yes, confirm my order.",
                                    "en-IN", BigDecimal.ONE, t0)),
                    2,
                    merchantId,
                    syntheticOrderId,
                    "VOICE_SERVICE",
                    "default",
                    "LIVE",
                    t0,
                    null,
                    new OutcomeProposal.ActionProposal(
                            OutcomeProposal.ActionType.COD_CONFIRMATION,
                            "AWAITING_DECISION",
                            "FAST_PATH",
                            null,
                            false,
                            0,
                            0));
            String rawProp = objectMapper.writeValueAsString(proposal);
            String propWhSig = verifier.computeSignature(ts, rawProp);
            String propEvSig = WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, ts, rawProp);

            // Unattested outcome rejected without closing session
            var unattestedOut = webhookController.receiveProviderWebhook(
                    Long.toString(ts), propWhSig, null, rawProp).getBody().data();
            assertThat(unattestedOut.decision()).isEqualTo(OutcomeDecision.Category.REJECTED);
            assertThat(unattestedOut.reason()).isEqualTo(OutcomeDecision.Reason.UNTRUSTED_CAPTURE);

            // Phase 4D.3 supervised pilot guarantee: attested confirmation is evaluated in-memory,
            // downgraded to REQUIRES_HUMAN_REVIEW / SUPERVISED_PILOT_REVIEW_ONLY, and NEVER auto-applied!
            var authorizedOut = webhookController.receiveProviderWebhook(
                    Long.toString(ts), propWhSig, propEvSig, rawProp).getBody().data();
            assertThat(authorizedOut.decision()).isEqualTo(OutcomeDecision.Category.REQUIRES_HUMAN_REVIEW);
            assertThat(authorizedOut.reason()).isEqualTo(OutcomeDecision.Reason.SUPERVISED_PILOT_REVIEW_ONLY);
            assertThat(authorizedOut.applied()).isFalse();
            assertThat(authorizedOut.reviewRequired()).isTrue();
            var lastPilotSnap = pilotService.getReadiness().activeOrLastSession();
            assertThat(lastPilotSnap.canonicalMutationPrevented()).isTrue();
            assertThat(lastPilotSnap.reviewRecord()).isNotNull();
            assertThat(lastPilotSnap.reviewRecord().proposedReason()).isEqualTo(OutcomeDecision.Reason.EXPLICIT_CONFIRMATION);
            assertThat(lastPilotSnap.reviewRecord().automaticExecutionPrevented()).isTrue();

            // Exact replay returns DUPLICATE
            var replayOut = webhookController.receiveProviderWebhook(
                    Long.toString(ts), propWhSig, propEvSig, rawProp).getBody().data();
            assertThat(replayOut.decision()).isEqualTo(OutcomeDecision.Category.DUPLICATE);

            // Subsequent distinct event on closed pilot session returns STALE_OR_CONFLICTING / ATTEMPT_CLOSED
            OutcomeProposal secondProp = new OutcomeProposal(
                    "evt-pilot-late-2",
                    "CALL_COMPLETED",
                    session.sessionId(),
                    session.callAttemptId(),
                    session.providerCallId(),
                    session.roomName(),
                    OutcomeProposal.Intent.NO_ANSWER,
                    0,
                    null, null, null, false, null, List.of(), 2,
                    merchantId, syntheticOrderId, "VOICE_SERVICE", "default", "LIVE", t0, null, null);
            String rawSecond = objectMapper.writeValueAsString(secondProp);
            var closedOut = webhookController.receiveProviderWebhook(
                    Long.toString(ts),
                    verifier.computeSignature(ts, rawSecond),
                    WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, ts, rawSecond),
                    rawSecond).getBody().data();
            assertThat(closedOut.decision()).isEqualTo(OutcomeDecision.Category.STALE_OR_CONFLICTING);
            assertThat(closedOut.reason()).isEqualTo(OutcomeDecision.Reason.ATTEMPT_CLOSED);

            // Exercise all individual field-mismatch branches on matchesPilotSession + emergencyShutdown branch
            for (RecipientContextRequest mismatchReq : List.of(
                    new RecipientContextRequest("ctx-m1", 2, UUID.randomUUID(), syntheticOrderId, session.sessionId(),
                            session.callAttemptId(), "VOICE_SERVICE", "default", "LIVE", session.providerCallId(), session.roomName(), t0,
                            List.of(new OutcomeProposal.Turn(0, "AGENT", "Hi", "en-IN", null, t0))),
                    new RecipientContextRequest("ctx-m2", 2, merchantId, UUID.randomUUID(), session.sessionId(),
                            session.callAttemptId(), "VOICE_SERVICE", "default", "LIVE", session.providerCallId(), session.roomName(), t0,
                            List.of(new OutcomeProposal.Turn(0, "AGENT", "Hi", "en-IN", null, t0))),
                    new RecipientContextRequest("ctx-m3", 2, merchantId, syntheticOrderId, session.sessionId(),
                            UUID.randomUUID(), "VOICE_SERVICE", "default", "LIVE", session.providerCallId(), session.roomName(), t0,
                            List.of(new OutcomeProposal.Turn(0, "AGENT", "Hi", "en-IN", null, t0))),
                    new RecipientContextRequest("ctx-m4", 2, merchantId, syntheticOrderId, session.sessionId(),
                            session.callAttemptId(), "VOICE_SERVICE", "default", "LIVE", "wrong-call", session.roomName(), t0,
                            List.of(new OutcomeProposal.Turn(0, "AGENT", "Hi", "en-IN", null, t0))),
                    new RecipientContextRequest("ctx-m5", 2, merchantId, syntheticOrderId, session.sessionId(),
                            session.callAttemptId(), "VOICE_SERVICE", "default", "LIVE", session.providerCallId(), "northstar-pilot-other", t0,
                            List.of(new OutcomeProposal.Turn(0, "AGENT", "Hi", "en-IN", null, t0))))) {
                assertThat(pilotService.handlePilotRecipientContext(mismatchReq, true).verified()).isFalse();
            }
            assertThat(labController.getTelephonyPreflight(false).getBody().data()).containsEntry("ok", true);

            // 3. Emergency shutdown propagates to gateway (including active roomName when admitted)
            PstnPilotService activePilotSvc = new PstnPilotService(
                    props, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                    verifier, objectMapper, env, clock,
                    "+919876543210", 90, new BigDecimal("5.00"), new BigDecimal("3.50"), true);
            var activeSess = activePilotSvc.admitPilotCall(
                    new StartPilotCallRequest("+919876543210", true, "hi-IN", 60, new BigDecimal("3.50")));
            activePilotSvc.triggerEmergencyShutdown("Immediate test kill-switch");
            assertThat(emergencyStopPayload.get()).contains(activeSess.roomName());
            assertThat(emergencyStopPayload.get()).contains("Immediate test kill-switch");
            assertThat(activePilotSvc.handlePilotRecipientContext(badCtxReq, true).verified()).isFalse();

            // Unreachable gateway during emergency shutdown does not throw
            CallingProperties deadGwProps = new CallingProperties(
                    true, "SANDBOX", "default", "http://127.0.0.1:1", WH_SECRET, false, 15000L, 15, 5);
            PstnPilotService deadGwStopSvc = new PstnPilotService(
                    deadGwProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                    new WebhookSignatureVerifier(deadGwProps, clock), objectMapper, env, clock,
                    "+919876543210", 90, new BigDecimal("5.00"), new BigDecimal("3.50"), true);
            assertThat(deadGwStopSvc.triggerEmergencyShutdown("Unreachable gw test").emergencyShutdownActive()).isTrue();

            // 4. Fail-closed when `northstar-pilot-*` webhook arrives while PstnPilotService is disabled (Optional.empty())
            CallingWebhookController disabledPilotController = new CallingWebhookController(
                    verifier, canonicalWorkflow, objectMapper, validator, clock, props,
                    EV_SECRET, Optional.empty(), Optional.empty());
            var disabledCtx = disabledPilotController.verifyRecipientContext(
                    Long.toString(ts),
                    verifier.computeSignature(ts, rawBadCtx),
                    WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, ts, rawBadCtx),
                    rawBadCtx).getBody().data();
            assertThat(disabledCtx.verified()).isFalse();
            assertThat(disabledCtx.reason()).isEqualTo(OutcomeDecision.Reason.BINDING_MISMATCH);

            var disabledOut = disabledPilotController.receiveProviderWebhook(
                    Long.toString(ts), propWhSig, propEvSig, rawProp).getBody().data();
            assertThat(disabledOut.decision()).isEqualTo(OutcomeDecision.Category.REJECTED);
            assertThat(disabledOut.reason()).isEqualTo(OutcomeDecision.Reason.BINDING_MISMATCH);

            // ZERO calls ever touched canonical CallingWorkflowService!
            verifyNoInteractions(canonicalWorkflow);
        } finally {
            gw.stop(0);
        }
    }

    @Test
    void ambiguousGateway503LocksOutRedialsAndTracksRoomForEmergencyShutdownWhilePreDial422ReleasesAttempt()
            throws Exception {
        CallingConfigurationRepository cfgRepo = mock(CallingConfigurationRepository.class);
        CustomerRepository custRepo = mock(CustomerRepository.class);
        CustomerCallingPreferenceRepository prefRepo = mock(CustomerCallingPreferenceRepository.class);
        CallBusinessActionRepository actRepo = mock(CallBusinessActionRepository.class);
        when(cfgRepo.findByMerchantId(merchantId)).thenReturn(Optional.empty());
        when(custRepo.findByMerchantIdOrderByCreatedAtDesc(merchantId)).thenReturn(List.of());

        AtomicReference<String> emergencyStopPayload = new AtomicReference<>();
        AtomicReference<Integer> originateMode = new AtomicReference<>(422);
        HttpServer gw = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        gw.createContext("/v1/dev/pstn-pilot/readiness", ex -> {
            byte[] resp = "{\"gatewayPilotEnabled\":true}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(200, resp.length);
            ex.getResponseBody().write(resp);
            ex.close();
        });
        gw.createContext("/v1/dev/pstn-pilot/emergency-stop", ex -> {
            emergencyStopPayload.set(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] resp = "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(200, resp.length);
            ex.getResponseBody().write(resp);
            ex.close();
        });
        gw.createContext("/v1/dev/pstn-pilot/originate", ex -> {
            String raw = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            var reqNode = objectMapper.readTree(raw);
            int mode = originateMode.get();
            byte[] resp;
            if (mode == 422) {
                resp = "{\"ok\":false,\"error\":\"TRUNK_NOT_FOUND\",\"preDialReleased\":true}"
                        .getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().add("Content-Type", "application/json");
                ex.sendResponseHeaders(422, resp.length);
                ex.getResponseBody().write(resp);
            } else {
                String rm = "northstar-pilot-default-" + reqNode.get("callAttemptId").asText();
                resp = ("{\"ok\":false,\"error\":\"AMBIGUOUS_PILOT_ORIGINATION\",\"roomName\":\"" + rm + "\"}")
                        .getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().add("Content-Type", "application/json");
                ex.sendResponseHeaders(503, resp.length);
                ex.getResponseBody().write(resp);
            }
            ex.close();
        });
        gw.start();

        try {
            String gwUrl = "http://127.0.0.1:" + gw.getAddress().getPort();
            CallingProperties props = new CallingProperties(
                    true, "SANDBOX", "default", gwUrl, WH_SECRET, false, 15000L, 15, 5);
            WebhookSignatureVerifier verifier = new WebhookSignatureVerifier(props, clock);
            CallingIntentPolicy intentPolicy = new CallingIntentPolicy();
            MockEnvironment env = new MockEnvironment().withProperty("spring.profiles.active", "local");
            env.setActiveProfiles("local");

            PstnPilotService svc = new PstnPilotService(
                    props, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                    verifier, objectMapper, env, clock,
                    "+919876543210", 90, new BigDecimal("6.50"), new BigDecimal("5.27"), true);

            // 1. Clean pre-dial 422 release must NOT consume the attempt or store a session
            assertThatThrownBy(() -> svc.admitPilotCall(
                    new StartPilotCallRequest("+919876543210", true, "hi-IN", 60, new BigDecimal("5.27"))))
                    .isInstanceOf(OrdexaException.class);
            assertThat(svc.getReadiness().consumedAttempts()).isEqualTo(0);
            assertThat(svc.getReadiness().activeOrLastSession()).isNull();

            // 2. Ambiguous 503 after network dial start MUST consume 1/1 attempt, track AMBIGUOUS_ORIGINATION room,
            //    block any redial attempt, and propagate roomName on emergency shutdown
            originateMode.set(503);
            assertThatThrownBy(() -> svc.admitPilotCall(
                    new StartPilotCallRequest("+919876543210", true, "hi-IN", 60, new BigDecimal("5.27"))))
                    .isInstanceOf(OrdexaException.class);
            var readinessAfter503 = svc.getReadiness();
            assertThat(readinessAfter503.consumedAttempts()).isEqualTo(1);
            assertThat(readinessAfter503.activeOrLastSession()).isNotNull();
            assertThat(readinessAfter503.activeOrLastSession().status()).isEqualTo("AMBIGUOUS_ORIGINATION");
            String trackedRoom = readinessAfter503.activeOrLastSession().roomName();
            assertThat(trackedRoom).startsWith("northstar-pilot-default-");

            // Redial must be blocked
            assertThatThrownBy(() -> svc.admitPilotCall(
                    new StartPilotCallRequest("+919876543210", true, "hi-IN", 60, new BigDecimal("5.27"))))
                    .isInstanceOf(OrdexaException.class);

            // Emergency shutdown terminates the ambiguously originated room
            var halted = svc.triggerEmergencyShutdown("Operator halt after ambiguous dial");
            assertThat(halted.activeOrLastSession().status()).isEqualTo("ABORTED_EMERGENCY_SHUTDOWN");
            assertThat(emergencyStopPayload.get()).contains(trackedRoom);

            // 3. Unparseable HTTP 500 body triggers ambiguous handling safely
            HttpServer badBodyGw = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            badBodyGw.createContext("/v1/dev/pstn-pilot/originate", ex -> {
                byte[] resp = "not-json".getBytes(StandardCharsets.UTF_8);
                ex.sendResponseHeaders(500, resp.length);
                ex.getResponseBody().write(resp);
                ex.close();
            });
            badBodyGw.start();
            try {
                CallingProperties badBodyProps = new CallingProperties(
                        true, "SANDBOX", "default", "http://127.0.0.1:" + badBodyGw.getAddress().getPort(),
                        WH_SECRET, false, 15000L, 15, 5);
                PstnPilotService badBodySvc = new PstnPilotService(
                        badBodyProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                        new WebhookSignatureVerifier(badBodyProps, clock), objectMapper, env, clock,
                        "+919876543210", 90, new BigDecimal("6.50"), new BigDecimal("5.27"), true);
                assertThatThrownBy(() -> badBodySvc.admitPilotCall(
                        new StartPilotCallRequest("+919876543210", true, "en-IN", 60, new BigDecimal("5.27"))))
                        .isInstanceOf(OrdexaException.class);
                assertThat(badBodySvc.getReadiness().consumedAttempts()).isEqualTo(1);
                assertThat(badBodySvc.getReadiness().activeOrLastSession().status()).isEqualTo("AMBIGUOUS_ORIGINATION");
            } finally {
                badBodyGw.stop(0);
            }

            // 4. Post-connect IO reset (EOF after request bytes read) locks attempt as AMBIGUOUS_ORIGINATION
            try (ServerSocket abortingServer = new ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))) {
                Thread acceptThread = new Thread(() -> {
                    try (Socket s = abortingServer.accept()) {
                        s.getInputStream().read();
                        s.setSoLinger(true, 0);
                    } catch (Exception ignored) {
                    }
                });
                acceptThread.setDaemon(true);
                acceptThread.start();
                CallingProperties abortProps = new CallingProperties(
                        true, "SANDBOX", "default", "http://127.0.0.1:" + abortingServer.getLocalPort(),
                        WH_SECRET, false, 15000L, 15, 5);
                PstnPilotService abortSvc = new PstnPilotService(
                        abortProps, cfgRepo, custRepo, prefRepo, actRepo, intentPolicy,
                        new WebhookSignatureVerifier(abortProps, clock), objectMapper, env, clock,
                        "+919876543210", 90, new BigDecimal("6.50"), new BigDecimal("5.27"), true);
                assertThatThrownBy(() -> abortSvc.admitPilotCall(
                        new StartPilotCallRequest("+919876543210", true, "en-IN", 60, new BigDecimal("5.27"))))
                        .isInstanceOf(OrdexaException.class);
                assertThat(abortSvc.getReadiness().consumedAttempts()).isEqualTo(1);
                assertThat(abortSvc.getReadiness().activeOrLastSession().status()).isEqualTo("AMBIGUOUS_ORIGINATION");
            }
        } finally {
            gw.stop(0);
        }
    }
}
