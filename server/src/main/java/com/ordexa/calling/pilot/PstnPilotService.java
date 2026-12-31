package com.ordexa.calling.pilot;

import static com.ordexa.calling.dto.OutcomeDecision.Category.DUPLICATE;
import static com.ordexa.calling.dto.OutcomeDecision.Category.REJECTED;
import static com.ordexa.calling.dto.OutcomeDecision.Category.REQUIRES_HUMAN_REVIEW;
import static com.ordexa.calling.dto.OutcomeDecision.Category.STALE_OR_CONFLICTING;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.ATTEMPT_CLOSED;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.BINDING_MISMATCH;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.EVENT_REPLAY;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.OPT_OUT_REVIEW;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.SUPERVISED_PILOT_REVIEW_ONLY;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.TELEPHONY_RESULT;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.UNTRUSTED_CAPTURE;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.RecipientContextDtos.AuthorizedOrderContext;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextRequest;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextResponse;
import com.ordexa.calling.entity.CallingConfiguration;
import com.ordexa.calling.entity.CustomerCallingPreference;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.pilot.PstnPilotDtos.PilotOutcomeEvaluationRequest;
import com.ordexa.calling.pilot.PstnPilotDtos.PilotOutcomeReviewRecord;
import com.ordexa.calling.pilot.PstnPilotDtos.PilotReadinessDto;
import com.ordexa.calling.pilot.PstnPilotDtos.PilotSessionDto;
import com.ordexa.calling.pilot.PstnPilotDtos.StartPilotCallRequest;
import com.ordexa.calling.pilot.PstnPilotDtos.SyntheticPilotOrderFixture;
import com.ordexa.calling.repository.CallBusinessActionRepository;
import com.ordexa.calling.repository.CallingConfigurationRepository;
import com.ordexa.calling.repository.CustomerCallingPreferenceRepository;
import com.ordexa.calling.service.CallingDndPolicy;
import com.ordexa.calling.service.CallingIntentPolicy;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.tenant.context.TenantContextHolder;
import java.math.BigDecimal;
import java.net.ConnectException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.env.Environment;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * Isolated Developer-Only Controlled PSTN Pilot Coordinator (Phase 4B.1 Section 8).
 *
 * Enforces:
 * - Disabled by default (`ordexa.calling.pstn-pilot.enabled=true` required) and blocked in `prod`/`production`.
 * - Single explicit Indian mobile allowlist (`ordexa.calling.pstn-pilot.allowlist-e164`).
 * - General merchant queue dispatch blocked in `DispatchCoordinator` whenever pilot mode is enabled.
 * - One synthetic order (`PILOT-ORD-472951`), zero canonical `orders` / `customers` / `call_sessions` mutations.
 * - One concurrent call, one authorized attempt, zero automatic redials, bounded `<= 90s` duration,
 *   budget reservation ceiling, workspace quiet-hours DND check, customer opt-out check, and emergency shutdown.
 */
@Service
@ConditionalOnProperty(prefix = "ordexa.calling.pstn-pilot", name = "enabled", havingValue = "true")
public class PstnPilotService {

    static final SyntheticPilotOrderFixture SYNTHETIC_PILOT_ORDER = new SyntheticPilotOrderFixture(
            "PILOT-ORD-472951",
            "Rohan Verma",
            "Kaveri Crafts",
            "Handwoven Cotton Kurta Set",
            "1499.00",
            "INR",
            "COD",
            "ISOLATED_SYNTHETIC_PILOT_ZERO_CANONICAL_DB_MUTATIONS");

    private final CallingProperties callingProperties;
    private final CallingConfigurationRepository configRepository;
    private final CustomerRepository customerRepository;
    private final CustomerCallingPreferenceRepository preferenceRepository;
    private final CallBusinessActionRepository businessActionRepository;
    private final CallingIntentPolicy intentPolicy;
    private final WebhookSignatureVerifier signatureVerifier;
    private final ObjectMapper objectMapper;
    private final Environment environment;
    private final Clock clock;
    private final HttpClient httpClient;

    private final String rawAllowlist;
    private final int configuredMaxDurationSec;
    private final BigDecimal budgetLimitInr;
    private final BigDecimal defaultReservationInr;
    private final boolean forwardToGateway;

    private final Object pilotLock = new Object();
    private boolean emergencyShutdown = false;
    private String emergencyShutdownReason = null;
    private boolean pilotOptOutSuppressed = false;
    private int consumedAttempts = 0;
    private BigDecimal committedSpendInr = BigDecimal.ZERO;
    private PilotSessionRecord currentSession = null;

