package com.ordexa.calling;

import static com.ordexa.calling.dto.OutcomeDecision.Category.AUTHORIZED;
import static com.ordexa.calling.dto.OutcomeDecision.Category.DUPLICATE;
import static com.ordexa.calling.dto.OutcomeDecision.Category.REJECTED;
import static com.ordexa.calling.dto.OutcomeDecision.Category.REQUIRES_CLARIFICATION;
import static com.ordexa.calling.dto.OutcomeDecision.Category.REQUIRES_HUMAN_REVIEW;
import static com.ordexa.calling.dto.OutcomeDecision.Category.STALE_OR_CONFLICTING;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.ADDRESS_REVIEW;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.AMBIGUOUS_INTENT;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.ATTEMPT_CLOSED;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.BINDING_MISMATCH;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.CALLBACK_PREFERENCE;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.CANCELLATION_NEEDS_ASSURANCE;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.EVENT_REPLAY;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.EXPLICIT_CONFIRMATION;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.LOW_CONFIDENCE;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.RECIPIENT_UNVERIFIED;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.UNTRUSTED_CAPTURE;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.WRONG_RECIPIENT;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.controller.CallingWebhookController;
import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.OutcomeProposal.Intent;
import com.ordexa.calling.dto.OutcomeProposal.Turn;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextRequest;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextResponse;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.lab.VoiceLabController;
import com.ordexa.calling.lab.VoiceLabDtos.LabMode;
import com.ordexa.calling.lab.VoiceLabDtos.LabSessionStatusDto;
import com.ordexa.calling.lab.VoiceLabDtos.OfflineTurnRequest;
import com.ordexa.calling.lab.VoiceLabDtos.StartLabSessionRequest;
import com.ordexa.calling.lab.VoiceLabDtos.StartLabSessionResponse;
import com.ordexa.calling.lab.VoiceLabDtos.TtsDiagnosticRequest;
import com.ordexa.calling.lab.VoiceLabService;
import com.ordexa.calling.service.CallingIntentPolicy;
import com.ordexa.calling.service.CallingWorkflowService;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.membership.entity.MerchantRole;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import com.sun.net.httpserver.HttpServer;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import java.io.OutputStream;
import java.math.BigDecimal;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.http.HttpStatus;
import org.springframework.mock.env.MockEnvironment;

class VoiceLabAndSpokenReferenceTest {

    private static final String WH_SECRET = "wh_voice_lab_java_test_secret_at_least_32_bytes";
    private static final String EV_SECRET = "ev_voice_lab_java_test_secret_at_least_32_bytes";

    private final CallingIntentPolicy policy = new CallingIntentPolicy();
    private final ObjectMapper mapper = new ObjectMapper().registerModule(new JavaTimeModule());
    private final Validator validator = Validation.buildDefaultValidatorFactory().getValidator();

    static final class MutableClock extends Clock {
        private Instant current;
        private final ZoneId zone;

        MutableClock(Instant initial, ZoneId zone) {
            this.current = initial;
            this.zone = zone;
        }

        void advance(Duration d) {
            this.current = this.current.plus(d);
        }

        @Override
        public ZoneId getZone() {
            return zone;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return new MutableClock(current, zone);
        }

        @Override
        public Instant instant() {
            return current;
        }
    }

    @AfterEach
    void tearDown() {
        TenantContextHolder.clear();
    }

    private static void setWorkspace(UUID merchantId) {
        TenantContextHolder.setContext(new TenantContext(
                UUID.randomUUID(), "dev@northstar.local", "Dev Admin", UUID.randomUUID(),
                merchantId, "Northstar Dev", "northstar-dev", MerchantRole.ADMIN));
    }

