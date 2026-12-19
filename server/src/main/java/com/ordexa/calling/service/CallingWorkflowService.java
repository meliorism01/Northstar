package com.ordexa.calling.service;

import static com.ordexa.calling.dto.OutcomeDecision.Category.DUPLICATE;
import static com.ordexa.calling.dto.OutcomeDecision.Category.REJECTED;
import static com.ordexa.calling.dto.OutcomeDecision.Category.STALE_OR_CONFLICTING;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.BINDING_MISMATCH;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.EVENT_CONFLICT;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.EVENT_REPLAY;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.TELEPHONY_RESULT;

import com.ordexa.auth.entity.AuditLog;
import com.ordexa.auth.token.AuditLogRepository;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.dto.CallingDtos.CallAttemptDto;
import com.ordexa.calling.dto.CallingDtos.CallEventDto;
import com.ordexa.calling.dto.CallingDtos.CallQueueItemDto;
import com.ordexa.calling.dto.CallingDtos.CallSessionDetailDto;
import com.ordexa.calling.dto.CallingDtos.CallTranscriptTurnDto;
import com.ordexa.calling.dto.CallingDtos.CallingConfigurationDto;
import com.ordexa.calling.dto.CallingDtos.CallingOverviewDto;
import com.ordexa.calling.dto.CallingDtos.ManualCallActionRequest;
import com.ordexa.calling.dto.CallingDtos.OrderLineBriefDto;
import com.ordexa.calling.dto.CallingDtos.SyncEligibleOrdersResponse;
import com.ordexa.calling.dto.CallingDtos.UpdateCallingConfigurationRequest;
import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.RecipientContextDtos.AuthorizedOrderContext;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextRequest;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextResponse;
import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.entity.CallAttemptStatus;
import com.ordexa.calling.entity.CallEvent;
import com.ordexa.calling.entity.CallOutcome;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.entity.CallTranscript;
import com.ordexa.calling.entity.CallingConfiguration;
import com.ordexa.calling.entity.CustomerCallingPreference;
import com.ordexa.calling.events.OrderCreatedForCallingEvent;
import com.ordexa.calling.integration.SandboxVoiceCallingProvider;
import com.ordexa.calling.integration.VoiceCallingProvider;
import com.ordexa.calling.repository.CallAttemptRepository;
import com.ordexa.calling.repository.CallEventRepository;
import com.ordexa.calling.repository.CallSessionRepository;
import com.ordexa.calling.repository.CallTranscriptRepository;
import com.ordexa.calling.repository.CallingConfigurationRepository;
import com.ordexa.calling.repository.CustomerCallingPreferenceRepository;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.common.response.PagedResponse;
import com.ordexa.common.validation.PaginationValidator;
import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.intelligence.entity.CustomerBehaviouralEvent;
import com.ordexa.customer.intelligence.entity.CustomerBehaviouralEventType;
import com.ordexa.customer.intelligence.repository.CustomerBehaviouralEventRepository;
import com.ordexa.merchant.entity.Merchant;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderItem;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.OrderStatusHistory;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.repository.OrderItemRepository;
import com.ordexa.order.repository.OrderRepository;
import com.ordexa.order.repository.OrderStatusHistoryRepository;
import com.ordexa.risk.RtoRiskAssessmentDto;
import com.ordexa.risk.RtoRiskScoringService;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.criteria.Join;
import jakarta.persistence.criteria.Predicate;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.EventListener;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Core orchestration service for the NORTHSTAR AI Calling Agent.
 *
 * Enforces the foundational business rule: EVERY eligible Cash-on-Delivery (COD)
 * order enters the AI calling workflow regardless of its RTO risk score.
 */
@Service
public class CallingWorkflowService {

    private static final Logger log = LoggerFactory.getLogger(CallingWorkflowService.class);
    private static final Set<String> ALLOWED_SORT_FIELDS =
            Set.of("createdAt", "nextAttemptAt", "lastAttemptAt", "rtoRiskScoreSnapshot", "attemptCount");

    private final DispatchOutbox outbox;
    private final CallingProperties callingProperties;
    private final CallingConfigurationRepository configRepository;
    private final CustomerCallingPreferenceRepository preferenceRepository;
    private final CallSessionRepository sessionRepository;
    private final CallAttemptRepository attemptRepository;
    private final CallTranscriptRepository transcriptRepository;
    private final CallEventRepository eventRepository;
    private final OrderRepository orderRepository;
    private final OrderItemRepository orderItemRepository;
    private final OrderStatusHistoryRepository statusHistoryRepository;
    private final EntityManager entityManager;
    private final CallingOutcomeAuthorization authorization;
    private final CustomerBehaviouralEventRepository behaviouralEventRepository;
    private final AuditLogRepository auditLogRepository;
    private final RtoRiskScoringService rtoRiskScoringService;
    private final CallingBusinessActionService businessActionService;
    private final PostCallIntelligenceService postCallIntelligence;
    private final Map<String, VoiceCallingProvider> providersByCode;
    private final Clock clock;

    public CallingWorkflowService(
            DispatchOutbox outbox,
            CallingProperties callingProperties,
            CallingConfigurationRepository configRepository,
            CustomerCallingPreferenceRepository preferenceRepository,
            CallSessionRepository sessionRepository,
            CallAttemptRepository attemptRepository,
            CallTranscriptRepository transcriptRepository,
            CallEventRepository eventRepository,
            OrderRepository orderRepository,
            OrderItemRepository orderItemRepository,
            OrderStatusHistoryRepository statusHistoryRepository,
            EntityManager entityManager,
            CallingOutcomeAuthorization authorization,
            CustomerBehaviouralEventRepository behaviouralEventRepository,
            AuditLogRepository auditLogRepository,
            RtoRiskScoringService rtoRiskScoringService,
            CallingBusinessActionService businessActionService,
            PostCallIntelligenceService postCallIntelligence,
            List<VoiceCallingProvider> providers,
            Clock clock) {
        this.outbox = outbox;
        this.callingProperties = callingProperties;
        this.configRepository = configRepository;
        this.preferenceRepository = preferenceRepository;
        this.sessionRepository = sessionRepository;
        this.attemptRepository = attemptRepository;
        this.transcriptRepository = transcriptRepository;
        this.eventRepository = eventRepository;
        this.orderRepository = orderRepository;
        this.orderItemRepository = orderItemRepository;
        this.statusHistoryRepository = statusHistoryRepository;
        this.entityManager = entityManager;
        this.authorization = authorization;
        this.behaviouralEventRepository = behaviouralEventRepository;
        this.auditLogRepository = auditLogRepository;
        this.rtoRiskScoringService = rtoRiskScoringService;
        this.businessActionService = businessActionService;
        this.postCallIntelligence = postCallIntelligence;
        this.providersByCode = providers.stream()
                .collect(Collectors.toMap(
                        p -> p.providerCode().toUpperCase(Locale.ROOT),
                        Function.identity()));
        this.clock = clock;
    }

    @EventListener
    @org.springframework.core.annotation.Order(100)
    @Transactional
    public void onOrderCreated(OrderCreatedForCallingEvent event) {
        if (event == null || event.merchantId() == null || event.orderId() == null
                || !Boolean.TRUE.equals(callingProperties.enabled())) {
            return;
        }
        entityManager.flush();
        enrollLockedCanonicalOrder(event.merchantId(), event.orderId(), true);
    }

    /**
     * Enrolls a COD order into the AI verification queue regardless of RTO risk score.
     * Idempotent per (merchantId, orderId) under a row-level pessimistic lock on orders.
     */
    @Transactional
    public Optional<CallSession> enrollCodOrderIfEligible(Order order, boolean autoDispatchIfPermittedWindow) {
        if (order == null || order.getMerchantId() == null || order.getId() == null) {
            return Optional.empty();
        }
        entityManager.flush();
        return enrollLockedCanonicalOrder(order.getMerchantId(), order.getId(), autoDispatchIfPermittedWindow);
    }