    static final class PilotSessionRecord {
        final UUID merchantId;
        final UUID sessionId;
        final UUID callAttemptId;
        final String roomName;
        final String providerCallId;
        final String destinationE164;
        final String language;
        final int maxDurationSeconds;
        final BigDecimal reservedInr;
        final OffsetDateTime createdAt;
        final Map<String, OutcomeDecision> seenEvents = new ConcurrentHashMap<>();
        String status;
        boolean recipientVerified;
        OutcomeDecision finalDecision;
        PilotOutcomeReviewRecord reviewRecord;

        PilotSessionRecord(
                UUID merchantId,
                UUID sessionId,
                UUID callAttemptId,
                String roomName,
                String providerCallId,
                String destinationE164,
                String language,
                int maxDurationSeconds,
                BigDecimal reservedInr,
                OffsetDateTime createdAt) {
            this.merchantId = merchantId;
            this.sessionId = sessionId;
            this.callAttemptId = callAttemptId;
            this.roomName = roomName;
            this.providerCallId = providerCallId;
            this.destinationE164 = destinationE164;
            this.language = language;
            this.maxDurationSeconds = maxDurationSeconds;
            this.reservedInr = reservedInr;
            this.createdAt = createdAt;
            this.status = "ADMITTED";
        }
    }

