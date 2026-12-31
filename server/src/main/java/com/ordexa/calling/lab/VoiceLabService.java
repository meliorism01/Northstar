package com.ordexa.calling.lab;

import static com.ordexa.calling.dto.OutcomeDecision.Category.*;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.*;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.OutcomeProposal.Intent;
import com.ordexa.calling.dto.OutcomeProposal.Turn;
import com.ordexa.calling.dto.RecipientContextDtos.AuthorizedOrderContext;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextRequest;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextResponse;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.lab.VoiceLabDtos.LabMode;
import com.ordexa.calling.lab.VoiceLabDtos.LabSessionStatusDto;
import com.ordexa.calling.lab.VoiceLabDtos.OfflineTurnRequest;
import com.ordexa.calling.lab.VoiceLabDtos.StartLabSessionRequest;
import com.ordexa.calling.lab.VoiceLabDtos.StartLabSessionResponse;
import com.ordexa.calling.lab.VoiceLabDtos.SyntheticOrderFixture;
import com.ordexa.calling.lab.VoiceLabDtos.TtsDiagnosticRequest;
import com.ordexa.calling.lab.VoiceLabDtos.VoiceLabEnvironmentDto;
import com.ordexa.calling.service.CallingIntentPolicy;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.tenant.context.TenantContextHolder;
import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Clock;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.env.Environment;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * Isolated developer-only Voice Lab coordinator.
 *
 * Security & architectural guarantees:
 * - Disabled unless `ordexa.calling.voice-lab.enabled=true` AND active profiles exclude `prod`/`production`.
 * - Enforces one active laboratory session at a time with bounded TTL and deterministic cleanup.
 * - Never writes to canonical PostgreSQL `orders`, `customers`, `call_sessions`, or `call_dispatches`.
 * - Never initiates SIP/PSTN calls (`TELEPHONY_DISABLED`) and never silently falls back from LIVE to FAKE.
 * - Reuses the authoritative `CallingIntentPolicy` for recipient verification and outcome evaluation.
 */
@Service
@ConditionalOnProperty(prefix = "ordexa.calling.voice-lab", name = "enabled", havingValue = "true")
public class VoiceLabService {

    static final SyntheticOrderFixture SYNTHETIC_FIXTURE = new SyntheticOrderFixture(
            "Rohan Verma",
            "ORD-472951",
            "Kaveri Crafts",
            "Handwoven Cotton Kurta Set",
            1,
            "1499.00",
            "INR",
            "COD",
            "Unconfirmed",
            "SYNTHETIC_IN_MEMORY_ONLY_ZERO_DB_WRITES");

    private static final Map<String, String> GREETING_BY_LANG = Map.of(
            "en-IN", "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name followed by your order reference. Never share OTPs or payment details.",
            "hi-IN", "नमस्ते, मैं नॉर्थस्टार की स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। कृपया अपना पूरा नाम और फिर ऑर्डर नंबर बताइए। ओटीपी या पेमेंट की जानकारी न दें।");

    private static final Map<String, String> CLARIFY_ID_BY_LANG = Map.of(
            "en-IN", "Please state both your full name and your order reference, in that order.",
            "hi-IN", "कृपया अपना पूरा नाम और फिर अपना ऑर्डर नंबर दोनों बताइए।");

    private static final Map<String, String> CLARIFY_INTENT_BY_LANG = Map.of(
            "en-IN", "Please state your decision in full words: say confirm my order, or tell us if you need our team to review.",
            "hi-IN", "कृपया अपना निर्णय पूरे शब्दों में साफ़ बताइए, या बताइए यदि आप हमारी टीम से बात करना चाहते हैं।");

    private static final Map<String, String> DELIVERY_QA_BY_LANG = Map.of(
            "en-IN", "Exact delivery timing is shared via tracking updates once your order is confirmed and dispatched; I cannot promise a specific delivery date on this call. Would you like to confirm this cash-on-delivery order?",
            "hi-IN", "सटीक डिलीवरी समय ऑर्डर कन्फर्म और डिस्पैच होने के बाद ट्रैकिंग अपडेट में साझा किया जाता है; मैं इस कॉल पर कोई निश्चित तारीख़ का वादा नहीं कर सकती। क्या आप इस कैश-ऑन-डिलीवरी ऑर्डर को कन्फर्म करना चाहते हैं?");