    Optional<CallSession> enrollLockedCanonicalOrder(
            UUID merchantId,
            UUID orderId,
            boolean autoDispatchIfPermittedWindow) {
        Order order = orderRepository.lockByIdAndMerchantId(orderId, merchantId).orElse(null);
        if (order == null) {
            return Optional.empty();
        }

        Optional<CallSession> existing = sessionRepository.findByMerchantIdAndOrder_Id(merchantId, orderId);
        if (existing.isPresent()) {
            return existing;
        }

        if (!CallingEnrollmentService.isEligibleForInitialVerification(order)) {
            return Optional.empty();
        }

        CallingConfiguration cfg = getOrCreateConfigEntity(merchantId);
        Customer customer = order.getCustomer();
        OffsetDateTime now = OffsetDateTime.now(clock);

        // Compute initial 4-pillar RTO risk strictly as an informational snapshot.
        // NEVER use RTO risk score to suppress or skip initial COD verification calls!
        RtoRiskAssessmentDto initialRisk = rtoRiskScoringService.assessOrder(order, customer, null);

        CustomerCallingPreference pref = preferenceRepository
                .findByMerchantIdAndCustomerId(merchantId, customer.getId())
                .orElse(null);

        String resolvedLang = (pref != null && pref.getPreferredLanguage() != null && !pref.getPreferredLanguage().isBlank())
                ? pref.getPreferredLanguage()
                : cfg.getDefaultLanguage();

        String idempotencyKey = "cod-verify:" + merchantId + ":" + order.getId();
        String rawPhone = customer.getPhoneNumber();
        String normalizedPhone = CallingDndPolicy.normalizeToE164(rawPhone);
        String phone = normalizedPhone != null ? normalizedPhone : (rawPhone != null ? rawPhone : "UNKNOWN");

        if (!cfg.isEnabled()) {
            CallSession paused = new CallSession(
                    UUID.randomUUID(),
                    merchantId,
                    order,
                    customer,
                    idempotencyKey,
                    phone,
                    resolvedLang,
                    CallSessionStatus.STOPPED,
                    cfg.getMaxAttempts(),
                    initialRisk.totalRiskScore(),
                    initialRisk.riskBand(),
                    null);
            paused.setDoNotCallFurther(true);
            paused.setRecommendedAction("Merchant automated calling was disabled at order creation.");
            CallSession saved = sessionRepository.save(paused);
            recordEvent(saved, null, null, "ENROLLED_PAUSED", "SYSTEM",
                    "Order enrolled while merchant calling configuration was disabled", now);
            return Optional.of(saved);
        }

        if (businessActionService.isVoiceCallingSuppressed(merchantId, customer.getId())) {
            String optReason = (pref != null && pref.getOptedOutReason() != null)
                    ? pref.getOptedOutReason()
                    : "Provisional or confirmed customer voice opt-out active";
            CallSession optedOutSession = new CallSession(
                    UUID.randomUUID(),
                    merchantId,
                    order,
                    customer,
                    idempotencyKey,
                    phone,
                    resolvedLang,
                    CallSessionStatus.STOPPED,
                    cfg.getMaxAttempts(),
                    initialRisk.totalRiskScore(),
                    initialRisk.riskBand(),
                    null);
            optedOutSession.setDoNotCallFurther(true);
            optedOutSession.setRecommendedAction("Customer opted out of automated voice calls (opt-out honored).");
            CallSession saved = sessionRepository.save(optedOutSession);
            recordEvent(saved, null, null, "SKIPPED_DNC_OPT_OUT", "SYSTEM",
                    "Suppressed automated call because customer opted out (" + optReason + ")", now);
            return Optional.of(saved);
        }

        if (normalizedPhone == null) {
            CallSession invalidSession = new CallSession(
                    UUID.randomUUID(),
                    merchantId,
                    order,
                    customer,
                    idempotencyKey,
                    phone != null ? phone : "UNKNOWN",
                    resolvedLang,
                    CallSessionStatus.COMPLETED,
                    cfg.getMaxAttempts(),
                    initialRisk.totalRiskScore(),
                    initialRisk.riskBand(),
                    null);
            invalidSession.setFinalOutcome(CallOutcome.INVALID_NUMBER);
            invalidSession.setDoNotCallFurther(true);
            invalidSession.setCompletedAt(now);
            invalidSession.setAiSummary("Automated call skipped: customer phone number failed E.164 / Indian mobile validation.");
            invalidSession.setCustomerIntent("Unreachable (Invalid Number)");

            RtoRiskAssessmentDto updatedRisk = rtoRiskScoringService.assessOrder(order, customer, invalidSession);
            invalidSession.setUpdatedRtoRiskScore(updatedRisk.totalRiskScore());
            invalidSession.setUpdatedRtoRiskBand(updatedRisk.riskBand());
            invalidSession.setRecommendedAction(updatedRisk.recommendedAction());

            CallSession saved = sessionRepository.save(invalidSession);
            recordEvent(saved, null, null, "INVALID_NUMBER_DETECTED", "SYSTEM",
                    "Phone number failed carrier validation prior to dialing", now);
            postCallIntelligence.synchronize(saved, null, "SYSTEM", null, true);
            return Optional.of(sessionRepository.save(saved));
        }

        OffsetDateTime scheduledTime = CallingDndPolicy.adjustForDnd(
                now,
                CallingDndPolicy.resolveZoneOrDefault(cfg.getMerchantTimezone()),
                cfg.getDndStartHourIst(),
                cfg.getDndEndHourIst(),
                cfg.getDndResumeMinuteIst());

        CallSession queued = new CallSession(
                UUID.randomUUID(),
                merchantId,
                order,
                customer,
                idempotencyKey,
                phone,
                resolvedLang,
                CallSessionStatus.QUEUED,
                cfg.getMaxAttempts(),
                initialRisk.totalRiskScore(),
                initialRisk.riskBand(),
                scheduledTime);
        queued.setRecommendedAction(initialRisk.recommendedAction());

        CallSession saved = sessionRepository.save(queued);
        boolean deferredForDnd = scheduledTime.isAfter(now);
        log.info("calling session={} state=QUEUED deferred={}", saved.getId(), deferredForDnd);
        recordEvent(
                saved,
                null,
                null,
                "COD_CALL_QUEUED",
                "SYSTEM",
                "Enrolled COD order " + order.getOrderNumber()
                        + " (initial RTO risk: " + initialRisk.totalRiskScore() + "/" + initialRisk.riskBand()
                        + " — risk never suppresses COD verification)"
                        + (deferredForDnd ? "; deferred to " + scheduledTime + " per merchant quiet-hours window" : ""),
                now);

        if (autoDispatchIfPermittedWindow && !deferredForDnd) {
            dispatchSessionInternal(saved, cfg, "AUTO_SCHEDULER");
        }

        return Optional.of(saved);
    }

    @Transactional
    public SyncEligibleOrdersResponse syncEligibleCodOrdersForActiveMerchant(boolean dispatchImmediate) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        UUID merchantId = ctx.merchantId();
        List<Order> orders = orderRepository.findAllByMerchantIdWithCustomerOrderByCreatedAtDesc(merchantId);

        int newlyEnrolled = 0;
        int alreadyEnrolled = 0;
        int dispatched = 0;