    public PstnPilotService(
            CallingProperties callingProperties,
            CallingConfigurationRepository configRepository,
            CustomerRepository customerRepository,
            CustomerCallingPreferenceRepository preferenceRepository,
            CallBusinessActionRepository businessActionRepository,
            CallingIntentPolicy intentPolicy,
            WebhookSignatureVerifier signatureVerifier,
            ObjectMapper objectMapper,
            Environment environment,
            Clock clock,
            @Value("${ordexa.calling.pstn-pilot.allowlist-e164:}") String rawAllowlist,
            @Value("${ordexa.calling.pstn-pilot.max-duration-seconds:90}") int configuredMaxDurationSec,
            @Value("${ordexa.calling.pstn-pilot.budget-limit-inr:0.00}") BigDecimal budgetLimitInr,
            @Value("${ordexa.calling.pstn-pilot.default-reservation-inr:4.00}") BigDecimal defaultReservationInr,
            @Value("${ordexa.calling.pstn-pilot.forward-to-gateway:false}") boolean forwardToGateway) {
        this.callingProperties = callingProperties;
        this.configRepository = configRepository;
        this.customerRepository = customerRepository;
        this.preferenceRepository = preferenceRepository;
        this.businessActionRepository = businessActionRepository;
        this.intentPolicy = intentPolicy;
        this.signatureVerifier = signatureVerifier;
        this.objectMapper = objectMapper;
        this.environment = environment;
        this.clock = clock;
        this.rawAllowlist = rawAllowlist == null ? "" : rawAllowlist.trim();
        this.configuredMaxDurationSec = Math.max(15, Math.min(90, configuredMaxDurationSec));
        this.budgetLimitInr = budgetLimitInr != null ? budgetLimitInr : BigDecimal.ZERO;
        this.defaultReservationInr = defaultReservationInr != null ? defaultReservationInr : new BigDecimal("4.00");
        this.forwardToGateway = forwardToGateway;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(4))
                .build();
    }

    private void assertNonProductionProfile() {
        for (String profile : environment.getActiveProfiles()) {
            String lower = profile.toLowerCase(Locale.ROOT);
            if ("prod".equals(lower) || "production".equals(lower)) {
                throw new OrdexaException(
                        "Controlled PSTN Pilot mode is strictly prohibited in production profiles",
                        ErrorCode.ACCESS_DENIED,
                        HttpStatus.FORBIDDEN);
            }
        }
    }

    private List<String> rawAllowlistTokens() {
        if (rawAllowlist.isBlank()) return List.of();
        return Arrays.stream(rawAllowlist.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toList();
    }

    private String resolveSingleAllowlistedIndianMobile() {
        List<String> tokens = rawAllowlistTokens();
        if (tokens.size() != 1) return null;
        String normalized = CallingDndPolicy.normalizeToE164(tokens.get(0));
        if (normalized == null || !normalized.matches("^\\+91[6-9]\\d{9}$")) {
            return null;
        }
        return normalized;
    }

    public PilotReadinessDto getReadiness() {
        assertNonProductionProfile();
        TenantContextHolder.requireActiveWorkspace();
        List<String> tokens = rawAllowlistTokens();
        String singleValid = resolveSingleAllowlistedIndianMobile();
        Map<String, Object> gwReadiness = fetchGatewayPilotReadinessBestEffort();
        synchronized (pilotLock) {
            int remainingAttempts = Math.max(0, 1 - consumedAttempts);
            BigDecimal remainingBudget = budgetLimitInr.subtract(committedSpendInr).max(BigDecimal.ZERO);
            String maskedDest = singleValid != null ? CallingDndPolicy.maskPhone(singleValid) : null;
            boolean gwUp = Boolean.TRUE.equals(gwReadiness.get("gatewayPilotEnabled"))
                    || Boolean.TRUE.equals(gwReadiness.get("ok"));
            Map<String, Object> indicators = new LinkedHashMap<>();
            indicators.put("backend", "UP");
            indicators.put("gateway", gwUp ? "UP" : "UNREACHABLE_OR_DISABLED");
            indicators.put("livekitCloud", "CHECK_READ_ONLY_PREFLIGHT");
            indicators.put("voiceWorker", "CHECK_LOCAL_8081_OR_CLOUD");
            indicators.put("sarvam", "SARVAM_ONLY_DEFERRED_LIVE_TEST");
            indicators.put("vobiz", "PROVIDER_ELIGIBILITY_UNVERIFIED");
            indicators.put("callerId", "CONFIGURED_IN_PRIVATE_PILOT_ENV");
            indicators.put("maskedDestination", maskedDest != null ? maskedDest : "UNCONFIGURED");
            indicators.put("remainingAuthorizedAttempts", remainingAttempts);
            indicators.put("budgetLimitInr", budgetLimitInr);
            indicators.put("remainingBudgetInr", remainingBudget);
            indicators.put("emergencyStop", emergencyShutdown ? "ACTIVE" : "ARMED_READY");
            return new PilotReadinessDto(
                    true,
                    true,
                    true,
                    true,
                    pilotOptOutSuppressed,
                    emergencyShutdown,
                    emergencyShutdownReason,
                    singleValid != null,
                    tokens.size(),
                    maskedDest,
                    1,
                    1,
                    consumedAttempts,
                    remainingAttempts,
                    configuredMaxDurationSec,
                    0,
                    budgetLimitInr,
                    defaultReservationInr,
                    committedSpendInr,
                    SYNTHETIC_PILOT_ORDER,
                    currentSession != null ? toDto(currentSession) : null,
                    indicators,
                    gwReadiness);
        }
    }

    public PilotSessionDto admitPilotCall(StartPilotCallRequest request) {
        assertNonProductionProfile();
        UUID merchantId = TenantContextHolder.requireActiveWorkspace().merchantId();

        if (!Boolean.TRUE.equals(request.confirmConsentingDeveloperDestination())) {
            throw new OrdexaException(
                    "Explicit confirmation of consenting developer-owned destination is required",
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.BAD_REQUEST);
        }

        String allowlisted = resolveSingleAllowlistedIndianMobile();
        if (allowlisted == null) {
            throw new OrdexaException(
                    "Pilot allowlist must contain exactly one valid Indian E.164 mobile number (+91[6-9]XXXXXXXXX)",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.FORBIDDEN);
        }

        String normalizedDest = CallingDndPolicy.normalizeToE164(request.destinationPhone());
        if (normalizedDest == null || !normalizedDest.equals(allowlisted)) {
            throw new OrdexaException(
                    "Destination phone number is not in the explicit developer PSTN pilot allowlist",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.FORBIDDEN);
        }

        String lang = (request.language() == null || request.language().isBlank())
                ? "hi-IN"
                : request.language().trim();
        if (!List.of("en-IN", "hi-IN").contains(lang)) {
            throw new OrdexaException("Unsupported pilot language: " + lang, ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }

        OffsetDateTime now = OffsetDateTime.now(clock);
        CallingConfiguration cfg = configRepository.findByMerchantId(merchantId).orElse(null);
        if (cfg != null) {
            var zone = CallingDndPolicy.resolveZoneOrDefault(cfg.getMerchantTimezone());
            if (CallingDndPolicy.isInDndWindow(
                    now, zone, cfg.getDndStartHourIst(), cfg.getDndEndHourIst(), cfg.getDndResumeMinuteIst())) {
                throw new OrdexaException(
                        "Cannot initiate PSTN pilot call during active merchant quiet-hours / DND window",
                        ErrorCode.CALL_ACTION_NOT_ALLOWED,
                        HttpStatus.UNPROCESSABLE_ENTITY);
            }
        }

        // Honor existing workspace opt-out / provisional opt-out even in developer pilot mode
        for (Customer c : customerRepository.findByMerchantIdOrderByCreatedAtDesc(merchantId)) {
            if (normalizedDest.equals(CallingDndPolicy.normalizeToE164(c.getPhoneNumber()))) {
                boolean permOptOut = preferenceRepository.findByMerchantIdAndCustomerId(merchantId, c.getId())
                        .map(CustomerCallingPreference::isOptedOut).orElse(false);
                boolean provOptOut = businessActionRepository
                        .existsByMerchantIdAndCustomerIdAndProvisionalOptOutActiveTrue(merchantId, c.getId());
                if (permOptOut || provOptOut) {
                    throw new OrdexaException(
                            "Destination phone has an active voice opt-out in this workspace",
                            ErrorCode.CALL_ACTION_NOT_ALLOWED,
                            HttpStatus.UNPROCESSABLE_ENTITY);
                }
            }
        }

        int boundedDuration = request.maxDurationSeconds() != null
                ? Math.min(configuredMaxDurationSec, request.maxDurationSeconds())
                : configuredMaxDurationSec;
        BigDecimal reservation = request.reservationInr() != null ? request.reservationInr() : defaultReservationInr;

        synchronized (pilotLock) {
            if (emergencyShutdown) {
                throw new OrdexaException(
                        "PSTN pilot emergency shutdown is active: " + emergencyShutdownReason,
                        ErrorCode.CALL_ACTION_NOT_ALLOWED,
                        HttpStatus.LOCKED);
            }
            if (pilotOptOutSuppressed) {
                throw new OrdexaException(
                        "Opt-out suppression is active for this controlled pilot; further contact is blocked",
                        ErrorCode.CALL_ACTION_NOT_ALLOWED,
                        HttpStatus.UNPROCESSABLE_ENTITY);
            }
            if (currentSession != null && "ADMITTED".equals(currentSession.status)) {
                throw new OrdexaException(
                        "One controlled PSTN pilot call is already active (max concurrent = 1)",
                        ErrorCode.CONCURRENT_MODIFICATION,
                        HttpStatus.CONFLICT);
            }
            if (consumedAttempts >= 1) {
                throw new OrdexaException(
                        "Single authorized PSTN pilot attempt (1/1) has already been used; automatic redials are disabled",
                        ErrorCode.CALL_ACTION_NOT_ALLOWED,
                        HttpStatus.FORBIDDEN);
            }
            if (budgetLimitInr.compareTo(BigDecimal.ZERO) <= 0
                    || committedSpendInr.add(reservation).compareTo(budgetLimitInr) > 0) {
                throw new OrdexaException(
                        "PSTN pilot budget limit (" + budgetLimitInr + " INR) is zero or insufficient for reservation",
                        ErrorCode.CALL_ACTION_NOT_ALLOWED,
                        HttpStatus.FORBIDDEN);
            }

            UUID sessionId = UUID.randomUUID();
            UUID attemptId = UUID.randomUUID();
            String account = callingProperties.providerAccount() != null && !callingProperties.providerAccount().isBlank()
                    ? callingProperties.providerAccount().trim()
                    : "default";
            String roomName = "northstar-pilot-" + account + "-" + attemptId;
            String providerCallId = "voice-" + account + "-" + attemptId;

            if (forwardToGateway) {
                try {
                    forwardPilotOriginateToGateway(merchantId, sessionId, attemptId, normalizedDest, lang);
                } catch (AmbiguousOriginationException ex) {
                    consumedAttempts++;
                    PilotSessionRecord ambiguousRecord = new PilotSessionRecord(
                            merchantId, sessionId, attemptId, roomName, providerCallId,
                            normalizedDest, lang, boundedDuration, reservation, now);
                    ambiguousRecord.status = "AMBIGUOUS_ORIGINATION";
                    currentSession = ambiguousRecord;
                    throw ex.cause;
                }
            }

            consumedAttempts++;
            currentSession = new PilotSessionRecord(
                    merchantId, sessionId, attemptId, roomName, providerCallId,
                    normalizedDest, lang, boundedDuration, reservation, now);
            return toDto(currentSession);
        }
    }

    public PilotSessionDto evaluatePilotOutcome(UUID sessionId, PilotOutcomeEvaluationRequest request) {
        assertNonProductionProfile();
        UUID merchantId = TenantContextHolder.requireActiveWorkspace().merchantId();

        synchronized (pilotLock) {
            if (currentSession == null || !currentSession.sessionId.equals(sessionId)
                    || !currentSession.merchantId.equals(merchantId)) {
                throw new OrdexaException("Pilot session not found", ErrorCode.RESOURCE_NOT_FOUND, HttpStatus.NOT_FOUND);
            }
            if (!"ADMITTED".equals(currentSession.status)) {
                throw new OrdexaException(
                        "Pilot session is already closed (" + currentSession.status + "); redials and duplicate outcomes are blocked",
                        ErrorCode.CONCURRENT_MODIFICATION,
                        HttpStatus.CONFLICT);
            }

            OffsetDateTime now = OffsetDateTime.now(clock);
            OutcomeProposal proposal = new OutcomeProposal(
                    "pilot-evt-" + UUID.randomUUID(),
                    "CALL_COMPLETED",
                    currentSession.sessionId,
                    currentSession.callAttemptId,
                    currentSession.providerCallId,
                    currentSession.roomName,
                    request.outcome(),
                    18,
                    null,
                    null,
                    null,
                    Boolean.TRUE.equals(request.customerOptOut()),
                    request.failureReason(),
                    request.transcriptTurns() != null ? request.transcriptTurns() : List.of(),
                    2,
                    merchantId,
                    UUID.nameUUIDFromBytes(SYNTHETIC_PILOT_ORDER.syntheticOrderRef().getBytes()),
                    "VOICE_SERVICE",
                    "default",
                    "LIVE",
                    now,
                    request.callbackPreference(),
                    null);

            OutcomeDecision rawDecision = intentPolicy.evaluate(
                    proposal,
                    SYNTHETIC_PILOT_ORDER.customerName(),
                    SYNTHETIC_PILOT_ORDER.syntheticOrderRef(),
                    currentSession.language,
                    currentSession.createdAt,
                    true);

            OutcomeDecision supervisedDecision = enforceSupervisedReviewOnly(currentSession, proposal, rawDecision, now);
            currentSession.finalDecision = supervisedDecision;
            currentSession.status = "COMPLETED_NO_REDIAL";
            committedSpendInr = committedSpendInr.add(new BigDecimal("0.95"));
            return toDto(currentSession);
        }
    }

    public boolean isPilotRoom(String roomName) {
        return roomName != null && roomName.startsWith("northstar-pilot-");
    }

    private static UUID syntheticOrderUuid() {
        return UUID.nameUUIDFromBytes(SYNTHETIC_PILOT_ORDER.syntheticOrderRef().getBytes());
    }

    private static boolean matchesPilotSession(
            PilotSessionRecord s, UUID merchantId, UUID orderId, UUID callSessionId,
            UUID callAttemptId, String providerCallId, String roomName) {
        return s.merchantId.equals(merchantId)
                && syntheticOrderUuid().equals(orderId)
                && s.sessionId.equals(callSessionId)
                && s.callAttemptId.equals(callAttemptId)
                && s.providerCallId.equals(providerCallId)
                && s.roomName.equals(roomName);
    }

    /**
     * Evaluates `/api/v1/calling/webhooks/context` for an isolated `northstar-pilot-*` room
     * in-memory without touching PostgreSQL `orders` or `call_sessions`.
     */
    public RecipientContextResponse handlePilotRecipientContext(RecipientContextRequest req, boolean attested) {
        assertNonProductionProfile();
        synchronized (pilotLock) {
            if (emergencyShutdown || currentSession == null || !"ADMITTED".equals(currentSession.status)
                    || !matchesPilotSession(currentSession, req.merchantId(), req.orderId(),
                            req.callSessionId(), req.callAttemptId(), req.providerCallId(), req.roomName())) {
                return RecipientContextResponse.denied(req.requestId(), BINDING_MISMATCH);
            }
            if (!attested) {
                return RecipientContextResponse.denied(req.requestId(), UNTRUSTED_CAPTURE);
            }
            var rc = intentPolicy.verifyRecipientDialogue(
                    req.transcriptTurns(),
                    SYNTHETIC_PILOT_ORDER.customerName(),
                    SYNTHETIC_PILOT_ORDER.syntheticOrderRef(),
                    currentSession.language,
                    currentSession.createdAt,
                    req.occurredAt());
            if (!rc.verified()) {
                return RecipientContextResponse.denied(req.requestId(), rc.failureReason());
            }
            currentSession.recipientVerified = true;
            return RecipientContextResponse.granted(
                    req.requestId(),
                    new AuthorizedOrderContext(
                            SYNTHETIC_PILOT_ORDER.merchantName(),
                            SYNTHETIC_PILOT_ORDER.itemSummary(),
                            1,
                            SYNTHETIC_PILOT_ORDER.totalAmount(),
                            SYNTHETIC_PILOT_ORDER.currency(),
                            SYNTHETIC_PILOT_ORDER.paymentMethod()));
        }
    }

    /**
     * Evaluates `/api/v1/calling/webhooks/provider` for an isolated `northstar-pilot-*` room
     * in-memory without mutating canonical PostgreSQL tables.
     */
    public OutcomeDecision handlePilotOutcomeProposal(OutcomeProposal proposal, boolean attested, String fingerprint) {
        assertNonProductionProfile();
        synchronized (pilotLock) {
            if (currentSession == null || !matchesPilotSession(currentSession, proposal.merchantId(), proposal.orderId(),
                    proposal.callSessionId(), proposal.callAttemptId(), proposal.providerCallId(), proposal.roomName())) {
                return OutcomeDecision.of(proposal, REJECTED, BINDING_MISMATCH);
            }
            OutcomeDecision replay = currentSession.seenEvents.get(proposal.eventId() + ":" + fingerprint);
            if (replay != null) {
                return OutcomeDecision.of(proposal, DUPLICATE, EVENT_REPLAY);
            }
            if (!attested) {
                return OutcomeDecision.of(proposal, REJECTED, UNTRUSTED_CAPTURE);
            }
            if (emergencyShutdown || !"ADMITTED".equals(currentSession.status)) {
                return OutcomeDecision.of(proposal, STALE_OR_CONFLICTING, ATTEMPT_CLOSED);
            }
            OutcomeDecision rawDecision = intentPolicy.evaluate(
                    proposal,
                    SYNTHETIC_PILOT_ORDER.customerName(),
                    SYNTHETIC_PILOT_ORDER.syntheticOrderRef(),
                    currentSession.language,
                    currentSession.createdAt,
                    true);
            OutcomeDecision supervisedDecision = enforceSupervisedReviewOnly(
                    currentSession, proposal, rawDecision, OffsetDateTime.now(clock));
            currentSession.seenEvents.put(proposal.eventId() + ":" + fingerprint, supervisedDecision);
            currentSession.finalDecision = supervisedDecision;
            currentSession.status = "COMPLETED_NO_REDIAL";
            committedSpendInr = committedSpendInr.add(new BigDecimal("0.95"));
            return supervisedDecision;
        }
    }

    /**
     * Phase 4D.3 supervised pilot guarantee:
     * - Never auto-executes confirmations or cancellations (`applied = false` always).
     * - Records proposed outcomes separately for human review.
     * - Respects opt-outs immediately by locking `pilotOptOutSuppressed = true`.
     * - Preserves telephony-only outcomes (`NO_ANSWER`, `BUSY`, `CALL_FAILED`, `INVALID_NUMBER`).
     */
    private OutcomeDecision enforceSupervisedReviewOnly(
            PilotSessionRecord session,
            OutcomeProposal proposal,
            OutcomeDecision rawDecision,
            OffsetDateTime recordedAt) {
        if (rawDecision.reason() == TELEPHONY_RESULT) {
            return rawDecision;
        }
        boolean optOutDetected = Boolean.TRUE.equals(proposal.customerOptOut())
                || rawDecision.reason() == OPT_OUT_REVIEW;
        if (optOutDetected) {
            pilotOptOutSuppressed = true;
            OutcomeDecision optOutReview = new OutcomeDecision(
                    proposal.eventId(), REQUIRES_HUMAN_REVIEW, OPT_OUT_REVIEW, false, false, true);
            session.reviewRecord = new PilotOutcomeReviewRecord(
                    proposal.outcome(),
                    rawDecision.decision(),
                    rawDecision.reason(),
                    true,
                    true,
                    true,
                    true,
                    "Opt-out detected during supervised pilot; future pilot contact immediately suppressed pending human review.",
                    recordedAt);
            return optOutReview;
        }
        boolean wouldAutoExecute = rawDecision.applied() || rawDecision.decision() == OutcomeDecision.Category.AUTHORIZED;
        OutcomeDecision effectiveDecision = wouldAutoExecute
                ? new OutcomeDecision(proposal.eventId(), REQUIRES_HUMAN_REVIEW, SUPERVISED_PILOT_REVIEW_ONLY, false, false, true)
                : new OutcomeDecision(proposal.eventId(), rawDecision.decision(), rawDecision.reason(), false, rawDecision.idempotentReplay(), rawDecision.reviewRequired());
        session.reviewRecord = new PilotOutcomeReviewRecord(
                proposal.outcome(),
                rawDecision.decision(),
                rawDecision.reason(),
                false,
                true,
                true,
                true,
                wouldAutoExecute
                        ? "Supervised pilot prevented automatic execution; proposed outcome recorded for human review (SARVAM_ONLY Blind V5: 76.43% accuracy)."
                        : "Non-mutating pilot outcome recorded for human review; no canonical order state changed.",
                recordedAt);
        return effectiveDecision;
    }

    public PilotSessionDto terminatePilotSession(UUID sessionId, String reason) {
        assertNonProductionProfile();
        UUID merchantId = TenantContextHolder.requireActiveWorkspace().merchantId();
        String effectiveReason = (reason == null || reason.isBlank())
                ? "Terminated manually by workspace administrator"
                : reason.trim();
        String roomToTerminate;
        PilotSessionDto result;
        synchronized (pilotLock) {
            if (currentSession == null || !currentSession.sessionId.equals(sessionId)
                    || !currentSession.merchantId.equals(merchantId)) {
                throw new OrdexaException("Pilot session not found", ErrorCode.RESOURCE_NOT_FOUND, HttpStatus.NOT_FOUND);
            }
            if (!"ADMITTED".equals(currentSession.status) && !"AMBIGUOUS_ORIGINATION".equals(currentSession.status)) {
                throw new OrdexaException(
                        "Pilot session is already closed (" + currentSession.status + ")",
                        ErrorCode.CONCURRENT_MODIFICATION,
                        HttpStatus.CONFLICT);
            }
            roomToTerminate = currentSession.roomName;
            currentSession.status = "TERMINATED_BY_OPERATOR_NO_REDIAL";
            result = toDto(currentSession);
        }
        if (forwardToGateway) {
            propagateTerminateToGatewayBestEffort(sessionId, roomToTerminate, effectiveReason);
        }
        return result;
    }

    private void propagateTerminateToGatewayBestEffort(UUID sessionId, String roomName, String reason) {
        try {
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("sessionId", sessionId.toString());
            body.put("roomName", roomName);
            body.put("reason", reason);
            String raw = objectMapper.writeValueAsString(body);
            String path = "/v1/dev/pstn-pilot/terminate";
            long ts = Instant.now(clock).getEpochSecond();
            String sig = signatureVerifier.computeSignature(ts, "POST:" + path + ":" + raw);
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(callingProperties.voiceServiceUrl().replaceAll("/+$", "") + path))
                    .timeout(Duration.ofSeconds(4))
                    .header("Content-Type", "application/json")
                    .header("X-Northstar-Timestamp", Long.toString(ts))
                    .header("X-Northstar-Signature", sig)
                    .POST(HttpRequest.BodyPublishers.ofString(raw))
                    .build();
            httpClient.send(req, HttpResponse.BodyHandlers.discarding());
        } catch (Exception ignored) {
            // Best-effort gateway hangup propagation; coordinator state is already closed with zero redials
        }
    }

    public PilotReadinessDto triggerEmergencyShutdown(String reason) {
        assertNonProductionProfile();
        TenantContextHolder.requireActiveWorkspace();
        String effectiveReason;
        String activeRoomToTerminate = null;
        synchronized (pilotLock) {
            emergencyShutdown = true;
            effectiveReason = (reason == null || reason.isBlank())
                    ? "Triggered by workspace administrator"
                    : reason.trim();
            emergencyShutdownReason = effectiveReason;
            if (currentSession != null
                    && ("ADMITTED".equals(currentSession.status)
                            || "AMBIGUOUS_ORIGINATION".equals(currentSession.status))) {
                activeRoomToTerminate = currentSession.roomName;
                currentSession.status = "ABORTED_EMERGENCY_SHUTDOWN";
            }
        }
        if (forwardToGateway) {
            propagateEmergencyStopToGatewayBestEffort(effectiveReason, activeRoomToTerminate);
        }
        return getReadiness();
    }

    private void propagateEmergencyStopToGatewayBestEffort(String reason, String roomName) {
        try {
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("reason", reason);
            if (roomName != null) {
                body.put("roomName", roomName);
            }
            String raw = objectMapper.writeValueAsString(body);
            String path = "/v1/dev/pstn-pilot/emergency-stop";
            long ts = Instant.now(clock).getEpochSecond();
            String sig = signatureVerifier.computeSignature(ts, "POST:" + path + ":" + raw);
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(callingProperties.voiceServiceUrl().replaceAll("/+$", "") + path))
                    .timeout(Duration.ofSeconds(4))
                    .header("Content-Type", "application/json")
                    .header("X-Northstar-Timestamp", Long.toString(ts))
                    .header("X-Northstar-Signature", sig)
                    .POST(HttpRequest.BodyPublishers.ofString(raw))
                    .build();
            httpClient.send(req, HttpResponse.BodyHandlers.discarding());
        } catch (Exception ignored) {
            // Best-effort gateway emergency stop propagation; local pilot coordinator is already halted
        }
    }

    private PilotSessionDto toDto(PilotSessionRecord r) {
        return new PilotSessionDto(
                r.sessionId,
                r.callAttemptId,
                r.roomName,
                r.providerCallId,
                SYNTHETIC_PILOT_ORDER.syntheticOrderRef(),
                CallingDndPolicy.maskPhone(r.destinationE164),
                r.language,
                r.status,
                r.maxDurationSeconds,
                0,
                r.reservedInr,
                r.createdAt,
                r.finalDecision,
                true,
                r.reviewRecord);
    }

    private void forwardPilotOriginateToGateway(
            UUID merchantId, UUID sessionId, UUID attemptId, String destinationE164, String lang) {
        try {
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("merchantId", merchantId.toString());
            body.put("orderId", UUID.nameUUIDFromBytes(SYNTHETIC_PILOT_ORDER.syntheticOrderRef().getBytes()).toString());
            body.put("callSessionId", sessionId.toString());
            body.put("callAttemptId", attemptId.toString());
            body.put("syntheticOrderRef", SYNTHETIC_PILOT_ORDER.syntheticOrderRef());
            body.put("phone", destinationE164);
            body.put("lang", lang);
            String raw = objectMapper.writeValueAsString(body);
            String path = "/v1/dev/pstn-pilot/originate";
            long ts = Instant.now(clock).getEpochSecond();
            String sig = signatureVerifier.computeSignature(ts, "POST:" + path + ":" + raw);
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(callingProperties.voiceServiceUrl().replaceAll("/+$", "") + path))
                    .timeout(Duration.ofSeconds(8))
                    .header("Content-Type", "application/json")
                    .header("X-Northstar-Timestamp", Long.toString(ts))
                    .header("X-Northstar-Signature", sig)
                    .POST(HttpRequest.BodyPublishers.ofString(raw))
                    .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            if (resp.statusCode() >= 400) {
                boolean preDialReleased = false;
                try {
                    if (resp.body() != null && !resp.body().isBlank()) {
                        Map<String, Object> parsedErr = objectMapper.readValue(resp.body(), new TypeReference<>() {});
                        preDialReleased = Boolean.TRUE.equals(parsedErr.get("preDialReleased"));
                    }
                } catch (Exception ignored) {
                    // Unparseable error body treated carefully by HTTP status code below
                }
                boolean cleanPreDialReject = preDialReleased
                        || (resp.statusCode() < 500 && resp.statusCode() != 408);
                OrdexaException rejection = new OrdexaException(
                        "Voice gateway rejected pilot origination (HTTP " + resp.statusCode() + ")",
                        ErrorCode.CALL_ACTION_NOT_ALLOWED,
                        cleanPreDialReject ? HttpStatus.BAD_GATEWAY : HttpStatus.SERVICE_UNAVAILABLE);
                if (cleanPreDialReject) {
                    throw rejection;
                }
                throw new AmbiguousOriginationException(rejection);
            }
        } catch (AmbiguousOriginationException | OrdexaException ex) {
            throw ex;
        } catch (Exception ex) {
            if (hasRootCause(ex, ConnectException.class)) {
                throw new OrdexaException(
                        "Voice gateway unreachable during pilot origination",
                        ErrorCode.CALL_ACTION_NOT_ALLOWED,
                        HttpStatus.BAD_GATEWAY);
            }
            throw new AmbiguousOriginationException(new OrdexaException(
                    "Voice gateway pilot origination outcome uncertain after request dispatch; redials locked",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.SERVICE_UNAVAILABLE));
        }
    }

    private static boolean hasRootCause(Throwable ex, Class<? extends Throwable> targetType) {
        Throwable cur = ex;
        while (cur != null) {
            if (targetType.isInstance(cur)) {
                return true;
            }
            cur = cur.getCause();
        }
        return false;
    }

    private static final class AmbiguousOriginationException extends RuntimeException {
        final OrdexaException cause;

        AmbiguousOriginationException(OrdexaException cause) {
            super(cause.getMessage(), cause);
            this.cause = cause;
        }
    }

    private Map<String, Object> fetchGatewayPilotReadinessBestEffort() {
        try {
            String path = "/v1/dev/pstn-pilot/readiness";
            long ts = Instant.now(clock).getEpochSecond();
            String sig = signatureVerifier.computeSignature(ts, "GET:" + path + ":");
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(callingProperties.voiceServiceUrl().replaceAll("/+$", "") + path))
                    .timeout(Duration.ofSeconds(2))
                    .header("X-Northstar-Timestamp", Long.toString(ts))
                    .header("X-Northstar-Signature", sig)
                    .GET()
                    .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            if (resp.statusCode() == 200) {
                return objectMapper.readValue(resp.body(), new TypeReference<>() {});
            }
            return Map.of("gatewayPilotEnabled", false, "httpStatus", resp.statusCode());
        } catch (Exception ex) {
            return Map.of("gatewayPilotEnabled", false, "reason", "UNREACHABLE_OR_DISABLED");
        }
    }
}