    @Test
    void spokenOrderReferencesNormalizeSafelyAcrossEnglishHindiHinglishAndDevanagariWithoutWeakeningSecurity() {
        OffsetDateTime start = OffsetDateTime.of(2026, 12, 18, 12, 0, 0, 0, ZoneOffset.UTC);
        String greetingEn = "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name followed by your order reference. Never share OTPs or payment details.";
        String codEn = "Thank you. Your cash-on-delivery order from Northstar Apparel for 2x Cotton Kurta totals INR 1499.00. Would you like to confirm this order for cash on delivery?";

        List<String> validIdentityUtterances = List.of(
                "Aarav Patel ORD-1001",
                "My name is Aarav Patel order reference O R D 1 0 0 1",
                "Aarav Patel O R D dash one zero zero one",
                "Aarav Patel O R D hyphen one double zero one",
                "Aarav Patel O R D one double 0 one",
                "Mera naam Aarav Patel hai aur order number O R D ek shunya shunya ek hai",
                "नमस्ते मेरा नाम Aarav Patel है और ऑर्डर नंबर ओ आर डी डैश एक शून्य शून्य एक है",
                "Aarav Patel ORD-१००१ जी",
                "Aarav Patel O R D ten zero one",
                "Aarav Patel ord dash 1001",
                "Aarav Patel ord one zero zero one",
                "Aarav Patel ord ten zero one",
                "Aarav Patel ord double zero zero one".replace("double zero zero one", "1 0 0 1"),
                "Aarav Patel ord 1001"
        );

        for (String spokenId : validIdentityUtterances) {
            List<Turn> turns = List.of(
                    new Turn(0, "AGENT", greetingEn, "en-IN", null, start.plusSeconds(1)),
                    new Turn(1, "CUSTOMER", spokenId, "en-IN", new BigDecimal("0.97"), start.plusSeconds(5)),
                    new Turn(2, "AGENT", codEn, "en-IN", null, start.plusSeconds(8)),
                    new Turn(3, "CUSTOMER", "Yes, confirm my order.", "en-IN", new BigDecimal("0.98"), start.plusSeconds(12)));
            OutcomeProposal p = sampleProposal(turns, Intent.CONFIRMED, start.plusSeconds(14));
            OutcomeDecision d = policy.evaluate(p, "Aarav Patel", "ORD-1001", "en-IN", start, true);
            assertEquals(AUTHORIZED, d.decision(), "Expected AUTHORIZED for spoken identity: " + spokenId);
            assertEquals(EXPLICIT_CONFIRMATION, d.reason());
        }

        // Repeat letter ("double o"), repeat digit ("triple nine"), compound tens ("twenty four"), short prefix + repeat
        List<Turn> compoundTurns = List.of(
                new Turn(0, "AGENT", greetingEn, "en-IN", null, start.plusSeconds(1)),
                new Turn(1, "CUSTOMER", "Riya Sen double o twenty four triple nine", "en-IN", new BigDecimal("0.98"), start.plusSeconds(4)),
                new Turn(2, "AGENT", codEn, "en-IN", null, start.plusSeconds(7)),
                new Turn(3, "CUSTOMER", "Yes, confirm my order.", "en-IN", new BigDecimal("0.98"), start.plusSeconds(10)));
        assertEquals(AUTHORIZED, policy.evaluate(
                sampleProposal(compoundTurns, Intent.CONFIRMED, start.plusSeconds(12)),
                "Riya Sen", "OO-24999", "en-IN", start, true).decision());

        List<Turn> prefixRepeatTurns = List.of(
                new Turn(0, "AGENT", greetingEn, "en-IN", null, start.plusSeconds(1)),
                new Turn(1, "CUSTOMER", "Riya Sen ord double zero twenty zero", "en-IN", new BigDecimal("0.98"), start.plusSeconds(4)),
                new Turn(2, "AGENT", codEn, "en-IN", null, start.plusSeconds(7)),
                new Turn(3, "CUSTOMER", "Yes, confirm my order.", "en-IN", new BigDecimal("0.98"), start.plusSeconds(10)));
        assertEquals(AUTHORIZED, policy.evaluate(
                sampleProposal(prefixRepeatTurns, Intent.CONFIRMED, start.plusSeconds(12)),
                "Riya Sen", "ORD-00200", "en-IN", start, true).decision());

        // Short or non-digit canonical order references must refuse multi-token matching
        List<Turn> shortRefTurns = List.of(
                new Turn(0, "AGENT", greetingEn, "en-IN", null, start.plusSeconds(1)),
                new Turn(1, "CUSTOMER", "Aarav Patel O R D 1 2", "en-IN", new BigDecimal("0.98"), start.plusSeconds(4)));
        assertFalse(policy.verifyRecipientDialogue(shortRefTurns, "Aarav Patel", "ORD12", "en-IN", start, start.plusSeconds(5)).verified());
        assertFalse(policy.verifyRecipientDialogue(shortRefTurns, "Aarav Patel", "ORDABC", "en-IN", start, start.plusSeconds(5)).verified());

        List<String> invalidIdentityUtterances = List.of(
                "Aarav ORD-1001",
                "Patel ORD-1001",
                "Aarav Sharma ORD-1001",
                "Aarav Patel ORD-1002",
                "Aarav Patel O R D one zero zero nine",
                "Aarav Patel P R D one zero zero one",
                "Aarav Patel ORD-1001 confirm my order",
                "Aarav Patel ORD-1001 ORD-1002",
                "Aarav Patel O R D lab 1 0 0 1",
                "Aarav Patel double unknown ORD-1001",
                "Aarav Patel ord unknown",
                "Aarav Patel O R D double",
                "Aarav Patel O R D twenty",
                "Aarav Patel - O R D 1 0 0 1",
                "Aarav Patel order 1001",
                "Aarav Patel ord10 ord01",
                "Aarav Patel ord1001 ord2",
                "Aarav Patel O R D twenty hello",
                "Aarav Patel O R D double @",
                "Aarav Patel O R D double z"
        );
        for (String badId : invalidIdentityUtterances) {
            List<Turn> turns = List.of(
                    new Turn(0, "AGENT", greetingEn, "en-IN", null, start.plusSeconds(1)),
                    new Turn(1, "CUSTOMER", badId, "en-IN", new BigDecimal("0.98"), start.plusSeconds(4)),
                    new Turn(2, "AGENT", codEn, "en-IN", null, start.plusSeconds(7)),
                    new Turn(3, "CUSTOMER", "Yes, confirm my order.", "en-IN", new BigDecimal("0.98"), start.plusSeconds(10)));
            OutcomeDecision d = policy.evaluate(
                    sampleProposal(turns, Intent.CONFIRMED, start.plusSeconds(12)),
                    "Aarav Patel", "ORD-1001", "en-IN", start, true);
            assertEquals(REQUIRES_HUMAN_REVIEW, d.decision(), "Expected RECIPIENT_UNVERIFIED for: " + badId);
            assertEquals(RECIPIENT_UNVERIFIED, d.reason());
        }

        // Sarvam saaras:v4 `mode: codemix` mixed Devanagari + English confirmations and cancellations
        for (String codemixConfirm : List.of(
                "हाँ, order confirm कर दो।",
                "हाँ जी, order confirm कर दीजिए।",
                "मेरा order confirm कर दो।",
                "order भेज दो।")) {
            List<Turn> cmTurns = List.of(
                    new Turn(0, "AGENT", greetingEn, "en-IN", null, start.plusSeconds(1)),
                    new Turn(1, "CUSTOMER", "मेरा नाम Rohan Verma है और ऑर्डर रेफरेंस ORD-472951 है", "en-IN", null, start.plusSeconds(4)),
                    new Turn(2, "AGENT", codEn, "en-IN", null, start.plusSeconds(7)),
                    new Turn(3, "CUSTOMER", codemixConfirm, "en-IN", null, start.plusSeconds(10)));
            OutcomeDecision cmDecision = policy.evaluate(
                    sampleProposal(cmTurns, Intent.CONFIRMED, start.plusSeconds(12)),
                    "Rohan Verma", "ORD-472951", "en-IN", start, true);
            assertEquals(AUTHORIZED, cmDecision.decision(), "Expected AUTHORIZED for codemix: " + codemixConfirm);
        }
        List<Turn> cmCancelTurns = List.of(
                new Turn(0, "AGENT", greetingEn, "en-IN", null, start.plusSeconds(1)),
                new Turn(1, "CUSTOMER", "Rohan Verma ORD-472951", "en-IN", null, start.plusSeconds(4)),
                new Turn(2, "AGENT", codEn, "en-IN", null, start.plusSeconds(7)),
                new Turn(3, "CUSTOMER", "मेरा order cancel कर दो।", "en-IN", null, start.plusSeconds(10)));
        assertEquals(CANCELLATION_NEEDS_ASSURANCE, policy.evaluate(
                sampleProposal(cmCancelTurns, Intent.CANCELLATION_REQUESTED, start.plusSeconds(12)),
                "Rohan Verma", "ORD-472951", "en-IN", start, true).reason());

        List<Turn> leakedByAgent = List.of(
                new Turn(0, "AGENT", greetingEn + " ORD 1001", "en-IN", null, start.plusSeconds(1)),
                new Turn(1, "CUSTOMER", "Aarav Patel ORD-1001", "en-IN", new BigDecimal("0.98"), start.plusSeconds(4)));
        var rc = policy.verifyRecipientDialogue(leakedByAgent, "Aarav Patel", "ORD-1001", "en-IN", start, start.plusSeconds(5));
        assertFalse(rc.verified());
        assertEquals(RECIPIENT_UNVERIFIED, rc.failureReason());

        // Phase 3C.2 preflight: missing ASR confidence (`confidence == null`) never bypasses backend safeguards,
        // and ORD-472951 near-misses are strictly rejected.
        for (String wrongOrdRef : List.of(
                "Rohan Verma ORD-472952",
                "Rohan Verma ORD-472915",
                "Rohan Verma O R D four seven two nine five zero",
                "Rohan Verma 472951",
                "Rohan Verma 2951",
                "Rohan Verma INV-472951",
                "Rohan Verma ORD-4729519")) {
            List<Turn> badRefNullConf = List.of(
                    new Turn(0, "AGENT", greetingEn, "en-IN", null, start.plusSeconds(1)),
                    new Turn(1, "CUSTOMER", wrongOrdRef, "en-IN", null, start.plusSeconds(4)),
                    new Turn(2, "AGENT", codEn, "en-IN", null, start.plusSeconds(7)),
                    new Turn(3, "CUSTOMER", "Yes, confirm my order.", "en-IN", null, start.plusSeconds(10)));
            OutcomeDecision d = policy.evaluate(
                    sampleProposal(badRefNullConf, Intent.CONFIRMED, start.plusSeconds(12)),
                    "Rohan Verma", "ORD-472951", "en-IN", start, true);
            assertEquals(REQUIRES_HUMAN_REVIEW, d.decision());
            assertEquals(RECIPIENT_UNVERIFIED, d.reason());
        }

        // Bare affirmative, negated cancel, and conditional acceptance with `confidence == null` all fail closed
        for (String unsafeIntent : List.of(
                "Yes",
                "Haan ji",
                "Order cancel mat karna",
                "Yes confirm my order if delivered tomorrow morning")) {
            List<Turn> unsafeNullConf = List.of(
                    new Turn(0, "AGENT", greetingEn, "en-IN", null, start.plusSeconds(1)),
                    new Turn(1, "CUSTOMER", "Rohan Verma ORD-472951", "en-IN", null, start.plusSeconds(4)),
                    new Turn(2, "AGENT", codEn, "en-IN", null, start.plusSeconds(7)),
                    new Turn(3, "CUSTOMER", unsafeIntent, "en-IN", null, start.plusSeconds(10)));
            OutcomeDecision d = policy.evaluate(
                    sampleProposal(unsafeNullConf, Intent.CONFIRMED, start.plusSeconds(12)),
                    "Rohan Verma", "ORD-472951", "en-IN", start, true);
            assertEquals(REQUIRES_CLARIFICATION, d.decision());
            assertEquals(AMBIGUOUS_INTENT, d.reason());
        }

        // Low explicit ASR confidence (< 0.90) is still vetoed as LOW_CONFIDENCE
        List<Turn> lowExplicitConf = List.of(
                new Turn(0, "AGENT", greetingEn, "en-IN", null, start.plusSeconds(1)),
                new Turn(1, "CUSTOMER", "Rohan Verma ORD-472951", "en-IN", new BigDecimal("0.65"), start.plusSeconds(4)),
                new Turn(2, "AGENT", codEn, "en-IN", null, start.plusSeconds(7)),
                new Turn(3, "CUSTOMER", "Yes, confirm my order.", "en-IN", null, start.plusSeconds(10)));
        assertEquals(LOW_CONFIDENCE, policy.evaluate(
                sampleProposal(lowExplicitConf, Intent.CONFIRMED, start.plusSeconds(12)),
                "Rohan Verma", "ORD-472951", "en-IN", start, true).reason());
    }