    private final CallingProperties callingProperties;
    private final WebhookSignatureVerifier signatureVerifier;
    private final CallingIntentPolicy intentPolicy;
    private final ObjectMapper objectMapper;
    private final Environment environment;
    private final Clock clock;
    private final HttpClient httpClient;
    private final int sessionTtlSeconds;

    private final Object sessionLock = new Object();
    private ActiveLabSession activeSession;

    static final class ActiveLabSession {
        final UUID merchantId;
        final UUID orderId;
        final UUID sessionId;
        final UUID callAttemptId;
        final LabMode mode;
        final String initialLanguage;
        final String roomName;
        final String providerCallId;
        final OffsetDateTime startedAt;
        final OffsetDateTime expiresAt;
        final List<Turn> turns = Collections.synchronizedList(new ArrayList<>());
        final Map<String, OutcomeDecision> seenEvents = new ConcurrentHashMap<>();
        volatile String currentLanguage;
        volatile String status = "ACTIVE";
        volatile boolean recipientVerified = false;
        volatile OutcomeDecision finalDecision;

        ActiveLabSession(
                UUID merchantId,
                UUID orderId,
                UUID sessionId,
                UUID callAttemptId,
                LabMode mode,
                String language,
                String roomName,
                String providerCallId,
                OffsetDateTime startedAt,
                OffsetDateTime expiresAt) {
            this.merchantId = merchantId;
            this.orderId = orderId;
            this.sessionId = sessionId;
            this.callAttemptId = callAttemptId;
            this.mode = mode;
            this.initialLanguage = language;
            this.currentLanguage = language;
            this.roomName = roomName;
            this.providerCallId = providerCallId;
            this.startedAt = startedAt;
            this.expiresAt = expiresAt;
        }
    }