        for (Order order : orders) {
            if (!CallingEnrollmentService.isEligibleForInitialVerification(order)) {
                continue;
            }
            if (sessionRepository.findByMerchantIdAndOrder_Id(merchantId, order.getId()).isPresent()) {
                alreadyEnrolled++;
                continue;
            }
            Optional<CallSession> created = enrollLockedCanonicalOrder(merchantId, order.getId(), dispatchImmediate);
            if (created.isPresent()) {
                if (created.get().getStatus() != CallSessionStatus.STOPPED) {
                    newlyEnrolled++;
                }
                if (created.get().getAttemptCount() > 0) {
                    dispatched++;
                }
            }
        }
        return new SyncEligibleOrdersResponse(newlyEnrolled, alreadyEnrolled, dispatched);
    }

    void revokePendingVerificationForOrder(UUID merchantId, UUID orderId, String actor, String reason) {
        Optional<CallSession> existing = sessionRepository.findByMerchantIdAndOrder_Id(merchantId, orderId);
        if (existing.isEmpty()) {
            return;
        }
        CallSession session = sessionRepository.lockById(existing.get().getId())
                .filter(s -> merchantId.equals(s.getMerchantId()))
                .orElse(null);
        if (session == null) {
            return;
        }
        OffsetDateTime now = OffsetDateTime.now(clock);
        outbox.cancelReadyForSession(session.getId(), now, "ORDER_INELIGIBLE");
        String detail = (reason != null && !reason.isBlank()) ? reason.trim() : "Order no longer eligible for COD verification";
        businessActionService.cancelOpenActionsForOrder(merchantId, orderId, "ORDER_LIFECYCLE_REVOKED", detail, now);
        if (!session.getStatus().isTerminal()) {
            session.setDoNotCallFurther(true);
            session.setNextAttemptAt(null);
            session.setStatus(CallSessionStatus.STOPPED);
            session.setCompletedAt(now);
            session.setRecommendedAction("Automated calling stopped (" + detail + ").");
            sessionRepository.save(session);
            recordEvent(session, null, null, "CALLS_STOPPED_ORDER_LIFECYCLE",
                    (actor != null && !actor.isBlank()) ? actor : "SYSTEM", detail, now);
        }
    }

    void revokeAndDetachBeforeOrderDelete(UUID merchantId, UUID orderId, String actor) {
        revokePendingVerificationForOrder(merchantId, orderId, actor, "Order deleted before COD verification");
        entityManager.flush();
        sessionRepository.findByMerchantIdAndOrder_Id(merchantId, orderId)
                .ifPresent(entityManager::detach);
    }

    /**
     * Admits one eligible session. Only the worker may contact the provider.
     */
    @Transactional
    public CallSessionDetailDto manualRetryOrDispatch(
            UUID sessionId,
            ManualCallActionRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        CallSession session = sessionRepository.lockById(sessionId).filter(s -> s.getMerchantId().equals(ctx.merchantId()))
                .orElseThrow(() -> new ResourceNotFoundException("Call session not found in active merchant workspace"));

        if (session.isDoNotCallFurther()) {
            throw new OrdexaException(
                    "Further calls stopped or under review",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }

        if (businessActionService.isVoiceCallingSuppressed(ctx.merchantId(), session.getCustomer().getId())) {
            throw new OrdexaException(
                    "Cannot dial customer: customer has an active or provisional voice opt-out",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }

        if (session.getFinalOutcome() == CallOutcome.CONFIRMED) {
            throw new OrdexaException(
                    "Order has already been confirmed by the customer",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }

        if (session.getStatus() == CallSessionStatus.IN_PROGRESS
                || session.getStatus() == CallSessionStatus.DISPATCHING) {
            throw new OrdexaException(
                    "A call attempt is already active for this order; reconcile or wait before retrying",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.CONFLICT);
        }

        if (request != null && request.preferredLanguage() != null && !request.preferredLanguage().isBlank()) {
            session.setLanguage(request.preferredLanguage().trim());
        }

        CallingConfiguration cfg = getOrCreateConfigEntity(ctx.merchantId());
        if (session.getStatus().isTerminal() || !cfg.isEnabled()
                || !CallingEnrollmentService.isEligibleForInitialVerification(session.getOrder())
                || session.getAttemptCount() >= Math.min(session.getMaxAttempts(), cfg.getMaxAttempts())
                || (session.getNextAttemptAt() != null && session.getNextAttemptAt().isAfter(OffsetDateTime.now(clock)))) {
            throw new OrdexaException("Session not eligible for dispatch", ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }
        dispatchSessionInternal(session, cfg, "OPERATOR");

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "CALL_MANUAL_RETRY",
                "CALL_SESSION",
                session.getId().toString(),
                "Manual call dispatch/retry triggered for order " + session.getOrder().getOrderNumber(),
                clientIp));

        return getSessionDetail(session.getId());
    }

    @Transactional
    public CallSessionDetailDto stopFurtherCalls(
            UUID sessionId,
            ManualCallActionRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        CallSession session = sessionRepository.lockById(sessionId).filter(s -> s.getMerchantId().equals(ctx.merchantId()))
                .orElseThrow(() -> new ResourceNotFoundException("Call session not found in active merchant workspace"));

        OffsetDateTime now = OffsetDateTime.now(clock);
        String reason = (request != null && request.reason() != null && !request.reason().isBlank())
                ? request.reason().trim()
                : "Stopped manually by merchant operator";

        session.setDoNotCallFurther(true);
        session.setNextAttemptAt(null);
        if (!session.getStatus().isTerminal()) {
            session.setStatus(CallSessionStatus.STOPPED);
            session.setCompletedAt(now);
        }
        session.setRecommendedAction("Automated calling stopped (" + reason + "). Review manually before dispatch.");
        sessionRepository.save(session);
        outbox.cancelReadyForSession(session.getId(), now, "OPERATOR_STOPPED");
        businessActionService.cancelOpenActionsForOrder(
                ctx.merchantId(), session.getOrder().getId(), "OPERATOR_STOPPED", reason, now);

        if (request != null && Boolean.TRUE.equals(request.optOutCustomer())) {
            businessActionService.enforceWorkspaceCustomerOptOut(
                    ctx.merchantId(), session.getCustomer().getId(), ctx.userId(), reason, now);
        }
        postCallIntelligence.synchronize(session, ctx.userId(), ctx.fullName(), clientIp, false);
        sessionRepository.save(session);

        recordEvent(session, null, null, "CALLS_STOPPED", ctx.fullName(), reason, now);
        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "CALL_STOPPED",
                "CALL_SESSION",
                session.getId().toString(),
                "Stopped future calls for order " + session.getOrder().getOrderNumber() + ": " + reason,
                clientIp));

        return getSessionDetail(session.getId());
    }

    @Transactional
    public CallSessionDetailDto escalateToHuman(
            UUID sessionId,
            ManualCallActionRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        CallSession session = sessionRepository.lockById(sessionId).filter(s -> s.getMerchantId().equals(ctx.merchantId()))
                .orElseThrow(() -> new ResourceNotFoundException("Call session not found in active merchant workspace"));
        if (session.getStatus().isTerminal()) {
            throw new OrdexaException("Session already closed", ErrorCode.CALL_ACTION_NOT_ALLOWED, HttpStatus.CONFLICT);
        }

        OffsetDateTime now = OffsetDateTime.now(clock);
        String reason = (request != null && request.reason() != null && !request.reason().isBlank())
                ? request.reason().trim()
                : "Escalated to human operations specialist";

        session.setStatus(CallSessionStatus.ESCALATED);
        session.setFinalOutcome(CallOutcome.HUMAN_ESCALATION);
        session.setDoNotCallFurther(true);
        session.setNextAttemptAt(null);
        session.setCompletedAt(now);
        outbox.cancelReadyForSession(session.getId(), now, "OPERATOR_ESCALATED");

        RtoRiskAssessmentDto updatedRisk = rtoRiskScoringService.assessOrder(
                session.getOrder(), session.getCustomer(), session);
        session.setUpdatedRtoRiskScore(updatedRisk.totalRiskScore());
        session.setUpdatedRtoRiskBand(updatedRisk.riskBand());
        session.setRecommendedAction(updatedRisk.recommendedAction());
        sessionRepository.save(session);
        var intel = postCallIntelligence.synchronize(session, ctx.userId(), ctx.fullName(), clientIp, true);
        sessionRepository.save(session);
        businessActionService.captureManualEscalation(session, ctx.userId(), ctx.fullName(), reason, intel, now);

        behaviouralEventRepository.save(new CustomerBehaviouralEvent(
                UUID.randomUUID(),
                ctx.merchantId(),
                session.getCustomer().getId(),
                session.getOrder().getId(),
                CustomerBehaviouralEventType.CALL_HUMAN_ESCALATION,
                "COD call escalated to human agent (" + session.getOrder().getOrderNumber() + ")",
                reason,
                now));

        recordEvent(session, null, null, "ESCALATED_TO_HUMAN", ctx.fullName(), reason, now);
        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "CALL_ESCALATED",
                "CALL_SESSION",
                session.getId().toString(),
                "Escalated COD verification to human agent for order " + session.getOrder().getOrderNumber(),
                clientIp));

        return getSessionDetail(session.getId());
    }

    /**
     * Processes authenticated webhooks from the Voice Service / telephony provider.
     * Enforces strict webhook_event_id deduplication and merchant/session validation.
     */
    @Transactional
    public OutcomeDecision processProviderWebhook(OutcomeProposal p, boolean attested, String fingerprint) {
        if (p.callSessionId() == null || p.callAttemptId() == null) return unbound(p);
        CallSession session = sessionRepository.lockById(p.callSessionId()).orElse(null);
        if (session == null) return unbound(p);
        CallAttempt attempt = attemptRepository.findById(p.callAttemptId()).orElse(null);
        // The session lock serializes terminal decisions. Lock current business state before reading it.
        entityManager.find(Order.class, session.getOrder().getId(), LockModeType.PESSIMISTIC_WRITE);
        entityManager.find(Customer.class, session.getCustomer().getId(), LockModeType.PESSIMISTIC_READ);
        boolean bound = authorization.matches(p, session, attempt) && outbox.accountMatches(attempt.getId());
        if (!bound && !early(p, attested, session, attempt)) return unbound(p);
        boolean unattestedV2 = p.schemaVersion() != null && p.schemaVersion() != 1 && !attested;
        Optional<CallEvent> prior = unattestedV2 ? Optional.empty() : eventRepository.findByWebhookEventId(p.eventId());
        if (prior.isPresent()) {
            CallEvent event = prior.get();
            boolean same = attempt.getId().equals(event.getCallAttemptId())
                    && event.getDetails() != null && event.getDetails().endsWith(" digest=" + fingerprint);
            log.info("calling attempt={} duplicate=true match={}", attempt.getId(), same);
            if (!same) return OutcomeDecision.of(p, STALE_OR_CONFLICTING, EVENT_CONFLICT);
            if (!"PENDING_DISPATCH".equals(event.getEventType())) return OutcomeDecision.of(p, DUPLICATE, EVENT_REPLAY);
        }
        if (!bound) {
            if (prior.isEmpty()) {
                recordEvent(session, attempt.getId(), p.eventId(), "PENDING_DISPATCH", "VOICE_WEBHOOK",
                        "Early receipt digest=" + fingerprint, OffsetDateTime.now(clock));
                log.info("calling attempt={} reason=EARLY_RECEIPT", attempt.getId());
            }
            return OutcomeDecision.of(p, OutcomeDecision.Category.PENDING_DISPATCH, OutcomeDecision.Reason.AWAITING_IDENTITY);
        }
        var cfg = configRepository.lockForOutcome(session.getMerchantId()).orElse(null);
        boolean optedOut = businessActionService.isVoiceCallingSuppressed(
                session.getMerchantId(), session.getCustomer().getId());
        OffsetDateTime now = OffsetDateTime.now(clock);
        OutcomeDecision decision = authorization.decide(p, session, attempt, cfg, attested, optedOut, now);
        if (decision.reviewRequired()) {
            attempt.setStatus(CallAttemptStatus.COMPLETED);
            attempt.setEndedAt(now);
            attempt.setDurationSeconds(p.durationSeconds());
            session.setStatus(CallSessionStatus.ESCALATED);
            session.setDoNotCallFurther(true);
            session.setCompletedAt(now);
            session.setNextAttemptAt(null);
            session.setFinalOutcome(null);
            session.setRecommendedAction("Manual review: " + p.outcome() + " / " + decision.reason());
            var captured = businessActionService.captureWebhookOutcomeAction(session, attempt, p, decision, null, now);
            var intel = postCallIntelligence.synchronize(session, null, "VOICE_WEBHOOK", null, false);
            businessActionService.linkActionIntelligence(captured, intel, now);
        } else if (decision.applied()) {
            attempt.setDurationSeconds(p.durationSeconds());
            confirm(session, attempt, now);
            var captured = businessActionService.captureWebhookOutcomeAction(session, attempt, p, decision, null, now);
            var intel = postCallIntelligence.synchronize(session, null, "VOICE_WEBHOOK", null, true);
            businessActionService.linkActionIntelligence(captured, intel, now);
        } else if (decision.reason() == TELEPHONY_RESULT) {
            attempt.setDurationSeconds(p.durationSeconds());
            finishTelephony(session, attempt, cfg, CallOutcome.valueOf(p.outcome().name()), now);
            postCallIntelligence.synchronize(session, null, "VOICE_WEBHOOK", null, true);
        }
        String actionMeta = p.actionProposal() != null
                ? " action=" + p.actionProposal().actionType() + " source=" + p.actionProposal().recognitionSource()
                : "";
        String type = "DECISION_" + decision.decision();
        String details = "policy=COD_V2 proposal=" + p.outcome() + " reason=" + decision.reason()
                + " applied=" + decision.applied() + " review=" + decision.reviewRequired()
                + " callback=" + p.callbackPreference() + actionMeta + " digest=" + fingerprint;
        if (prior.isPresent()) prior.get().resolvePending(type, details);
        else recordEvent(session, attempt.getId(), unattestedV2 ? null : p.eventId(), type, "VOICE_WEBHOOK", details, now);
        return decision;
    }

    /**
     * Verifies spoken recipient evidence against the locked canonical order & buyer and returns
     * sanitized order context (merchant, item summary, COD total) ONLY when verification succeeds.
     */
    @Transactional
    public RecipientContextResponse verifyRecipientAndLoadOrderContext(RecipientContextRequest req, boolean attested) {
        if (req == null || req.callSessionId() == null || req.callAttemptId() == null) {
            return RecipientContextResponse.denied(req != null ? req.requestId() : null, BINDING_MISMATCH);
        }
        CallSession session = sessionRepository.lockById(req.callSessionId()).orElse(null);
        if (session == null) {
            return RecipientContextResponse.denied(req.requestId(), BINDING_MISMATCH);
        }
        CallAttempt attempt = attemptRepository.findById(req.callAttemptId()).orElse(null);
        Order order = entityManager.find(Order.class, session.getOrder().getId(), LockModeType.PESSIMISTIC_READ);
        entityManager.find(Customer.class, session.getCustomer().getId(), LockModeType.PESSIMISTIC_READ);
        if (attempt == null || !authorization.matchesContextRequest(req, session, attempt)
                || !outbox.accountMatches(attempt.getId())) {
            return RecipientContextResponse.denied(req.requestId(), BINDING_MISMATCH);
        }
        var cfg = configRepository.lockForOutcome(session.getMerchantId()).orElse(null);
        boolean optedOut = businessActionService.isVoiceCallingSuppressed(
                session.getMerchantId(), session.getCustomer().getId());
        OffsetDateTime now = OffsetDateTime.now(clock);
        OutcomeDecision.Reason reason = authorization.authorizeRecipientContext(
                req, session, attempt, cfg, attested, optedOut, now);
        if (reason != OutcomeDecision.Reason.EXPLICIT_CONFIRMATION) {
            recordEvent(session, attempt.getId(), null, "RECIPIENT_CONTEXT_DENIED", "VOICE_WEBHOOK",
                    "requestId=" + req.requestId() + " reason=" + reason, now);
            return RecipientContextResponse.denied(req.requestId(), reason);
        }
        Merchant merchant = entityManager.find(Merchant.class, session.getMerchantId());
        String merchantName = (merchant != null && merchant.getBusinessName() != null && !merchant.getBusinessName().isBlank())
                ? sanitizeForSpeech(merchant.getBusinessName(), 80)
                : "Northstar Merchant";
        List<OrderItem> items = orderItemRepository.findByOrderIdAndMerchantId(order.getId(), session.getMerchantId());
        String itemSummary = items.isEmpty()
                ? "COD Order"
                : sanitizeForSpeech(items.get(0).getProductName(), 90)
                        + (items.size() > 1 ? " (+" + (items.size() - 1) + " more)" : "");
        int totalUnits = items.isEmpty() ? 1 : items.stream().mapToInt(OrderItem::getQuantity).sum();
        AuthorizedOrderContext ctx = new AuthorizedOrderContext(
                merchantName,
                itemSummary,
                totalUnits,
                order.getTotalAmount().toPlainString(),
                order.getCurrency(),
                order.getPaymentMethod().name());
        recordEvent(session, attempt.getId(), null, "RECIPIENT_CONTEXT_GRANTED", "VOICE_WEBHOOK",
                "requestId=" + req.requestId() + " units=" + totalUnits, now);
        return RecipientContextResponse.granted(req.requestId(), ctx);
    }

    private static String sanitizeForSpeech(String raw, int maxLen) {
        if (raw == null) return "Item";
        String cleaned = raw.replaceAll("[\\r\\n\\t]+", " ").replaceAll("\\s+", " ").trim();
        if (cleaned.isEmpty()) return "Item";
        return cleaned.length() <= maxLen ? cleaned : cleaned.substring(0, maxLen).trim();
    }

    private boolean early(OutcomeProposal p, boolean attested, CallSession s, CallAttempt a) {
        if (!attested || a == null || !Integer.valueOf(2).equals(p.schemaVersion())
                || !"LIVE".equals(p.executionMode()) || !"VOICE_SERVICE".equals(p.provider())
                || !p.provider().equals(a.getProvider()) || s.getStatus() != CallSessionStatus.DISPATCHING
                || s.getOrder() == null || s.getCustomer() == null
                || !s.getMerchantId().equals(s.getOrder().getMerchantId())
                || !s.getMerchantId().equals(s.getCustomer().getMerchantId())
                || !s.getMerchantId().equals(p.merchantId()) || !s.getOrder().getId().equals(p.orderId())
                || !s.getId().equals(a.getCallSession().getId()) || a.getAttemptNumber() != s.getAttemptCount()) {
            return false;
        }
        var cmd = outbox.command(s, a);
        return cmd.providerAccount().equals(p.providerAccount())
                && cmd.liveIdentity().equals(p.providerCallId())
                && cmd.room().equals(p.roomName())
                && outbox.pending(cmd);
    }

    private OutcomeDecision unbound(OutcomeProposal p) {
        log.warn("[calling-webhook] decision=REJECTED reason=BINDING_MISMATCH session={} attempt={} proposal={}",
                p.callSessionId(), p.callAttemptId(), p.outcome());
        return OutcomeDecision.of(p, REJECTED, BINDING_MISMATCH);
    }

    private void confirm(CallSession session, CallAttempt attempt, OffsetDateTime now) {
        Order order = session.getOrder();
        order.setOrderStatus(OrderStatus.CONFIRMED);
        statusHistoryRepository.save(new OrderStatusHistory(UUID.randomUUID(), session.getMerchantId(), order,
                OrderStatus.CREATED, OrderStatus.CONFIRMED, "NORTHSTAR AI Calling Agent",
                "Explicit COD confirmation under COD_V2, attempt " + attempt.getId()));
        behaviouralEventRepository.save(new CustomerBehaviouralEvent(UUID.randomUUID(), session.getMerchantId(),
                session.getCustomer().getId(), order.getId(), CustomerBehaviouralEventType.CALL_VERIFICATION_CONFIRMED,
                "COD order confirmed", "Recipient explicitly accepted COD delivery.", now));
        session.setStatus(CallSessionStatus.COMPLETED);
        session.setFinalOutcome(CallOutcome.CONFIRMED);
        session.setCompletedAt(now);
        session.setNextAttemptAt(null);
        session.setLastError(null);
        attempt.setStatus(CallAttemptStatus.COMPLETED);
        attempt.setOutcome(CallOutcome.CONFIRMED);
        attempt.setEndedAt(now);
        updateRisk(session);
    }

    private void finishTelephony(CallSession session, CallAttempt attempt, CallingConfiguration cfg,
                                 CallOutcome outcome, OffsetDateTime now) {
        attempt.setOutcome(outcome);
        attempt.setStatus(mapAttemptStatus(outcome));
        attempt.setEndedAt(now);
        if (outcome == CallOutcome.INVALID_NUMBER) {
            session.setStatus(CallSessionStatus.COMPLETED);
            session.setFinalOutcome(outcome);
            session.setDoNotCallFurther(true);
            session.setCompletedAt(now);
            session.setNextAttemptAt(null);
        } else {
            scheduleRetryOrFinalize(session, cfg, outcome, null, now);
        }
        updateRisk(session);
    }

    private void updateRisk(CallSession session) {
        var risk = rtoRiskScoringService.assessOrder(session.getOrder(), session.getCustomer(), session);
        session.setUpdatedRtoRiskScore(risk.totalRiskScore());
        session.setUpdatedRtoRiskBand(risk.riskBand());
        session.setRecommendedAction(risk.recommendedAction());
    }

    @Transactional
    public int dispatchDueQueuedSessions(int limit) {
        OffsetDateTime now = OffsetDateTime.now(clock);
        List<CallSession> due = sessionRepository.findDueSessions(
                List.of(CallSessionStatus.QUEUED, CallSessionStatus.RETRY_SCHEDULED),
                now,
                PageRequest.of(0, limit));

        int count = 0;
        OffsetDateTime callbackExpiryCutoff = now.minusHours(12);
        for (CallSession session : due) {
            if (session.isDoNotCallFurther()) {
                session.setNextAttemptAt(null);
                if (!session.getStatus().isTerminal()) {
                    session.setStatus(CallSessionStatus.STOPPED);
                    session.setCompletedAt(now);
                }
                sessionRepository.save(session);
                continue;
            }
            if (!CallingEnrollmentService.isEligibleForInitialVerification(session.getOrder())) {
                revokePendingVerificationForOrder(
                        session.getMerchantId(),
                        session.getOrder().getId(),
                        "QUEUE_SCHEDULER",
                        "Order no longer eligible before scheduled dispatch");
                continue;
            }
            if (businessActionService.expireOverdueScheduledCallbacks(session, callbackExpiryCutoff, now)) {
                continue;
            }
            CallingConfiguration cfg = getOrCreateConfigEntity(session.getMerchantId());
            if (!cfg.isEnabled() || session.getAttemptCount() >= Math.min(session.getMaxAttempts(), cfg.getMaxAttempts())) {
                session.setNextAttemptAt(now.plusHours(1));
                sessionRepository.save(session);
                continue;
            }
            var zone = CallingDndPolicy.resolveZoneOrDefault(cfg.getMerchantTimezone());
            if (CallingDndPolicy.isInDndWindow(
                    now, zone, cfg.getDndStartHourIst(), cfg.getDndEndHourIst(), cfg.getDndResumeMinuteIst())) {
                session.setNextAttemptAt(CallingDndPolicy.adjustForDnd(
                        now, zone, cfg.getDndStartHourIst(), cfg.getDndEndHourIst(), cfg.getDndResumeMinuteIst()));
                sessionRepository.save(session);
                continue;
            }
            if (dispatchSessionInternal(session, cfg, "QUEUE_SCHEDULER")) {
                count++;
            }
        }
        return count;
    }

    @Transactional
    public int sweepTimedOutActiveSessions(int limit) {
        OffsetDateTime now = OffsetDateTime.now(clock);
        // Sweep sessions stuck in DISPATCHING/IN_PROGRESS for > 5 minutes without webhook resolution
        OffsetDateTime cutoff = now.minusMinutes(5);
        List<CallSession> stuck = sessionRepository.findTimedOutActiveSessions(
                List.of(CallSessionStatus.DISPATCHING, CallSessionStatus.IN_PROGRESS),
                cutoff,
                PageRequest.of(0, limit));

        int swept = 0;
        for (CallSession session : stuck) {
            CallAttempt latestAttempt = attemptRepository
                    .findFirstByCallSession_IdOrderByAttemptNumberDesc(session.getId())
                    .orElse(null);
            if (latestAttempt == null || latestAttempt.getEndedAt() != null
                    || latestAttempt.getAttemptNumber() != session.getAttemptCount()) continue;
            if (session.getStatus() == CallSessionStatus.DISPATCHING && outbox.exists(latestAttempt.getId())) continue;
            DispatchCoordinator.hold(session, latestAttempt, "MISSING_CALLBACK", now);
            recordEvent(session, latestAttempt.getId(), null, "CALL_TIMEOUT_SWEEP", "TIMEOUT_SWEEPER",
                    "No outcome received before timeout", now);
            swept++;
        }
        return swept;
    }

    @Transactional(readOnly = true)
    public CallingOverviewDto getOverview() {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        UUID merchantId = ctx.merchantId();
        CallingConfiguration cfg = configRepository.findByMerchantId(merchantId)
                .orElseGet(() -> new CallingConfiguration(merchantId, callingProperties.provider()));

        List<CallSession> sessions = sessionRepository.findByMerchantIdOrderByCreatedAtDesc(merchantId);
        long totalCodOrders = orderRepository.findAllByMerchantIdWithCustomerOrderByCreatedAtDesc(merchantId).stream()
                .filter(o -> o.getPaymentMethod() == PaymentMethod.COD)
                .count();

        long queuedOrScheduled = sessions.stream()
                .filter(s -> s.getStatus() == CallSessionStatus.QUEUED
                        || s.getStatus() == CallSessionStatus.RETRY_SCHEDULED)
                .count();
        long callsInitiated = attemptRepository.countByMerchantId(merchantId);
        long callsCompleted = sessions.stream()
                .filter(s -> s.getStatus() == CallSessionStatus.COMPLETED
                        || s.getStatus() == CallSessionStatus.ESCALATED)
                .count();
        long confirmed = sessions.stream().filter(s -> s.getFinalOutcome() == CallOutcome.CONFIRMED).count();
        long rejected = sessions.stream().filter(s -> s.getFinalOutcome() == CallOutcome.REJECTED).count();
        long unanswered = sessions.stream()
                .filter(s -> s.getFinalOutcome() == CallOutcome.NO_ANSWER
                        || s.getFinalOutcome() == CallOutcome.BUSY)
                .count();
        long cancellationReqs = sessions.stream()
                .filter(s -> s.getFinalOutcome() == CallOutcome.CANCELLATION_REQUESTED)
                .count();
        long escalated = sessions.stream()
                .filter(s -> s.getStatus() == CallSessionStatus.ESCALATED
                        || s.getFinalOutcome() == CallOutcome.HUMAN_ESCALATION)
                .count();
        long failed = sessions.stream()
                .filter(s -> s.getStatus() == CallSessionStatus.FAILED
                        || s.getFinalOutcome() == CallOutcome.CALL_FAILED
                        || s.getFinalOutcome() == CallOutcome.INVALID_NUMBER)
                .count();

        boolean inDnd = CallingDndPolicy.isInDndWindow(
                OffsetDateTime.now(clock),
                CallingDndPolicy.resolveZoneOrDefault(cfg.getMerchantTimezone()),
                cfg.getDndStartHourIst(),
                cfg.getDndEndHourIst(),
                cfg.getDndResumeMinuteIst());

        return new CallingOverviewDto(
                Math.max(totalCodOrders, sessions.size()),
                queuedOrScheduled,
                callsInitiated,
                callsCompleted,
                confirmed,
                rejected,
                unanswered,
                cancellationReqs,
                escalated,
                failed,
                inDnd,
                resolveProviderCode(cfg));
    }

    @Transactional(readOnly = true)
    public PagedResponse<CallQueueItemDto> listQueue(
            String search,
            CallSessionStatus status,
            CallOutcome outcome,
            String riskBand,
            OffsetDateTime fromDate,
            OffsetDateTime toDate,
            int page,
            int size,
            String sortBy,
            String sortDir) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        PaginationValidator.validate(page, size);

        String resolvedSort = (sortBy != null && ALLOWED_SORT_FIELDS.contains(sortBy))
                ? sortBy
                : "createdAt";
        Sort.Direction direction = "asc".equalsIgnoreCase(sortDir) ? Sort.Direction.ASC : Sort.Direction.DESC;

        Specification<CallSession> spec = (root, query, cb) -> {
            if (query != null && query.getResultType() != Long.class && query.getResultType() != long.class) {
                root.fetch("order");
                root.fetch("customer");
            }
            List<Predicate> predicates = new ArrayList<>();
            predicates.add(cb.equal(root.get("merchantId"), ctx.merchantId()));

            if (status != null) {
                predicates.add(cb.equal(root.get("status"), status));
            }
            if (outcome != null) {
                predicates.add(cb.equal(root.get("finalOutcome"), outcome));
            }
            if (riskBand != null && !riskBand.isBlank()) {
                String upperBand = riskBand.trim().toUpperCase(Locale.ROOT);
                Predicate byUpdated = cb.equal(root.get("updatedRtoRiskBand"), upperBand);
                Predicate byInitialWhenNull = cb.and(
                        cb.isNull(root.get("updatedRtoRiskBand")),
                        cb.equal(root.get("rtoRiskBandSnapshot"), upperBand));
                predicates.add(cb.or(byUpdated, byInitialWhenNull));
            }
            if (fromDate != null) {
                predicates.add(cb.greaterThanOrEqualTo(root.get("createdAt"), fromDate));
            }
            if (toDate != null) {
                predicates.add(cb.lessThanOrEqualTo(root.get("createdAt"), toDate));
            }
            if (search != null && !search.isBlank()) {
                String pattern = "%" + search.trim().toLowerCase(Locale.ROOT) + "%";
                Join<CallSession, Order> orderJoin = root.join("order");
                Join<CallSession, Customer> customerJoin = root.join("customer");
                predicates.add(cb.or(
                        cb.like(cb.lower(orderJoin.get("orderNumber")), pattern),
                        cb.like(cb.lower(customerJoin.get("fullName")), pattern),
                        cb.like(cb.lower(root.get("phoneNumber")), pattern)));
            }
            return cb.and(predicates.toArray(new Predicate[0]));
        };

        Page<CallSession> sessionPage = sessionRepository.findAll(
                spec, PageRequest.of(page, size, Sort.by(direction, resolvedSort)));

        List<CallSession> content = sessionPage.getContent();
        List<UUID> orderIds = content.stream().map(s -> s.getOrder().getId()).toList();
        Map<UUID, List<OrderItem>> itemsByOrder = orderIds.isEmpty()
                ? Collections.emptyMap()
                : orderItemRepository.findByOrderIdInAndMerchantId(orderIds, ctx.merchantId())
                        .stream()
                        .collect(Collectors.groupingBy(i -> i.getOrder().getId()));

        List<CallQueueItemDto> dtos = content.stream()
                .map(s -> toQueueItemDto(s, itemsByOrder.getOrDefault(s.getOrder().getId(), Collections.emptyList())))
                .toList();

        return new PagedResponse<>(
                dtos,
                sessionPage.getNumber(),
                sessionPage.getSize(),
                sessionPage.getTotalElements(),
                sessionPage.getTotalPages(),
                sessionPage.hasNext());
    }

    @Transactional(readOnly = true)
    public CallSessionDetailDto getSessionDetail(UUID sessionId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        CallSession session = sessionRepository.findByIdAndMerchantIdWithDetails(sessionId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Call session not found in active merchant workspace"));

        Order order = session.getOrder();
        Customer customer = session.getCustomer();
        List<OrderItem> items = orderItemRepository.findByOrderIdAndMerchantId(order.getId(), ctx.merchantId());
        List<CallAttempt> attempts = attemptRepository
                .findByCallSession_IdAndMerchantIdOrderByAttemptNumberAsc(session.getId(), ctx.merchantId());
        List<CallTranscript> transcripts = transcriptRepository
                .findByCallSessionIdAndMerchantIdOrderByOccurredAtAscTurnIndexAsc(session.getId(), ctx.merchantId());
        List<CallEvent> events = eventRepository
                .findByCallSessionIdAndMerchantIdOrderByCreatedAtAsc(session.getId(), ctx.merchantId());

        boolean customerOptedOut = businessActionService.isVoiceCallingSuppressed(
                ctx.merchantId(), customer.getId());

        RtoRiskAssessmentDto rtoAssessment = rtoRiskScoringService.assessOrder(order, customer, session);

        return new CallSessionDetailDto(
                toQueueItemDto(session, items),
                order.getVersion(),
                order.getShippingAddress(),
                items.stream()
                        .map(i -> new OrderLineBriefDto(
                                i.getProductName(),
                                i.getSku(),
                                i.getQuantity(),
                                i.getUnitPrice(),
                                i.getTotalPrice()))
                        .toList(),
                session.getAiSummary(),
                session.getCustomerIntent(),
                session.getLastError(),
                customerOptedOut,
                rtoAssessment,
                attempts.stream().map(this::toAttemptDto).toList(),
                transcripts.stream().map(this::toTranscriptDto).toList(),
                events.stream().map(this::toEventDto).toList(),
                businessActionService.listSessionActions(ctx.merchantId(), session.getId()));
    }

    @Transactional(readOnly = true)
    public RtoRiskAssessmentDto getOrderRtoAssessment(UUID orderId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        Order order = orderRepository.findByIdAndMerchantIdWithCustomer(orderId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Order not found in active merchant workspace"));
        CallSession session = sessionRepository
                .findByMerchantIdAndOrder_Id(ctx.merchantId(), orderId)
                .orElse(null);
        return rtoRiskScoringService.assessOrder(order, order.getCustomer(), session);
    }

    @Transactional
    public CallingConfigurationDto getConfiguration() {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return toConfigDto(getOrCreateConfigEntity(ctx.merchantId()));
    }

    @Transactional
    public CallingConfigurationDto updateConfiguration(
            UpdateCallingConfigurationRequest req,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        CallingConfiguration cfg = getOrCreateConfigEntity(ctx.merchantId());

        String normalizedProvider = req.provider().trim().toUpperCase(Locale.ROOT);
        if (!providersByCode.containsKey(normalizedProvider)) {
            throw new OrdexaException(
                    "Unsupported calling provider '" + normalizedProvider
                            + "'. Available: " + providersByCode.keySet(),
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.BAD_REQUEST);
        }

        if (req.merchantTimezone() != null && !req.merchantTimezone().isBlank()) {
            try {
                CallingDndPolicy.validateZoneId(req.merchantTimezone());
            } catch (IllegalArgumentException ex) {
                throw new OrdexaException(ex.getMessage(), ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
            }
            cfg.setMerchantTimezone(req.merchantTimezone().trim());
        }

        cfg.setEnabled(req.enabled());
        cfg.setProvider(normalizedProvider);
        cfg.setDefaultLanguage(req.defaultLanguage().trim());
        cfg.setSupportedLanguages(req.supportedLanguages().trim());
        cfg.setMaxAttempts(req.maxAttempts());
        cfg.setRetryBackoffMinutes1(req.retryBackoffMinutes1());
        cfg.setRetryBackoffMinutes2(req.retryBackoffMinutes2());
        cfg.setCallTimeoutSeconds(req.callTimeoutSeconds());
        cfg.setDndStartHourIst(req.dndStartHourIst());
        cfg.setDndEndHourIst(req.dndEndHourIst());
        cfg.setAutoConfirmOrderOnYes(req.autoConfirmOrderOnYes());
        cfg.setAutoCancelOrderOnRequest(req.autoCancelOrderOnRequest());

        CallingConfiguration saved = configRepository.save(cfg);
        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "CALLING_CONFIG_UPDATED",
                "CALLING_CONFIG",
                saved.getId().toString(),
                "Updated AI calling configuration (provider=" + normalizedProvider + ", enabled=" + req.enabled() + ")",
                clientIp));
        return toConfigDto(saved);
    }

    // ── Internal Helpers ─────────────────────────────────────────────────────

    private boolean dispatchSessionInternal(
            CallSession session,
            CallingConfiguration cfg,
            String actor) {
        OffsetDateTime now = OffsetDateTime.now(clock);
        var zone = CallingDndPolicy.resolveZoneOrDefault(cfg.getMerchantTimezone());
        if (CallingDndPolicy.isInDndWindow(
                now, zone, cfg.getDndStartHourIst(), cfg.getDndEndHourIst(), cfg.getDndResumeMinuteIst())) {
            OffsetDateTime deferred = CallingDndPolicy.adjustForDnd(
                    now, zone, cfg.getDndStartHourIst(), cfg.getDndEndHourIst(), cfg.getDndResumeMinuteIst());
            session.setNextAttemptAt(deferred);
            sessionRepository.save(session);
            return false;
        }
        if (session.getAttemptCount() > 0 && !outbox.canRetry(session)) {
            session.setStatus(CallSessionStatus.ESCALATED);
            session.setDoNotCallFurther(true);
            session.setCompletedAt(now);
            session.setNextAttemptAt(null);
            session.setLastError("PRIOR_DISPATCH_UNVERIFIED");
            session.setFinalOutcome(null);
            recordEvent(session, null, null, "DISPATCH_REVIEW", actor, "Prior dispatch unverified", now);
            return false;
        }
        int number = session.getAttemptCount() + 1;
        UUID id = UUID.randomUUID();
        session.setStatus(CallSessionStatus.DISPATCHING);
        session.setAttemptCount(number);
        session.setLastAttemptAt(null); // The send transaction starts the callback clock.
        session.setNextAttemptAt(null);
        session.setFinalOutcome(null);
        session.setLastError(null);
        var attempt = attemptRepository.saveAndFlush(new CallAttempt(id, session.getMerchantId(), session,
                number, "dispatch:" + id, resolveProviderCode(cfg), null, null, CallAttemptStatus.INITIATED,
                session.getLanguage(), now));
        outbox.admit(session, attempt);
        recordEvent(session, id, null, "DISPATCH_READY", actor, "Admission recorded", now);
        return true;
    }

    private void scheduleRetryOrFinalize(
            CallSession session,
            CallingConfiguration cfg,
            CallOutcome outcome,
            String errorDetail,
            OffsetDateTime now) {
        session.setFinalOutcome(outcome);
        if (errorDetail != null && !errorDetail.isBlank()) {
            session.setLastError(errorDetail);
        }

        if (!session.isDoNotCallFurther() && session.getAttemptCount() < session.getMaxAttempts()) {
            int backoffMinutes = session.getAttemptCount() <= 1
                    ? cfg.getRetryBackoffMinutes1()
                    : cfg.getRetryBackoffMinutes2();
            OffsetDateTime nextTry = CallingDndPolicy.adjustForDnd(
                    now.plusMinutes(backoffMinutes),
                    CallingDndPolicy.resolveZoneOrDefault(cfg.getMerchantTimezone()),
                    cfg.getDndStartHourIst(),
                    cfg.getDndEndHourIst(),
                    cfg.getDndResumeMinuteIst());
            session.setStatus(CallSessionStatus.RETRY_SCHEDULED);
            session.setNextAttemptAt(nextTry);
            return;
        }

        session.setNextAttemptAt(null);
        session.setCompletedAt(now);
        session.setStatus(outcome == CallOutcome.CALL_FAILED ? CallSessionStatus.FAILED : CallSessionStatus.COMPLETED);

        if (outcome == CallOutcome.NO_ANSWER || outcome == CallOutcome.BUSY) {
            behaviouralEventRepository.save(new CustomerBehaviouralEvent(
                    UUID.randomUUID(),
                    session.getMerchantId(),
                    session.getCustomer().getId(),
                    session.getOrder().getId(),
                    CustomerBehaviouralEventType.CALL_NO_ANSWER,
                    "COD verification calls unanswered (" + session.getOrder().getOrderNumber() + ")",
                    "Customer did not answer across " + session.getAttemptCount() + " call attempt(s).",
                    now));
        }
    }

    private CallingConfiguration getOrCreateConfigEntity(UUID merchantId) {
        Optional<CallingConfiguration> existing = configRepository.findByMerchantId(merchantId);
        if (existing.isPresent()) {
            return existing.get();
        }
        entityManager.find(Merchant.class, merchantId, LockModeType.PESSIMISTIC_WRITE);
        return configRepository.findByMerchantId(merchantId)
                .orElseGet(() -> configRepository.saveAndFlush(
                        new CallingConfiguration(merchantId, callingProperties.provider().toUpperCase(Locale.ROOT))));
    }

    private String resolveProviderCode(CallingConfiguration cfg) {
        String code = cfg.getProvider() != null ? cfg.getProvider().toUpperCase(Locale.ROOT) : SandboxVoiceCallingProvider.CODE;
        return providersByCode.containsKey(code) ? code : SandboxVoiceCallingProvider.CODE;
    }

    private void recordEvent(
            CallSession session,
            UUID attemptId,
            String webhookEventId,
            String eventType,
            String actor,
            String details,
            OffsetDateTime createdAt) {
        eventRepository.save(new CallEvent(
                session.getMerchantId(),
                session.getId(),
                attemptId,
                webhookEventId,
                eventType,
                actor != null ? actor : "SYSTEM",
                details,
                createdAt));
    }

    private CallQueueItemDto toQueueItemDto(CallSession s, List<OrderItem> items) {
        Order o = s.getOrder();
        Customer c = s.getCustomer();
        String primaryProduct = items.isEmpty()
                ? "COD Order"
                : items.get(0).getProductName() + (items.size() > 1 ? " (+" + (items.size() - 1) + " more)" : "");
        int effectiveScore = s.getUpdatedRtoRiskScore() != null
                ? s.getUpdatedRtoRiskScore()
                : s.getRtoRiskScoreSnapshot();
        String effectiveBand = s.getUpdatedRtoRiskBand() != null
                ? s.getUpdatedRtoRiskBand()
                : s.getRtoRiskBandSnapshot();

        return new CallQueueItemDto(
                s.getId(),
                o.getId(),
                o.getOrderNumber(),
                o.getOrderStatus(),
                o.getPaymentMethod(),
                o.getTotalAmount(),
                o.getCurrency(),
                primaryProduct,
                c.getId(),
                c.getFullName(),
                CallingDndPolicy.maskPhone(s.getPhoneNumber()),
                s.getPhoneNumber(),
                s.getLanguage(),
                effectiveScore,
                effectiveBand,
                s.getStatus(),
                s.getFinalOutcome(),
                s.getAttemptCount(),
                s.getMaxAttempts(),
                s.isDoNotCallFurther(),
                s.getRecommendedAction(),
                s.getLastAttemptAt(),
                s.getNextAttemptAt(),
                s.getCreatedAt());
    }

    private CallAttemptDto toAttemptDto(CallAttempt a) {
        return new CallAttemptDto(
                a.getId(),
                a.getAttemptNumber(),
                a.getProvider(),
                a.getProviderCallId(),
                a.getRoomName(),
                a.getStatus(),
                a.getOutcome(),
                a.getLanguage(),
                a.getDurationSeconds(),
                a.getRecordingUrl(),
                a.isConsentDisclosed(),
                a.getFailureReason(),
                a.getStartedAt(),
                a.getAnsweredAt(),
                a.getEndedAt());
    }

    private CallTranscriptTurnDto toTranscriptDto(CallTranscript t) {
        return new CallTranscriptTurnDto(
                t.getId(),
                t.getCallAttemptId(),
                t.getTurnIndex(),
                t.getSpeakerRole(),
                t.getUtteranceText(),
                t.getLanguage(),
                t.getConfidence(),
                t.getOccurredAt());
    }

    private CallEventDto toEventDto(CallEvent e) {
        return new CallEventDto(
                e.getId(),
                e.getCallAttemptId(),
                e.getEventType(),
                e.getActor(),
                e.getDetails(),
                e.getCreatedAt());
    }

    private CallingConfigurationDto toConfigDto(CallingConfiguration cfg) {
        List<String> langs = Arrays.stream(cfg.getSupportedLanguages().split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toList();
        return new CallingConfigurationDto(
                cfg.getMerchantId(),
                cfg.isEnabled(),
                cfg.getProvider(),
                cfg.getDefaultLanguage(),
                langs,
                cfg.getMaxAttempts(),
                cfg.getRetryBackoffMinutes1(),
                cfg.getRetryBackoffMinutes2(),
                cfg.getCallTimeoutSeconds(),
                cfg.getDndStartHourIst(),
                cfg.getDndEndHourIst(),
                cfg.getDndResumeMinuteIst(),
                cfg.getMerchantTimezone(),
                cfg.isAutoConfirmOrderOnYes(),
                cfg.isAutoCancelOrderOnRequest());
    }

    private static CallAttemptStatus mapAttemptStatus(CallOutcome outcome) {
        return switch (outcome) {
            case NO_ANSWER -> CallAttemptStatus.NO_ANSWER;
            case BUSY -> CallAttemptStatus.BUSY;
            case CALL_FAILED, INVALID_NUMBER -> CallAttemptStatus.FAILED;
            default -> CallAttemptStatus.COMPLETED;
        };
    }
}