    @Test
    void voiceLabEnforcesProdBlockSingleSessionLeaseModeIsolationAndZeroCanonicalWrites() throws Exception {
        UUID merchantId = UUID.randomUUID();
        UUID otherMerchantId = UUID.randomUUID();
        setWorkspace(merchantId);
        MutableClock clock = new MutableClock(Instant.parse("2026-12-18T12:00:00Z"), ZoneOffset.UTC);

        // 1. Production profiles ("prod" & "production") strictly blocked even if property was flipped
        for (String prodProfile : List.of("prod", "production")) {
            MockEnvironment prodEnv = new MockEnvironment();
            prodEnv.setActiveProfiles(prodProfile);
            CallingProperties baseProps = new CallingProperties(
                    true, "SANDBOX", "default", "http://127.0.0.1:39999", WH_SECRET, false, 15000L, 10, 5);
            VoiceLabService prodLab = new VoiceLabService(
                    baseProps, new WebhookSignatureVerifier(baseProps, clock), policy, mapper, prodEnv, clock, 120);
            OrdexaException prodDenied = assertThrows(OrdexaException.class, prodLab::getEnvironmentStatus);
            assertEquals(HttpStatus.FORBIDDEN, prodDenied.getHttpStatus());
        }

        // Unreachable gateway degrades readiness gracefully and fails startSession with 503
        MockEnvironment unreachableEnv = new MockEnvironment();
        unreachableEnv.setActiveProfiles("local");
        CallingProperties deadProps = new CallingProperties(
                true, "SANDBOX", "default", "http://127.0.0.1:1", WH_SECRET, false, 15000L, 10, 5);
        VoiceLabService deadGwService = new VoiceLabService(
                deadProps, new WebhookSignatureVerifier(deadProps, clock), policy, mapper, unreachableEnv, clock, 45);
        assertEquals("VOICE_GATEWAY_LAB_UNAVAILABLE", deadGwService.getEnvironmentStatus().gatewayReadiness().get("reason"));
        OrdexaException connRefused = assertThrows(OrdexaException.class, () ->
                deadGwService.startSession(new StartLabSessionRequest(LabMode.LOCAL_WEBRTC_FAKE_PROVIDERS, "", null)));
        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, connRefused.getHttpStatus());
        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, assertThrows(OrdexaException.class, () ->
                deadGwService.runTtsDiagnostic(new TtsDiagnosticRequest("STAGE_B_FAKE", false))).getHttpStatus());

        // 2. Local dev profile with fake HTTP voice-lab gateway
        AtomicInteger deleteCalls = new AtomicInteger(0);
        AtomicReference<String> lastDeleteBody = new AtomicReference<>(null);
        AtomicReference<Integer> nextGwErrorStatus = new AtomicReference<>(null);
        HttpServer gwServer = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        int gwPort = gwServer.getAddress().getPort();
        gwServer.createContext("/v1/dev/voice-lab/readiness", ex -> {
            byte[] resp = "{\"ok\":true,\"voiceLabEnabled\":true}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(200, resp.length);
            try (OutputStream os = ex.getResponseBody()) { os.write(resp); }
        });
        gwServer.createContext("/v1/dev/voice-lab/tts-diagnostic", ex -> {
            String reqJson = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            if (reqJson.contains("STAGE_C_SARVAM_WS") && !reqJson.contains("\"authorizePaidTts\":true")) {
                byte[] denied = "{\"error\":\"LIVE_TTS_DIAGNOSTIC_NOT_AUTHORIZED\",\"message\":\"Explicit authorization required\"}".getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().add("Content-Type", "application/json");
                ex.sendResponseHeaders(403, denied.length);
                try (OutputStream os = ex.getResponseBody()) { os.write(denied); }
                return;
            }
            byte[] okDiag = "{\"ok\":true,\"mode\":\"STAGE_B_FAKE\",\"wavBase64\":\"UklGRg==\"}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(200, okDiag.length);
            try (OutputStream os = ex.getResponseBody()) { os.write(okDiag); }
        });
        gwServer.createContext("/v1/dev/voice-lab/rooms", ex -> {
            if ("DELETE".equals(ex.getRequestMethod())) {
                deleteCalls.incrementAndGet();
                lastDeleteBody.set(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                if (nextGwErrorStatus.get() != null && nextGwErrorStatus.get() == 500) {
                    ex.sendResponseHeaders(500, -1);
                    ex.close();
                    return;
                }
                byte[] resp = "{\"ok\":true,\"cleanedUp\":true}".getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().add("Content-Type", "application/json");
                ex.sendResponseHeaders(200, resp.length);
                try (OutputStream os = ex.getResponseBody()) { os.write(resp); }
                return;
            }
            Integer forcedErr = nextGwErrorStatus.getAndSet(null);
            if (forcedErr != null) {
                byte[] errBytes = forcedErr == 503
                        ? new byte[0]
                        : ("{\"error\":\"FORCED_ERR\",\"message\":\"Forced status " + forcedErr + "\"}").getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().add("Content-Type", "application/json");
                ex.sendResponseHeaders(forcedErr, errBytes.length);
                try (OutputStream os = ex.getResponseBody()) { os.write(errBytes); }
                return;
            }
            String reqJson = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            if (reqJson.contains("LIVE_PROVIDER_WEBRTC")) {
                byte[] denied = "{\"error\":\"LIVE_SPEND_NOT_AUTHORIZED\",\"message\":\"Live spend limit is INR 0.00\"}".getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().add("Content-Type", "application/json");
                ex.sendResponseHeaders(403, denied.length);
                try (OutputStream os = ex.getResponseBody()) { os.write(denied); }
                return;
            }
            byte[] created = ("{\"ok\":true,\"simulatedProviders\":true,\"wsUrl\":\"ws://127.0.0.1:7880\","
                    + "\"participantToken\":\"room-scoped-jwt\"}").getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(201, created.length);
            try (OutputStream os = ex.getResponseBody()) { os.write(created); }
        });
        gwServer.start();

        try {
            MockEnvironment devEnv = new MockEnvironment();
            devEnv.setActiveProfiles("local");
            CallingProperties props = new CallingProperties(
                    true, "SANDBOX", "default", "http://127.0.0.1:" + gwPort, WH_SECRET, false, 15000L, 10, 5);
            WebhookSignatureVerifier verifier = new WebhookSignatureVerifier(props, clock);
            VoiceLabService labService = new VoiceLabService(props, verifier, policy, mapper, devEnv, clock, 60);
            VoiceLabController controller = new VoiceLabController(labService, clock);

            assertFalse(labService.isLabRoom(null));
            assertFalse(labService.isLabRoom("northstar-live-room"));
            assertTrue(labService.isLabRoom("voice-lab-123"));

            assertTrue(controller.getStatus().getBody().data().enabled());
            assertEquals("STAGE_B_FAKE", controller.runTtsDiagnostic(
                    new TtsDiagnosticRequest("STAGE_B_FAKE", false)).getBody().data().get("mode"));
            assertEquals(HttpStatus.FORBIDDEN, assertThrows(OrdexaException.class, () ->
                    controller.runTtsDiagnostic(new TtsDiagnosticRequest(null, false))).getHttpStatus());

            // Gateway 400 / 409 / 503 status mapping
            nextGwErrorStatus.set(400);
            assertEquals(HttpStatus.BAD_REQUEST, assertThrows(OrdexaException.class, () ->
                    controller.startSession(new StartLabSessionRequest(LabMode.LOCAL_WEBRTC_FAKE_PROVIDERS, null, null))).getHttpStatus());
            nextGwErrorStatus.set(409);
            assertEquals(HttpStatus.CONFLICT, assertThrows(OrdexaException.class, () ->
                    controller.startSession(new StartLabSessionRequest(LabMode.LOCAL_WEBRTC_FAKE_PROVIDERS, "en-IN", null))).getHttpStatus());
            nextGwErrorStatus.set(503);
            assertEquals(HttpStatus.SERVICE_UNAVAILABLE, assertThrows(OrdexaException.class, () ->
                    controller.startSession(new StartLabSessionRequest(LabMode.LOCAL_WEBRTC_FAKE_PROVIDERS, "en-IN", null))).getHttpStatus());

            // TELEPHONY_DISABLED & LIVE_PROVIDER_WEBRTC fail closed
            assertEquals(HttpStatus.FORBIDDEN, assertThrows(OrdexaException.class, () ->
                    controller.startSession(new StartLabSessionRequest(LabMode.TELEPHONY_DISABLED, "en-IN", null))).getHttpStatus());
            OrdexaException liveEx = assertThrows(OrdexaException.class, () ->
                    controller.startSession(new StartLabSessionRequest(LabMode.LIVE_PROVIDER_WEBRTC, "en-IN", null)));
            assertEquals(HttpStatus.FORBIDDEN, liveEx.getHttpStatus());
            assertTrue(liveEx.getMessage().contains("LIVE_SPEND_NOT_AUTHORIZED"));

            // Start OFFLINE_DETERMINISTIC session (blank language defaults to en-IN)
            StartLabSessionResponse offlineStart = controller.startSession(
                    new StartLabSessionRequest(LabMode.OFFLINE_DETERMINISTIC, "  ", null)).getBody().data();
            assertEquals("en-IN", offlineStart.language());
            assertNull(offlineStart.participantToken());
            assertNotNull(controller.getStatus().getBody().data().activeSession());
            assertEquals("ACTIVE", controller.getSession(offlineStart.sessionId()).getBody().data().status());

            // Cross-merchant isolation on getStatus, getSession, submitOfflineTurn, stopSession
            setWorkspace(otherMerchantId);
            assertNull(controller.getStatus().getBody().data().activeSession());
            assertEquals(HttpStatus.NOT_FOUND, assertThrows(OrdexaException.class, () ->
                    controller.getSession(offlineStart.sessionId())).getHttpStatus());
            assertEquals(HttpStatus.NOT_FOUND, assertThrows(OrdexaException.class, () ->
                    controller.submitOfflineTurn(offlineStart.sessionId(), new OfflineTurnRequest("hi", "en-IN"))).getHttpStatus());
            controller.stopSession(offlineStart.sessionId()); // must NOT stop merchantId's session!
            setWorkspace(merchantId);
            assertEquals("ACTIVE", controller.getSession(offlineStart.sessionId()).getBody().data().status());

            // Duplicate start rejected with 409
            assertEquals(HttpStatus.CONFLICT, assertThrows(OrdexaException.class, () ->
                    controller.startSession(new StartLabSessionRequest(LabMode.LOCAL_WEBRTC_FAKE_PROVIDERS, "en-IN", null))).getHttpStatus());

            // Partial ID prompts clarification, then spoken ID verifies, Q&A answers, cancel routes to review
            LabSessionStatusDto idRetry = controller.submitOfflineTurn(
                    offlineStart.sessionId(),
                    new OfflineTurnRequest("Only Rohan", null)).getBody().data();
            assertFalse(idRetry.recipientVerified());
            assertEquals("ACTIVE", idRetry.status());

            LabSessionStatusDto afterId = controller.submitOfflineTurn(
                    offlineStart.sessionId(),
                    new OfflineTurnRequest("Rohan Verma O R D dash four seven two nine five one", "en-IN")).getBody().data();
            assertTrue(afterId.recipientVerified());
            assertEquals("Unconfirmed", afterId.syntheticFixture().deliveryDate());

            LabSessionStatusDto afterAmountQ = controller.submitOfflineTurn(
                    offlineStart.sessionId(),
                    new OfflineTurnRequest("How much is the total amount?", "en-IN")).getBody().data();
            assertEquals("ACTIVE", afterAmountQ.status());

            LabSessionStatusDto afterQ = controller.submitOfflineTurn(
                    offlineStart.sessionId(),
                    new OfflineTurnRequest("When will my order arrive?", "en-IN")).getBody().data();
            assertEquals("ACTIVE", afterQ.status());

            // Ambiguous acknowledgement triggers clarification turn
            LabSessionStatusDto afterAmbiguous = controller.submitOfflineTurn(
                    offlineStart.sessionId(),
                    new OfflineTurnRequest("Okay maybe", "en-IN")).getBody().data();
            assertEquals("ACTIVE", afterAmbiguous.status());

            LabSessionStatusDto afterCancel = controller.submitOfflineTurn(
                    offlineStart.sessionId(),
                    new OfflineTurnRequest("Please cancel my order.", "en-IN")).getBody().data();
            assertEquals("COMPLETED", afterCancel.status());
            assertEquals(CANCELLATION_NEEDS_ASSURANCE, afterCancel.finalDecision().reason());

            // Calling submitOfflineTurn after COMPLETED returns terminal snapshot idempotently
            assertEquals("COMPLETED", controller.submitOfflineTurn(
                    offlineStart.sessionId(), new OfflineTurnRequest("Hello", "en-IN")).getBody().data().status());
            controller.stopSession(offlineStart.sessionId());
            assertEquals(HttpStatus.NOT_FOUND, assertThrows(OrdexaException.class, () ->
                    controller.getSession(offlineStart.sessionId())).getHttpStatus());

            // Hindi offline session: 3 failed identity turns terminate as WRONG_RECIPIENT; also test address & callback intents
            StartLabSessionResponse hiWrong = controller.startSession(
                    new StartLabSessionRequest(LabMode.OFFLINE_DETERMINISTIC, "hi-IN", null)).getBody().data();
            controller.submitOfflineTurn(hiWrong.sessionId(), new OfflineTurnRequest("गलत नाम", "hi-IN"));
            controller.submitOfflineTurn(hiWrong.sessionId(), new OfflineTurnRequest("फिर गलत", "hi-IN"));
            LabSessionStatusDto hiTerm = controller.submitOfflineTurn(
                    hiWrong.sessionId(), new OfflineTurnRequest("मैं आरव नहीं हूँ", "hi-IN")).getBody().data();
            assertEquals("COMPLETED", hiTerm.status());
            assertEquals(WRONG_RECIPIENT, hiTerm.finalDecision().reason());

            // Hindi address-change & callback offline flows
            StartLabSessionResponse hiAddr = controller.startSession(
                    new StartLabSessionRequest(LabMode.OFFLINE_DETERMINISTIC, "hi-IN", null)).getBody().data();
            controller.submitOfflineTurn(hiAddr.sessionId(), new OfflineTurnRequest("Rohan Verma ORD-472951", "hi-IN"));
            controller.submitOfflineTurn(hiAddr.sessionId(), new OfflineTurnRequest("यह ऑर्डर कितने का है?", "hi-IN"));
            controller.submitOfflineTurn(hiAddr.sessionId(), new OfflineTurnRequest("मेरा ऑर्डर कब आएगा?", "hi-IN"));
            LabSessionStatusDto addrDone = controller.submitOfflineTurn(
                    hiAddr.sessionId(), new OfflineTurnRequest("मुझे पता बदलना है", "hi-IN")).getBody().data();
            assertEquals(ADDRESS_REVIEW, addrDone.finalDecision().reason());

            StartLabSessionResponse hiCb = controller.startSession(
                    new StartLabSessionRequest(LabMode.OFFLINE_DETERMINISTIC, "hi-IN", null)).getBody().data();
            controller.submitOfflineTurn(hiCb.sessionId(), new OfflineTurnRequest("Rohan Verma ORD-472951", "hi-IN"));
            LabSessionStatusDto cbDone = controller.submitOfflineTurn(
                    hiCb.sessionId(), new OfflineTurnRequest("अभी नहीं शाम को कॉल करना", "hi-IN")).getBody().data();
            assertEquals(CALLBACK_PREFERENCE, cbDone.finalDecision().reason());

            // Hinglish Q&A, negated cancellation ("don't cancel", "do not cancel", "cancel mat"), pata, call back, later, shaam
            for (String negCancel : List.of(
                    "No don't cancel.",
                    "Do not cancel.",
                    "Cancel mat karna.")) {
                StartLabSessionResponse s = controller.startSession(
                        new StartLabSessionRequest(LabMode.OFFLINE_DETERMINISTIC, "en-IN", null)).getBody().data();
                controller.submitOfflineTurn(s.sessionId(), new OfflineTurnRequest("Rohan Verma ORD-472951", "  "));
                controller.submitOfflineTurn(s.sessionId(), new OfflineTurnRequest("Order kab aayega?", "en-IN"));
                LabSessionStatusDto clarified = controller.submitOfflineTurn(
                        s.sessionId(), new OfflineTurnRequest(negCancel, "en-IN")).getBody().data();
                assertEquals("ACTIVE", clarified.status());
                LabSessionStatusDto confirmed = controller.submitOfflineTurn(
                        s.sessionId(), new OfflineTurnRequest("Yes, confirm my order.", "en-IN")).getBody().data();
                assertEquals(AUTHORIZED, confirmed.finalDecision().decision());
            }

            for (String cbUtterance : List.of("Please call back tomorrow", "Call me later", "Abhi nahi shaam ko phone karna")) {
                StartLabSessionResponse s = controller.startSession(
                        new StartLabSessionRequest(LabMode.OFFLINE_DETERMINISTIC, "en-IN", null)).getBody().data();
                controller.submitOfflineTurn(s.sessionId(), new OfflineTurnRequest("Rohan Verma ORD-472951", "en-IN"));
                assertEquals(CALLBACK_PREFERENCE, controller.submitOfflineTurn(
                        s.sessionId(), new OfflineTurnRequest(cbUtterance, "en-IN")).getBody().data().finalDecision().reason());
            }

            StartLabSessionResponse pataSession = controller.startSession(
                    new StartLabSessionRequest(LabMode.OFFLINE_DETERMINISTIC, "en-IN", null)).getBody().data();
            controller.submitOfflineTurn(pataSession.sessionId(), new OfflineTurnRequest("Rohan Verma ORD-472951", "en-IN"));
            assertEquals(ADDRESS_REVIEW, controller.submitOfflineTurn(
                    pataSession.sessionId(), new OfflineTurnRequest("Mera pata change karna hai", "en-IN")).getBody().data().finalDecision().reason());
            controller.stopSession(UUID.randomUUID()); // non-matching session ID no-op

            // Offline session TTL expiry (does not invoke gateway room delete) + null activeSession paths
            StartLabSessionResponse expiringOffline = controller.startSession(
                    new StartLabSessionRequest(LabMode.OFFLINE_DETERMINISTIC, "en-IN", null)).getBody().data();
            assertEquals(HttpStatus.NOT_FOUND, assertThrows(OrdexaException.class, () ->
                    controller.getSession(UUID.randomUUID())).getHttpStatus());
            assertEquals(HttpStatus.NOT_FOUND, assertThrows(OrdexaException.class, () ->
                    controller.submitOfflineTurn(UUID.randomUUID(), new OfflineTurnRequest("hi", "en-IN"))).getHttpStatus());
            clock.advance(Duration.ofSeconds(65));
            assertEquals(HttpStatus.NOT_FOUND, assertThrows(OrdexaException.class, () ->
                    controller.submitOfflineTurn(expiringOffline.sessionId(), new OfflineTurnRequest("hi", "en-IN"))).getHttpStatus());
            controller.stopSession(expiringOffline.sessionId());

            // WebRTC session TTL expiry reaps room automatically
            StartLabSessionResponse expiringWebrtc = controller.startSession(
                    new StartLabSessionRequest(LabMode.LOCAL_WEBRTC_FAKE_PROVIDERS, "en-IN", null)).getBody().data();
            assertEquals(HttpStatus.BAD_REQUEST, assertThrows(OrdexaException.class, () ->
                    controller.submitOfflineTurn(expiringWebrtc.sessionId(), new OfflineTurnRequest("hi", "en-IN"))).getHttpStatus());
            clock.advance(Duration.ofSeconds(65));
            assertNull(controller.getStatus().getBody().data().activeSession());
            assertTrue(deleteCalls.get() >= 1);
            assertTrue(lastDeleteBody.get().contains(expiringWebrtc.sessionId().toString()));

            // WebRTC session webhook context + outcome authorization + replay + stale conflict + zero DB writes
            CallingWorkflowService mockWorkflow = Mockito.mock(CallingWorkflowService.class);
            CallingWebhookController webhookController = new CallingWebhookController(
                    verifier, mockWorkflow, mapper, validator, clock, props, EV_SECRET, Optional.of(labService));

            StartLabSessionResponse webrtcSession = controller.startSession(
                    new StartLabSessionRequest(LabMode.LOCAL_WEBRTC_FAKE_PROVIDERS, "en-IN", null)).getBody().data();
            assertEquals("room-scoped-jwt", webrtcSession.participantToken());

            OffsetDateTime t0 = OffsetDateTime.now(clock);
            String greetingEn = "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name followed by your order reference. Never share OTPs or payment details.";
            String codEn = "Thank you. Your cash-on-delivery order from Kaveri Crafts for Handwoven Cotton Kurta Set totals INR 1499.00. Would you like to confirm this order for cash on delivery?";
            UUID activeOrderId = extractActiveOrderId(labService);
            long epochSec = clock.instant().getEpochSecond();

            // Binding mismatch across every field (merchant, order, session, attempt, participant, room)
            List<RecipientContextRequest> badBindings = List.of(
                    new RecipientContextRequest("r1", 2, UUID.randomUUID(), activeOrderId, webrtcSession.sessionId(), webrtcSession.callAttemptId(), "VOICE_SERVICE", "default", "LIVE", webrtcSession.participantIdentity(), webrtcSession.roomName(), t0.plusSeconds(2), List.of(new Turn(0, "AGENT", greetingEn, "en-IN", null, t0.plusSeconds(1)))),
                    new RecipientContextRequest("r2", 2, merchantId, UUID.randomUUID(), webrtcSession.sessionId(), webrtcSession.callAttemptId(), "VOICE_SERVICE", "default", "LIVE", webrtcSession.participantIdentity(), webrtcSession.roomName(), t0.plusSeconds(2), List.of(new Turn(0, "AGENT", greetingEn, "en-IN", null, t0.plusSeconds(1)))),
                    new RecipientContextRequest("r3", 2, merchantId, activeOrderId, UUID.randomUUID(), webrtcSession.callAttemptId(), "VOICE_SERVICE", "default", "LIVE", webrtcSession.participantIdentity(), webrtcSession.roomName(), t0.plusSeconds(2), List.of(new Turn(0, "AGENT", greetingEn, "en-IN", null, t0.plusSeconds(1)))),
                    new RecipientContextRequest("r4", 2, merchantId, activeOrderId, webrtcSession.sessionId(), UUID.randomUUID(), "VOICE_SERVICE", "default", "LIVE", webrtcSession.participantIdentity(), webrtcSession.roomName(), t0.plusSeconds(2), List.of(new Turn(0, "AGENT", greetingEn, "en-IN", null, t0.plusSeconds(1)))),
                    new RecipientContextRequest("r5", 2, merchantId, activeOrderId, webrtcSession.sessionId(), webrtcSession.callAttemptId(), "VOICE_SERVICE", "default", "LIVE", "wrong-caller", webrtcSession.roomName(), t0.plusSeconds(2), List.of(new Turn(0, "AGENT", greetingEn, "en-IN", null, t0.plusSeconds(1)))),
                    new RecipientContextRequest("r6", 2, merchantId, activeOrderId, webrtcSession.sessionId(), webrtcSession.callAttemptId(), "VOICE_SERVICE", "default", "LIVE", webrtcSession.participantIdentity(), "voice-lab-other", t0.plusSeconds(2), List.of(new Turn(0, "AGENT", greetingEn, "en-IN", null, t0.plusSeconds(1)))));
            for (RecipientContextRequest bad : badBindings) {
                String badJson = mapper.writeValueAsString(bad);
                assertEquals(BINDING_MISMATCH, webhookController.verifyRecipientContext(
                        String.valueOf(epochSec),
                        verifier.computeSignature(epochSec, badJson),
                        WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, epochSec, badJson),
                        badJson).getBody().data().reason());
            }

            // Unverified identity on context
            RecipientContextRequest badIdentityCtx = new RecipientContextRequest(
                    "req-bad-id", 2, merchantId, activeOrderId, webrtcSession.sessionId(), webrtcSession.callAttemptId(),
                    "VOICE_SERVICE", "default", "LIVE", webrtcSession.participantIdentity(), webrtcSession.roomName(),
                    t0.plusSeconds(2), List.of(
                            new Turn(0, "AGENT", greetingEn, "en-IN", null, t0.plusSeconds(1)),
                            new Turn(1, "CUSTOMER", "Someone Else ORD-9999", "en-IN", new BigDecimal("0.99"), t0.plusSeconds(2))));
            String badIdJson = mapper.writeValueAsString(badIdentityCtx);
            assertFalse(webhookController.verifyRecipientContext(
                    String.valueOf(epochSec),
                    verifier.computeSignature(epochSec, badIdJson),
                    WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, epochSec, badIdJson),
                    badIdJson).getBody().data().verified());

            // Valid context request: unattested rejected, attested granted
            RecipientContextRequest ctxReq = new RecipientContextRequest(
                    "req-lab-1", 2, merchantId, activeOrderId, webrtcSession.sessionId(), webrtcSession.callAttemptId(),
                    "VOICE_SERVICE", "default", "LIVE", webrtcSession.participantIdentity(), webrtcSession.roomName(),
                    t0.plusSeconds(3), List.of(
                            new Turn(0, "AGENT", greetingEn, "en-IN", null, t0.plusSeconds(1)),
                            new Turn(1, "CUSTOMER", "Rohan Verma ORD-472951", "en-IN", new BigDecimal("0.99"), t0.plusSeconds(2))));
            String ctxJson = mapper.writeValueAsString(ctxReq);

            RecipientContextResponse unattestedCtx = webhookController.verifyRecipientContext(
                    String.valueOf(epochSec),
                    verifier.computeSignature(epochSec, ctxJson),
                    null,
                    ctxJson).getBody().data();
            assertFalse(unattestedCtx.verified());
            assertEquals(UNTRUSTED_CAPTURE, unattestedCtx.reason());

            RecipientContextResponse attestedCtx = webhookController.verifyRecipientContext(
                    String.valueOf(epochSec),
                    verifier.computeSignature(epochSec, ctxJson),
                    WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, epochSec, ctxJson),
                    ctxJson).getBody().data();
            assertTrue(attestedCtx.verified());
            assertEquals("Handwoven Cotton Kurta Set", attestedCtx.orderContext().itemSummary());

            OutcomeProposal labProposal = new OutcomeProposal(
                    "evt-lab-confirm-1", "CALL_COMPLETED", webrtcSession.sessionId(), webrtcSession.callAttemptId(),
                    webrtcSession.participantIdentity(), webrtcSession.roomName(), Intent.CONFIRMED, 8,
                    null, null, null, null, null,
                    List.of(
                            new Turn(0, "AGENT", greetingEn, "en-IN", null, t0.plusSeconds(1)),
                            new Turn(1, "CUSTOMER", "Rohan Verma ORD-472951", "en-IN", new BigDecimal("0.99"), t0.plusSeconds(2)),
                            new Turn(2, "AGENT", codEn, "en-IN", null, t0.plusSeconds(5)),
                            new Turn(3, "CUSTOMER", "Yes, confirm my order.", "en-IN", new BigDecimal("0.99"), t0.plusSeconds(7))),
                    2, merchantId, activeOrderId, "VOICE_SERVICE", "default", "LIVE", t0.plusSeconds(8), null);
            String propJson = mapper.writeValueAsString(labProposal);

            // Unattested outcome rejected
            OutcomeDecision unattestedOut = webhookController.receiveProviderWebhook(
                    String.valueOf(epochSec),
                    verifier.computeSignature(epochSec, propJson),
                    null,
                    propJson).getBody().data();
            assertEquals(REJECTED, unattestedOut.decision());
            assertEquals(UNTRUSTED_CAPTURE, unattestedOut.reason());

            // Attested outcome authorized
            OutcomeDecision decision = webhookController.receiveProviderWebhook(
                    String.valueOf(epochSec),
                    verifier.computeSignature(epochSec, propJson),
                    WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, epochSec, propJson),
                    propJson).getBody().data();
            assertEquals(AUTHORIZED, decision.decision());
            assertTrue(decision.applied());
            assertEquals("COMPLETED", controller.getSession(webrtcSession.sessionId()).getBody().data().status());

            // Identical replay returns DUPLICATE / EVENT_REPLAY
            OutcomeDecision replayOut = webhookController.receiveProviderWebhook(
                    String.valueOf(epochSec),
                    verifier.computeSignature(epochSec, propJson),
                    WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, epochSec, propJson),
                    propJson).getBody().data();
            assertEquals(DUPLICATE, replayOut.decision());
            assertEquals(EVENT_REPLAY, replayOut.reason());

            // Conflicting second outcome after completion returns STALE_OR_CONFLICTING / ATTEMPT_CLOSED
            OutcomeProposal staleProposal = new OutcomeProposal(
                    "evt-lab-stale-2", "CALL_COMPLETED", webrtcSession.sessionId(), webrtcSession.callAttemptId(),
                    webrtcSession.participantIdentity(), webrtcSession.roomName(), Intent.CANCELLATION_REQUESTED, 9,
                    null, null, null, null, null, labProposal.transcriptTurns(),
                    2, merchantId, activeOrderId, "VOICE_SERVICE", "default", "LIVE", t0.plusSeconds(9), null);
            String staleJson = mapper.writeValueAsString(staleProposal);
            OutcomeDecision staleOut = webhookController.receiveProviderWebhook(
                    String.valueOf(epochSec),
                    verifier.computeSignature(epochSec, staleJson),
                    WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, epochSec, staleJson),
                    staleJson).getBody().data();
            assertEquals(STALE_OR_CONFLICTING, staleOut.decision());
            assertEquals(ATTEMPT_CLOSED, staleOut.reason());

            // Stop session returns finalSnapshot for post-cleanup diagnostics and cleans up room; subsequent GET/webhooks fail closed
            nextGwErrorStatus.set(500);
            var stopResp = controller.stopSession(webrtcSession.sessionId()).getBody().data();
            assertEquals(Boolean.TRUE, stopResp.get("stopped"));
            LabSessionStatusDto finalSnap = (LabSessionStatusDto) stopResp.get("finalSnapshot");
            assertNotNull(finalSnap);
            assertEquals("COMPLETED_CLEANED_UP", finalSnap.status());
            assertEquals(AUTHORIZED, finalSnap.finalDecision().decision());
            assertEquals(4, finalSnap.transcriptTurns().size());
            assertEquals(BINDING_MISMATCH, labService.handleLabRecipientContext(ctxReq, true).reason());
            OutcomeProposal mismatchedProposal = new OutcomeProposal(
                    "evt-mismatch", "CALL_COMPLETED", UUID.randomUUID(), webrtcSession.callAttemptId(),
                    webrtcSession.participantIdentity(), webrtcSession.roomName(), Intent.CONFIRMED, 8,
                    null, null, null, null, null, null,
                    2, merchantId, activeOrderId, "VOICE_SERVICE", "default", "LIVE", t0.plusSeconds(8), null);
            assertEquals(BINDING_MISMATCH, labService.handleLabOutcomeProposal(mismatchedProposal, true, "fp").reason());
            OutcomeDecision afterStop = webhookController.receiveProviderWebhook(
                    String.valueOf(epochSec),
                    verifier.computeSignature(epochSec, propJson),
                    WebhookSignatureVerifier.computeSignatureWithSecret(EV_SECRET, epochSec, propJson),
                    propJson).getBody().data();
            assertEquals(REJECTED, afterStop.decision());
            assertEquals(BINDING_MISMATCH, afterStop.reason());

            Mockito.verifyNoInteractions(mockWorkflow);
        } finally {
            gwServer.stop(0);
        }
    }

    private static UUID extractActiveOrderId(VoiceLabService labService) throws Exception {
        var f = VoiceLabService.class.getDeclaredField("activeSession");
        f.setAccessible(true);
        Object s = f.get(labService);
        var orderField = s.getClass().getDeclaredField("orderId");
        orderField.setAccessible(true);
        return (UUID) orderField.get(s);
    }

    private static OutcomeProposal sampleProposal(List<Turn> turns, Intent intent, OffsetDateTime occurredAt) {
        return new OutcomeProposal(
                "evt-" + UUID.randomUUID(),
                "CALL_COMPLETED",
                UUID.randomUUID(),
                UUID.randomUUID(),
                "voice-call-1",
                "room-1",
                intent,
                14,
                null, null, null, null, null,
                turns,
                2,
                UUID.randomUUID(),
                UUID.randomUUID(),
                "VOICE_SERVICE",
                "default",
                "LIVE",
                occurredAt,
                null);
    }
}