    public VoiceLabService(
            CallingProperties callingProperties,
            WebhookSignatureVerifier signatureVerifier,
            CallingIntentPolicy intentPolicy,
            ObjectMapper objectMapper,
            Environment environment,
            Clock clock,
            @Value("${ordexa.calling.voice-lab.session-ttl-seconds:90}") int sessionTtlSeconds) {
        this.callingProperties = callingProperties;
        this.signatureVerifier = signatureVerifier;
        this.intentPolicy = intentPolicy;
        this.objectMapper = objectMapper;
        this.environment = environment;
        this.clock = clock;
        this.sessionTtlSeconds = Math.min(180, Math.max(30, sessionTtlSeconds));
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(4))
                .build();
    }

    private void assertDevelopmentAllowed() {
        for (String profile : environment.getActiveProfiles()) {
            String lower = profile.toLowerCase(Locale.ROOT);
            if ("prod".equals(lower) || "production".equals(lower)) {
                throw new OrdexaException(
                        "Voice Lab is strictly disabled in production profiles",
                        ErrorCode.ACCESS_DENIED,
                        HttpStatus.FORBIDDEN);
            }
        }
    }

    private UUID requireMerchantId() {
        return TenantContextHolder.requireActiveWorkspace().merchantId();
    }

    private void reapExpiredLocked() {
        if (activeSession != null && "ACTIVE".equals(activeSession.status)
                && OffsetDateTime.now(clock).isAfter(activeSession.expiresAt)) {
            ActiveLabSession expired = activeSession;
            expired.status = "EXPIRED";
            activeSession = null;
            if (expired.roomName != null && expired.mode != LabMode.OFFLINE_DETERMINISTIC) {
                deleteGatewayRoomBestEffort(expired.roomName, expired.sessionId);
            }
        }
    }

    public VoiceLabEnvironmentDto getEnvironmentStatus() {
        assertDevelopmentAllowed();
        UUID merchantId = requireMerchantId();
        LabSessionStatusDto activeDto = null;
        synchronized (sessionLock) {
            reapExpiredLocked();
            if (activeSession != null && activeSession.merchantId.equals(merchantId)) {
                activeDto = toStatusDto(activeSession);
            }
        }
        Map<String, Object> gatewayReadiness = fetchGatewayReadinessBestEffort();
        return new VoiceLabEnvironmentDto(
                true,
                List.of(
                        LabMode.OFFLINE_DETERMINISTIC.name(),
                        LabMode.LOCAL_WEBRTC_FAKE_PROVIDERS.name(),
                        LabMode.LIVE_PROVIDER_WEBRTC.name(),
                        LabMode.TELEPHONY_DISABLED.name()),
                LabMode.TELEPHONY_DISABLED.name(),
                SYNTHETIC_FIXTURE,
                activeDto,
                gatewayReadiness);
    }

    public StartLabSessionResponse startSession(StartLabSessionRequest request) {
        assertDevelopmentAllowed();
        UUID merchantId = requireMerchantId();
        String lang = (request.language() == null || request.language().isBlank()) ? "en-IN" : request.language();

        if (request.mode() == LabMode.TELEPHONY_DISABLED) {
            throw new OrdexaException(
                    "Browser Voice Lab cannot initiate SIP or PSTN calls (TELEPHONY_DISABLED)",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.FORBIDDEN);
        }

        synchronized (sessionLock) {
            reapExpiredLocked();
            if (activeSession != null && "ACTIVE".equals(activeSession.status)) {
                throw new OrdexaException(
                        "One active Voice Lab session is already running; stop it before starting another.",
                        ErrorCode.CONCURRENT_MODIFICATION,
                        HttpStatus.CONFLICT);
            }

            UUID orderId = UUID.randomUUID();
            UUID sessionId = UUID.randomUUID();
            UUID callAttemptId = UUID.randomUUID();
            String roomName = "voice-lab-" + sessionId;
            String participantIdentity = "lab-caller-" + callAttemptId.toString().substring(0, 8);
            OffsetDateTime now = OffsetDateTime.now(clock);
            OffsetDateTime expiresAt = now.plusSeconds(sessionTtlSeconds);

            if (request.mode() == LabMode.OFFLINE_DETERMINISTIC) {
                ActiveLabSession created = new ActiveLabSession(
                        merchantId, orderId, sessionId, callAttemptId,
                        LabMode.OFFLINE_DETERMINISTIC, lang, roomName, participantIdentity, now, expiresAt);
                created.turns.add(new Turn(0, "AGENT", GREETING_BY_LANG.get(lang), lang, null, now));
                activeSession = created;
                return new StartLabSessionResponse(
                        sessionId, callAttemptId, LabMode.OFFLINE_DETERMINISTIC, true, lang,
                        null, roomName, participantIdentity, null, now, expiresAt,
                        SYNTHETIC_FIXTURE, List.copyOf(created.turns));
            }

            Map<String, Object> reqPayload = new LinkedHashMap<>();
            reqPayload.put("mode", request.mode().name());
            reqPayload.put("roomName", roomName);
            reqPayload.put("providerCallId", participantIdentity);
            reqPayload.put("merchantId", merchantId.toString());
            reqPayload.put("orderId", orderId.toString());
            reqPayload.put("callSessionId", sessionId.toString());
            reqPayload.put("callAttemptId", callAttemptId.toString());
            reqPayload.put("lang", lang);
            reqPayload.put("ttlSeconds", sessionTtlSeconds);

            Map<String, Object> gwResp = invokeSignedVoiceLabGateway("POST", "/v1/dev/voice-lab/rooms", reqPayload);
            ActiveLabSession created = new ActiveLabSession(
                    merchantId, orderId, sessionId, callAttemptId,
                    request.mode(), lang, roomName, participantIdentity, now, expiresAt);
            activeSession = created;

            return new StartLabSessionResponse(
                    sessionId,
                    callAttemptId,
                    request.mode(),
                    Boolean.TRUE.equals(gwResp.get("simulatedProviders")),
                    lang,
                    Objects.toString(gwResp.get("wsUrl"), null),
                    roomName,
                    participantIdentity,
                    Objects.toString(gwResp.get("participantToken"), null),
                    now,
                    expiresAt,
                    SYNTHETIC_FIXTURE,
                    List.of());
        }
    }

    public LabSessionStatusDto getSessionStatus(UUID sessionId) {
        assertDevelopmentAllowed();
        UUID merchantId = requireMerchantId();
        synchronized (sessionLock) {
            reapExpiredLocked();
            if (activeSession == null || !activeSession.sessionId.equals(sessionId)
                    || !activeSession.merchantId.equals(merchantId)) {
                throw new OrdexaException("Voice Lab session not found or already closed", ErrorCode.RESOURCE_NOT_FOUND, HttpStatus.NOT_FOUND);
            }
            return toStatusDto(activeSession);
        }
    }

    public LabSessionStatusDto submitOfflineTurn(UUID sessionId, OfflineTurnRequest request) {
        assertDevelopmentAllowed();
        UUID merchantId = requireMerchantId();
        synchronized (sessionLock) {
            reapExpiredLocked();
            if (activeSession == null || !activeSession.sessionId.equals(sessionId)
                    || !activeSession.merchantId.equals(merchantId)) {
                throw new OrdexaException("Voice Lab session not found", ErrorCode.RESOURCE_NOT_FOUND, HttpStatus.NOT_FOUND);
            }
            if (activeSession.mode != LabMode.OFFLINE_DETERMINISTIC) {
                throw new OrdexaException("Offline turn submission is only valid in OFFLINE_DETERMINISTIC mode", ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
            }
            if (!"ACTIVE".equals(activeSession.status)) {
                return toStatusDto(activeSession);
            }

            OffsetDateTime now = OffsetDateTime.now(clock);
            String pairLang = activeSession.turns.get(activeSession.turns.size() - 1).language();
            activeSession.turns.add(new Turn(
                    activeSession.turns.size(), "CUSTOMER", request.customerUtterance().strip(), pairLang, null, now));
            if (request.language() != null && !request.language().isBlank()) {
                activeSession.currentLanguage = request.language();
            }
            String nextLang = activeSession.currentLanguage;

            if (!activeSession.recipientVerified) {
                var rc = intentPolicy.verifyRecipientDialogue(
                        List.copyOf(activeSession.turns),
                        SYNTHETIC_FIXTURE.buyerName(),
                        SYNTHETIC_FIXTURE.orderReference(),
                        activeSession.initialLanguage,
                        activeSession.startedAt,
                        now);
                if (rc.verified()) {
                    activeSession.recipientVerified = true;
                    String groundedPrompt = "en-IN".equals(nextLang)
                            ? String.format("Thank you. Your cash-on-delivery order from %s for %s totals %s %s. Would you like to confirm this order for cash on delivery?",
                                    SYNTHETIC_FIXTURE.merchantName(), SYNTHETIC_FIXTURE.itemSummary(), SYNTHETIC_FIXTURE.currency(), SYNTHETIC_FIXTURE.totalAmount())
                            : String.format("धन्यवाद। %s से %s के आपके कैश-ऑन-डिलीवरी ऑर्डर की कुल राशि %s %s है। क्या आप इस ऑर्डर को कन्फर्म करना चाहते हैं?",
                                    SYNTHETIC_FIXTURE.merchantName(), SYNTHETIC_FIXTURE.itemSummary(), SYNTHETIC_FIXTURE.currency(), SYNTHETIC_FIXTURE.totalAmount());
                    activeSession.turns.add(new Turn(activeSession.turns.size(), "AGENT", groundedPrompt, nextLang, null, now));
                } else if (activeSession.turns.size() >= 6) {
                    OutcomeProposal proposal = buildOfflineProposal(activeSession, Intent.WRONG_RECIPIENT, now);
                    activeSession.finalDecision = intentPolicy.evaluate(
                            proposal, SYNTHETIC_FIXTURE.buyerName(), SYNTHETIC_FIXTURE.orderReference(),
                            activeSession.initialLanguage, activeSession.startedAt, true);
                    activeSession.status = "COMPLETED";
                } else {
                    activeSession.turns.add(new Turn(
                            activeSession.turns.size(), "AGENT", CLARIFY_ID_BY_LANG.get(nextLang), nextLang, null, now));
                }
                return toStatusDto(activeSession);
            }

            String lower = request.customerUtterance().toLowerCase(Locale.ROOT);
            if (lower.contains("when will") || lower.contains("delivery") || lower.contains("kab") || lower.contains("कब")) {
                activeSession.turns.add(new Turn(
                        activeSession.turns.size(), "AGENT", DELIVERY_QA_BY_LANG.get(nextLang), nextLang, null, now));
                return toStatusDto(activeSession);
            }
            if (lower.contains("how much") || lower.contains("amount") || lower.contains("kitne")
                    || lower.contains("कितने") || lower.contains("what item") || lower.contains("kya order")) {
                String itemAnswer = "en-IN".equals(nextLang)
                        ? String.format("This cash-on-delivery order from %s is for %s, with %s %s payable on delivery and no extra discount changes available on this call. Would you like to confirm this order?",
                                SYNTHETIC_FIXTURE.merchantName(), SYNTHETIC_FIXTURE.itemSummary(), SYNTHETIC_FIXTURE.currency(), SYNTHETIC_FIXTURE.totalAmount())
                        : String.format("%s का यह कैश-ऑन-डिलीवरी ऑर्डर %s के लिए है, जिसमें डिलीवरी पर %s %s देय हैं और इस कॉल पर कोई अतिरिक्त छूट उपलब्ध नहीं है। क्या आप इस ऑर्डर को कन्फर्म करना चाहते हैं?",
                                SYNTHETIC_FIXTURE.merchantName(), SYNTHETIC_FIXTURE.itemSummary(), SYNTHETIC_FIXTURE.currency(), SYNTHETIC_FIXTURE.totalAmount());
                activeSession.turns.add(new Turn(activeSession.turns.size(), "AGENT", itemAnswer, nextLang, null, now));
                return toStatusDto(activeSession);
            }

            Intent proposedIntent = Intent.CONFIRMED;
            if (lower.contains("cancel") && !lower.contains("don't cancel") && !lower.contains("do not cancel") && !lower.contains("mat")) {
                proposedIntent = Intent.CANCELLATION_REQUESTED;
            } else if (lower.contains("address") || lower.contains("pata") || lower.contains("पता")) {
                proposedIntent = Intent.ADDRESS_CHANGE_REQUESTED;
            } else if (lower.contains("call back") || lower.contains("later") || lower.contains("shaam") || lower.contains("शाम")) {
                proposedIntent = Intent.CALLBACK_REQUESTED;
            }

            OutcomeProposal proposal = buildOfflineProposal(activeSession, proposedIntent, now);
            OutcomeDecision eval = intentPolicy.evaluate(
                    proposal, SYNTHETIC_FIXTURE.buyerName(), SYNTHETIC_FIXTURE.orderReference(),
                    activeSession.initialLanguage, activeSession.startedAt, true);
            if (eval.decision() == REQUIRES_CLARIFICATION && activeSession.turns.size() + 2 <= 16) {
                activeSession.turns.add(new Turn(
                        activeSession.turns.size(), "AGENT", CLARIFY_INTENT_BY_LANG.get(nextLang), nextLang, null, now));
            } else {
                activeSession.finalDecision = eval;
                activeSession.status = "COMPLETED";
            }
            return toStatusDto(activeSession);
        }
    }

    public Map<String, Object> stopSession(UUID sessionId) {
        assertDevelopmentAllowed();
        UUID merchantId = requireMerchantId();
        ActiveLabSession toClose = null;
        synchronized (sessionLock) {
            reapExpiredLocked();
            if (activeSession != null && activeSession.sessionId.equals(sessionId)
                    && activeSession.merchantId.equals(merchantId)) {
                toClose = activeSession;
                toClose.status = "COMPLETED".equals(toClose.status) ? "COMPLETED_CLEANED_UP" : "STOPPED";
                activeSession = null;
            }
        }
        if (toClose != null && toClose.mode != LabMode.OFFLINE_DETERMINISTIC && toClose.roomName != null) {
            deleteGatewayRoomBestEffort(toClose.roomName, toClose.sessionId);
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("sessionId", sessionId.toString());
        result.put("stopped", true);
        if (toClose != null) {
            result.put("finalSnapshot", toStatusDto(toClose));
        }
        return result;
    }

    public boolean isLabRoom(String roomName) {
        return roomName != null && roomName.startsWith("voice-lab-");
    }

    public RecipientContextResponse handleLabRecipientContext(RecipientContextRequest req, boolean attested) {
        assertDevelopmentAllowed();
        synchronized (sessionLock) {
            reapExpiredLocked();
            ActiveLabSession s = activeSession;
            if (s == null || !"ACTIVE".equals(s.status) || !matchesSession(s, req.merchantId(), req.orderId(),
                    req.callSessionId(), req.callAttemptId(), req.providerCallId(), req.roomName())) {
                return RecipientContextResponse.denied(req.requestId(), BINDING_MISMATCH);
            }
            if (!attested) {
                return RecipientContextResponse.denied(req.requestId(), UNTRUSTED_CAPTURE);
            }
            var rc = intentPolicy.verifyRecipientDialogue(
                    req.transcriptTurns(),
                    SYNTHETIC_FIXTURE.buyerName(),
                    SYNTHETIC_FIXTURE.orderReference(),
                    s.initialLanguage,
                    s.startedAt,
                    req.occurredAt());
            if (!rc.verified()) {
                return RecipientContextResponse.denied(req.requestId(), rc.failureReason());
            }
            s.recipientVerified = true;
            return RecipientContextResponse.granted(
                    req.requestId(),
                    new AuthorizedOrderContext(
                            SYNTHETIC_FIXTURE.merchantName(),
                            SYNTHETIC_FIXTURE.itemSummary(),
                            SYNTHETIC_FIXTURE.totalItemUnits(),
                            SYNTHETIC_FIXTURE.totalAmount(),
                            SYNTHETIC_FIXTURE.currency(),
                            SYNTHETIC_FIXTURE.paymentMethod()));
        }
    }

    public OutcomeDecision handleLabOutcomeProposal(OutcomeProposal proposal, boolean attested, String fingerprint) {
        assertDevelopmentAllowed();
        synchronized (sessionLock) {
            reapExpiredLocked();
            ActiveLabSession s = activeSession;
            if (s == null || !matchesSession(s, proposal.merchantId(), proposal.orderId(),
                    proposal.callSessionId(), proposal.callAttemptId(), proposal.providerCallId(), proposal.roomName())) {
                return OutcomeDecision.of(proposal, REJECTED, BINDING_MISMATCH);
            }
            OutcomeDecision replay = s.seenEvents.get(proposal.eventId() + ":" + fingerprint);
            if (replay != null) {
                return OutcomeDecision.of(proposal, DUPLICATE, EVENT_REPLAY);
            }
            if (!attested) {
                return OutcomeDecision.of(proposal, REJECTED, UNTRUSTED_CAPTURE);
            }
            if (!"ACTIVE".equals(s.status)) {
                return OutcomeDecision.of(proposal, STALE_OR_CONFLICTING, ATTEMPT_CLOSED);
            }
            OutcomeDecision finalDecision = intentPolicy.evaluate(
                    proposal,
                    SYNTHETIC_FIXTURE.buyerName(),
                    SYNTHETIC_FIXTURE.orderReference(),
                    s.initialLanguage,
                    s.startedAt,
                    true);
            s.seenEvents.put(proposal.eventId() + ":" + fingerprint, finalDecision);
            s.finalDecision = finalDecision;
            s.turns.clear();
            if (proposal.transcriptTurns() != null) {
                s.turns.addAll(proposal.transcriptTurns());
            }
            s.status = "COMPLETED";
            return finalDecision;
        }
    }

    private static boolean matchesSession(
            ActiveLabSession s, UUID merchantId, UUID orderId, UUID callSessionId,
            UUID callAttemptId, String providerCallId, String roomName) {
        return s.merchantId.equals(merchantId)
                && s.orderId.equals(orderId)
                && s.sessionId.equals(callSessionId)
                && s.callAttemptId.equals(callAttemptId)
                && s.providerCallId.equals(providerCallId)
                && s.roomName.equals(roomName);
    }

    private static OutcomeProposal buildOfflineProposal(ActiveLabSession s, Intent outcome, OffsetDateTime now) {
        return new OutcomeProposal(
                "lab-offline-" + UUID.randomUUID(),
                "CALL_COMPLETED",
                s.sessionId,
                s.callAttemptId,
                s.providerCallId,
                s.roomName,
                outcome,
                15,
                null,
                null,
                null,
                null,
                null,
                List.copyOf(s.turns),
                2,
                s.merchantId,
                s.orderId,
                "VOICE_SERVICE",
                null,
                "LIVE",
                now,
                null);
    }

    private static LabSessionStatusDto toStatusDto(ActiveLabSession s) {
        return new LabSessionStatusDto(
                s.sessionId,
                s.callAttemptId,
                s.mode,
                s.status,
                s.currentLanguage,
                s.roomName,
                s.recipientVerified,
                s.startedAt,
                s.expiresAt,
                SYNTHETIC_FIXTURE,
                s.finalDecision,
                List.copyOf(s.turns));
    }

    private Map<String, Object> fetchGatewayReadinessBestEffort() {
        try {
            return invokeSignedVoiceLabGateway("GET", "/v1/dev/voice-lab/readiness", null);
        } catch (Exception ex) {
            return Map.of("ok", false, "voiceLabEnabled", false, "reason", "VOICE_GATEWAY_LAB_UNAVAILABLE");
        }
    }

    public Map<String, Object> runTtsDiagnostic(TtsDiagnosticRequest request) {
        assertDevelopmentAllowed();
        requireMerchantId();
        String diagMode = (request == null || request.mode() == null || request.mode().isBlank())
                ? "STAGE_C_SARVAM_WS"
                : request.mode();
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("mode", diagMode);
        payload.put("authorizePaidTts", request != null && request.authorizePaidTts());
        return invokeSignedVoiceLabGateway("POST", "/v1/dev/voice-lab/tts-diagnostic", payload);
    }

    public Map<String, Object> runTelephonyPreflight(boolean liveCloud) {
        assertDevelopmentAllowed();
        requireMerchantId();
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("liveCloud", liveCloud);
        return invokeSignedVoiceLabGateway("POST", "/v1/dev/voice-lab/telephony-preflight", payload);
    }

    private void deleteGatewayRoomBestEffort(String roomName, UUID callSessionId) {
        try {
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("cleanup", true);
            if (callSessionId != null) {
                payload.put("callSessionId", callSessionId.toString());
            }
            invokeSignedVoiceLabGateway("DELETE", "/v1/dev/voice-lab/rooms/" + roomName, payload);
        } catch (Exception ignored) {
            // Best-effort cleanup
        }
    }

    private Map<String, Object> invokeSignedVoiceLabGateway(String method, String path, Map<String, Object> bodyObj) {
        try {
            String rawBody = bodyObj == null ? "" : objectMapper.writeValueAsString(bodyObj);
            long ts = clock.instant().getEpochSecond();
            String signedInput = method + ":" + path + ":" + rawBody;
            String signature = signatureVerifier.computeSignature(ts, signedInput);
            URI uri = URI.create(callingProperties.voiceServiceUrl() + path);

            HttpRequest.Builder builder = HttpRequest.newBuilder(uri)
                    .timeout(Duration.ofSeconds(8))
                    .header("X-Northstar-Timestamp", String.valueOf(ts))
                    .header("X-Northstar-Signature", signature);

            if ("GET".equals(method)) {
                builder.GET();
            } else if ("DELETE".equals(method)) {
                builder.header("Content-Type", "application/json")
                        .method("DELETE", HttpRequest.BodyPublishers.ofString(rawBody));
            } else {
                builder.header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(rawBody));
            }

            HttpResponse<String> response = httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofString());
            Map<String, Object> parsed = response.body() == null || response.body().isBlank()
                    ? Map.of()
                    : objectMapper.readValue(response.body(), new TypeReference<>() {});

            if (response.statusCode() >= 200 && response.statusCode() < 300) {
                return parsed;
            }
            String errCode = Objects.toString(parsed.get("error"), "VOICE_LAB_GATEWAY_ERROR");
            String errMsg = Objects.toString(parsed.get("message"), "Voice Lab gateway rejected request: " + errCode);
            HttpStatus status = response.statusCode() == 403 ? HttpStatus.FORBIDDEN
                    : response.statusCode() == 409 ? HttpStatus.CONFLICT
                    : response.statusCode() == 400 ? HttpStatus.BAD_REQUEST
                    : response.statusCode() == 502 ? HttpStatus.BAD_GATEWAY
                    : HttpStatus.SERVICE_UNAVAILABLE;
            throw new OrdexaException(errMsg + " [" + errCode + "]", ErrorCode.CALL_ACTION_NOT_ALLOWED, status);
        } catch (OrdexaException ex) {
            throw ex;
        } catch (Exception ex) {
            throw new OrdexaException(
                    "Unable to reach local Voice Lab gateway",
                    ErrorCode.INTERNAL_ERROR,
                    HttpStatus.SERVICE_UNAVAILABLE);
        }
    }
}
