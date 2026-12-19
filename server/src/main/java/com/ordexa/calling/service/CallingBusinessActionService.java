package com.ordexa.calling.service;

import com.ordexa.auth.entity.AuditLog;
import com.ordexa.auth.token.AuditLogRepository;
import com.ordexa.calling.dto.CallBusinessActionDtos.ApproveAddressChangeActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.ApproveCancellationActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.ApproveOptOutActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.AssignEscalationActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.CallBusinessActionDto;
import com.ordexa.calling.dto.CallBusinessActionDtos.CallBusinessActionSummaryDto;
import com.ordexa.calling.dto.CallBusinessActionDtos.CustomerContactEligibilityDto;
import com.ordexa.calling.dto.CallBusinessActionDtos.HumanEscalationResolutionOutcome;
import com.ordexa.calling.dto.CallBusinessActionDtos.RejectBusinessActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.ResolveEscalationActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.RestoreCustomerContactRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.ScheduleCallbackActionRequest;
import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.OutcomeProposal.ActionProposal;
import com.ordexa.calling.dto.OutcomeProposal.CallbackPreference;
import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.entity.CallBusinessAction;
import com.ordexa.calling.entity.CallBusinessActionStatus;
import com.ordexa.calling.entity.CallBusinessActionType;
import com.ordexa.calling.entity.CallEvent;
import com.ordexa.calling.entity.CallOutcome;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.entity.CallingConfiguration;
import com.ordexa.calling.entity.CustomerCallingPreference;
import com.ordexa.calling.entity.OptOutScope;
import com.ordexa.calling.repository.CallBusinessActionRepository;
import com.ordexa.calling.repository.CallEventRepository;
import com.ordexa.calling.repository.CallSessionRepository;
import com.ordexa.calling.repository.CallingConfigurationRepository;
import com.ordexa.calling.repository.CustomerCallingPreferenceRepository;
import com.ordexa.calling.service.PostCallIntelligenceService.PostCallSyncResult;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.common.response.PagedResponse;
import com.ordexa.common.validation.PaginationValidator;
import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.intelligence.entity.CustomerBehaviouralEvent;
import com.ordexa.customer.intelligence.entity.CustomerBehaviouralEventType;
import com.ordexa.customer.intelligence.repository.CustomerBehaviouralEventRepository;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.intervention.assembler.AddressSignalExtractor;
import com.ordexa.intervention.assembler.AddressSignalExtractor.AddressSignals;
import com.ordexa.intervention.entity.InterventionCustomerConsent;
import com.ordexa.intervention.entity.InterventionRecommendation;
import com.ordexa.intervention.model.InterventionEnums.ConsentStatus;
import com.ordexa.intervention.model.InterventionEnums.PinValidityState;
import com.ordexa.intervention.repository.InterventionCustomerConsentRepository;
import com.ordexa.intervention.repository.InterventionRecommendationRepository;
import com.ordexa.membership.entity.MembershipStatus;
import com.ordexa.membership.entity.MerchantMembership;
import com.ordexa.membership.repository.MerchantMembershipRepository;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.OrderStatusHistory;
import com.ordexa.order.repository.OrderRepository;
import com.ordexa.order.repository.OrderStatusHistoryRepository;
import com.ordexa.risk.entity.RtoRiskAssessmentRecord;
import com.ordexa.risk.repository.RtoRiskAssessmentRepository;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.criteria.Predicate;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Authoritative Spring Boot business-action execution service.
 *
 * Enforces:
 *   1. Durable persistence of every post-call business action proposal and auto-applied confirmation.
 *   2. Merchant quiet-hours & timezone callback scheduling bounded by {@code maxAttempts} and expiry limits.
 *   3. Optimistic-locked ({@code expectedOrderVersion}) operator approval/rejection workflows for
 *      order cancellation and shipping address updates.
 *   4. Immediate provisional voice opt-out suppression and channel-scoped ({@code VOICE_ONLY} vs
 *      {@code ALL_CHANNELS}) communication opt-out enforcement with ADMIN-authorized restoration.
 *   5. Human specialist escalation assignment, SLA tracking, and auditable resolution.
 *   6. Synchronous RTO V2 and NBIE post-call intelligence refresh on every state transition.
 */
@Service
public class CallingBusinessActionService {

    private static final Set<CallBusinessActionStatus> OPEN_STATUSES =
            EnumSet.of(CallBusinessActionStatus.PENDING_REVIEW, CallBusinessActionStatus.SCHEDULED);
    private static final java.util.regex.Pattern ALL_CHANNEL_OPT_OUT_PATTERN = java.util.regex.Pattern.compile(
            "(?iu)\\b(whatsapp|whats\\s*app|sms|message|messages|text\\s+me|email|any\\s+channel|all\\s+channel|all\\s+contact|stop\\s+contacting|never\\s+contact)\\b"
                    + "|(मैसेज|संदेश|व्हाट्सएप|व्हाट्सऐप|ईमेल|किसी\\s+भी\\s+माध्यम|कोई\\s+संपर्क\\s+मत)");

    private final CallBusinessActionRepository actionRepository;
    private final CallSessionRepository sessionRepository;
    private final CallingConfigurationRepository configRepository;
    private final CustomerCallingPreferenceRepository preferenceRepository;
    private final InterventionCustomerConsentRepository consentRepository;
    private final CallEventRepository eventRepository;
    private final OrderRepository orderRepository;
    private final OrderStatusHistoryRepository statusHistoryRepository;
    private final CustomerRepository customerRepository;
    private final CustomerBehaviouralEventRepository behaviouralEventRepository;
    private final MerchantMembershipRepository membershipRepository;
    private final RtoRiskAssessmentRepository rtoAssessmentRepository;
    private final InterventionRecommendationRepository recommendationRepository;
    private final AuditLogRepository auditLogRepository;
    private final DispatchOutbox outbox;
    private final PostCallIntelligenceService postCallIntelligence;
    private final EntityManager entityManager;
    private final Clock clock;

    public CallingBusinessActionService(
            CallBusinessActionRepository actionRepository,
            CallSessionRepository sessionRepository,
            CallingConfigurationRepository configRepository,
            CustomerCallingPreferenceRepository preferenceRepository,
            InterventionCustomerConsentRepository consentRepository,
            CallEventRepository eventRepository,
            OrderRepository orderRepository,
            OrderStatusHistoryRepository statusHistoryRepository,
            CustomerRepository customerRepository,
            CustomerBehaviouralEventRepository behaviouralEventRepository,
            MerchantMembershipRepository membershipRepository,
            RtoRiskAssessmentRepository rtoAssessmentRepository,
            InterventionRecommendationRepository recommendationRepository,
            AuditLogRepository auditLogRepository,
            DispatchOutbox outbox,
            PostCallIntelligenceService postCallIntelligence,
            EntityManager entityManager,
            Clock clock) {
        this.actionRepository = actionRepository;
        this.sessionRepository = sessionRepository;
        this.configRepository = configRepository;
        this.preferenceRepository = preferenceRepository;
        this.consentRepository = consentRepository;
        this.eventRepository = eventRepository;
        this.orderRepository = orderRepository;
        this.statusHistoryRepository = statusHistoryRepository;
        this.customerRepository = customerRepository;
        this.behaviouralEventRepository = behaviouralEventRepository;
        this.membershipRepository = membershipRepository;
        this.rtoAssessmentRepository = rtoAssessmentRepository;
        this.recommendationRepository = recommendationRepository;
        this.auditLogRepository = auditLogRepository;
        this.outbox = outbox;
        this.postCallIntelligence = postCallIntelligence;
        this.entityManager = entityManager;
        this.clock = clock;
    }

    // ── Webhook & Lifecycle Capture ──────────────────────────────────────────

    @Transactional
    public CallBusinessAction captureWebhookOutcomeAction(
            CallSession session,
            CallAttempt attempt,
            OutcomeProposal proposal,
            OutcomeDecision decision,
            PostCallSyncResult intel,
            OffsetDateTime now) {
        String idempKey = "webhook:" + session.getMerchantId() + ":" + proposal.eventId();
        Optional<CallBusinessAction> existing = actionRepository.findByIdempotencyKey(idempKey);
        if (existing.isPresent()) {
            return existing.get();
        }

        CallBusinessActionType actionType = mapActionType(proposal, decision);
        CallBusinessActionStatus status = decision.applied()
                ? CallBusinessActionStatus.APPLIED_AUTOMATICALLY
                : CallBusinessActionStatus.PENDING_REVIEW;

        ActionProposal ap = proposal.actionProposal();
        String recSource = ap != null && ap.recognitionSource() != null
                ? ap.recognitionSource()
                : "SYSTEM";
        String sourceState = ap != null ? ap.sourceState() : null;
        String cbPref = proposal.callbackPreference() != null
                ? proposal.callbackPreference().name()
                : (ap != null && ap.requestedCallbackWindow() != null ? ap.requestedCallbackWindow().name() : null);
        boolean optOutReq = Boolean.TRUE.equals(proposal.customerOptOut())
                || (ap != null && Boolean.TRUE.equals(ap.optOutRequested()));

        OffsetDateTime slaDueAt = status == CallBusinessActionStatus.PENDING_REVIEW
                ? now.plusMinutes(slaMinutesFor(actionType))
                : null;

        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("proposalOutcome", proposal.outcome() != null ? proposal.outcome().name() : "UNKNOWN");
        meta.put("decisionCategory", decision.decision().name());
        meta.put("decisionReason", decision.reason().name());
        meta.put("attemptNumber", attempt != null ? attempt.getAttemptNumber() : session.getAttemptCount());
        meta.put("turnCount", proposal.transcriptTurns() != null ? proposal.transcriptTurns().size() : 0);
        if (ap != null) {
            if (ap.clarificationCount() != null) meta.put("clarificationCount", ap.clarificationCount());
            if (ap.questionsAnswered() != null) meta.put("questionsAnswered", ap.questionsAnswered());
        }

        // Supersede any earlier SCHEDULED callback action on this session that has now completed its call attempt
        List<CallBusinessAction> priorScheduled = actionRepository.findByMerchantIdAndOrderIdAndStatusIn(
                session.getMerchantId(),
                session.getOrder().getId(),
                List.of(CallBusinessActionStatus.SCHEDULED));
        for (CallBusinessAction prev : priorScheduled) {
            prev.markResolved(
                    CallBusinessActionStatus.SUPERSEDED,
                    "CALLBACK_ATTEMPT_COMPLETED",
                    "Superseded by completed call attempt #" + session.getAttemptCount(),
                    null,
                    "SYSTEM",
                    null,
                    now);
            actionRepository.save(prev);
        }

        CallBusinessAction entity = new CallBusinessAction(
                UUID.randomUUID(),
                session.getMerchantId(),
                session.getOrder().getId(),
                session.getCustomer().getId(),
                session.getId(),
                attempt != null ? attempt.getId() : null,
                idempKey,
                proposal.eventId(),
                actionType,
                status,
                decision.decision().name(),
                decision.reason().name(),
                recSource,
                sourceState,
                cbPref,
                optOutReq,
                session.getOrder().getVersion(),
                slaDueAt,
                meta,
                now);

        if (actionType == CallBusinessActionType.OPT_OUT) {
            OptOutScope detectedScope = classifyOptOutScope(proposal);
            entity.activateProvisionalOptOut(detectedScope, now);
            applyImmediateProvisionalCustomerOptOut(session, detectedScope, now);
        }

        if (intel != null) {
            entity.linkIntelligence(intel.rtoAssessmentId(), intel.nbieRecommendationId(), now);
        }
        return actionRepository.saveAndFlush(entity);
    }

    @Transactional
    public CallBusinessAction linkActionIntelligence(
            CallBusinessAction action,
            PostCallSyncResult intel,
            OffsetDateTime when) {
        if (action == null || intel == null) {
            return action;
        }
        action.linkIntelligence(intel.rtoAssessmentId(), intel.nbieRecommendationId(), when);
        return actionRepository.save(action);
    }

    @Transactional(readOnly = true)
    public boolean isVoiceCallingSuppressed(UUID merchantId, UUID customerId) {
        if (merchantId == null || customerId == null) {
            return false;
        }
        boolean confirmed = preferenceRepository
                .findByMerchantIdAndCustomerId(merchantId, customerId)
                .map(CustomerCallingPreference::isOptedOut)
                .orElse(false);
        return confirmed
                || actionRepository.existsByMerchantIdAndCustomerIdAndProvisionalOptOutActiveTrue(merchantId, customerId);
    }

    @Transactional(readOnly = true)
    public boolean isAllChannelOptedOut(UUID merchantId, UUID customerId) {
        if (merchantId == null || customerId == null) {
            return false;
        }
        boolean confirmedAll = preferenceRepository
                .findByMerchantIdAndCustomerId(merchantId, customerId)
                .map(CustomerCallingPreference::blocksNonVoiceOutreach)
                .orElse(false);
        if (confirmedAll) {
            return true;
        }
        return actionRepository.findByMerchantIdAndCustomerIdAndProvisionalOptOutActiveTrue(merchantId, customerId)
                .stream()
                .anyMatch(a -> a.getOptOutScope() == OptOutScope.ALL_CHANNELS);
    }

    public static OptOutScope classifyOptOutScope(OutcomeProposal proposal) {
        if (proposal == null || proposal.transcriptTurns() == null) {
            return OptOutScope.VOICE_ONLY;
        }
        for (OutcomeProposal.Turn turn : proposal.transcriptTurns()) {
            if (turn != null && "CUSTOMER".equals(turn.role()) && turn.text() != null
                    && ALL_CHANNEL_OPT_OUT_PATTERN.matcher(turn.text()).find()) {
                return OptOutScope.ALL_CHANNELS;
            }
        }
        return OptOutScope.VOICE_ONLY;
    }

    private void applyImmediateProvisionalCustomerOptOut(
            CallSession triggeringSession,
            OptOutScope scope,
            OffsetDateTime now) {
        UUID merchantId = triggeringSession.getMerchantId();
        UUID customerId = triggeringSession.getCustomer().getId();

        // Immediately cancel all READY outbox dispatches and halt sibling open/scheduled sessions
        List<CallSession> customerSessions =
                sessionRepository.findByMerchantIdAndCustomer_IdOrderByCreatedAtDesc(merchantId, customerId);
        for (CallSession cs : customerSessions) {
            outbox.cancelReadyForSession(cs.getId(), now, "PROVISIONAL_OPT_OUT_SUPPRESSED");
            cs.setDoNotCallFurther(true);
            cs.setNextAttemptAt(null);
            if (!cs.getId().equals(triggeringSession.getId()) && !cs.getStatus().isTerminal()) {
                cs.setStatus(CallSessionStatus.STOPPED);
                cs.setCompletedAt(now);
                cs.setRecommendedAction("Provisionally suppressed due to authenticated customer opt-out (" + scope + ").");
                recordCallEvent(cs, null, "PROVISIONAL_OPT_OUT_SUPPRESSED", "VOICE_WEBHOOK",
                        "scope=" + scope + " sourceSession=" + triggeringSession.getId(), now);
            }
            sessionRepository.save(cs);
        }

        // Cancel any previously scheduled callbacks across all orders of this customer
        List<CallBusinessAction> scheduledActions = actionRepository.findByMerchantIdAndCustomerIdAndStatusIn(
                merchantId, customerId, List.of(CallBusinessActionStatus.SCHEDULED));
        for (CallBusinessAction sa : scheduledActions) {
            sa.markResolved(
                    CallBusinessActionStatus.CANCELLED,
                    "PROVISIONAL_OPT_OUT_SUPPRESSED",
                    "Scheduled callback cancelled immediately upon authenticated customer opt-out",
                    null,
                    "SYSTEM",
                    null,
                    now);
            actionRepository.save(sa);
        }

        if (scope == OptOutScope.ALL_CHANNELS) {
            InterventionCustomerConsent consent = consentRepository
                    .findByMerchantIdAndCustomerId(merchantId, customerId)
                    .orElse(null);
            if (consent == null) {
                consent = new InterventionCustomerConsent(
                        merchantId,
                        customerId,
                        ConsentStatus.DENIED,
                        "NONE",
                        "PROVISIONAL_ALL_CHANNEL_OPT_OUT",
                        null,
                        now);
            } else {
                consent.updateConsent(
                        ConsentStatus.DENIED, "NONE", "PROVISIONAL_ALL_CHANNEL_OPT_OUT", null, now);
            }
            consentRepository.save(consent);
        }
    }

    @Transactional
    public boolean expireOverdueScheduledCallbacks(
            CallSession session,
            OffsetDateTime expiryCutoff,
            OffsetDateTime now) {
        List<CallBusinessAction> scheduled = actionRepository.findByMerchantIdAndOrderIdAndStatusIn(
                session.getMerchantId(),
                session.getOrder().getId(),
                List.of(CallBusinessActionStatus.SCHEDULED));
        boolean expiredAny = false;
        for (CallBusinessAction cb : scheduled) {
            if (cb.getScheduledCallbackAt() != null && cb.getScheduledCallbackAt().isBefore(expiryCutoff)) {
                cb.markResolved(
                        CallBusinessActionStatus.CANCELLED,
                        "CALLBACK_WINDOW_EXPIRED",
                        "Scheduled callback expired before execution; routed to operator review",
                        null,
                        "QUEUE_SCHEDULER",
                        null,
                        now);
                actionRepository.save(cb);
                expiredAny = true;
            }
        }
        if (expiredAny) {
            outbox.cancelReadyForSession(session.getId(), now, "CALLBACK_WINDOW_EXPIRED");
            session.setStatus(CallSessionStatus.ESCALATED);
            session.setDoNotCallFurther(true);
            session.setNextAttemptAt(null);
            session.setCompletedAt(now);
            session.setRecommendedAction("Scheduled callback window expired before dispatch; review before dialing.");
            sessionRepository.save(session);
            postCallIntelligence.synchronize(session, null, "QUEUE_SCHEDULER", null, false);
            recordCallEvent(session, null, "CALLBACK_WINDOW_EXPIRED", "QUEUE_SCHEDULER",
                    "cutoff=" + expiryCutoff, now);
        }
        return expiredAny;
    }

    @Transactional
    public CallBusinessAction captureManualEscalation(
            CallSession session,
            UUID actorUserId,
            String actorName,
            String reason,
            PostCallSyncResult intel,
            OffsetDateTime now) {
        List<CallBusinessAction> existingOpen = actionRepository.findByMerchantIdAndOrderIdAndStatusIn(
                session.getMerchantId(),
                session.getOrder().getId(),
                List.of(CallBusinessActionStatus.PENDING_REVIEW));
        for (CallBusinessAction open : existingOpen) {
            if (open.getActionType() == CallBusinessActionType.HUMAN_ESCALATION) {
                open.assignTo(actorUserId, actorName, now.plusMinutes(30), now);
                if (intel != null) {
                    open.linkIntelligence(intel.rtoAssessmentId(), intel.nbieRecommendationId(), now);
                }
                return actionRepository.save(open);
            }
        }

        String idempKey = "manual-escalate:" + session.getId() + ":" + session.getAttemptCount() + ":" + now.toEpochSecond();
        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("source", "MANUAL_OPERATOR_ESCALATION");
        meta.put("attemptCount", session.getAttemptCount());

        CallBusinessAction entity = new CallBusinessAction(
                UUID.randomUUID(),
                session.getMerchantId(),
                session.getOrder().getId(),
                session.getCustomer().getId(),
                session.getId(),
                null,
                idempKey,
                null,
                CallBusinessActionType.HUMAN_ESCALATION,
                CallBusinessActionStatus.PENDING_REVIEW,
                "REQUIRES_HUMAN_REVIEW",
                "OPERATOR_ESCALATED",
                "OPERATOR",
                "MANUAL_QUEUE",
                null,
                false,
                session.getOrder().getVersion(),
                now.plusMinutes(30),
                meta,
                now);
        entity.assignTo(actorUserId, actorName, now.plusMinutes(30), now);
        if (intel != null) {
            entity.linkIntelligence(intel.rtoAssessmentId(), intel.nbieRecommendationId(), now);
        }
        return actionRepository.save(entity);
    }

    @Transactional
    public void cancelOpenActionsForOrder(
            UUID merchantId,
            UUID orderId,
            String resolutionCode,
            String note,
            OffsetDateTime now) {
        List<CallBusinessAction> openActions = actionRepository.findByMerchantIdAndOrderIdAndStatusIn(
                merchantId, orderId, OPEN_STATUSES);
        for (CallBusinessAction action : openActions) {
            action.markResolved(
                    CallBusinessActionStatus.CANCELLED,
                    resolutionCode,
                    note,
                    null,
                    "SYSTEM",
                    null,
                    now);
            actionRepository.save(action);
        }
    }

    // ── Read Endpoints (Merchant Workspace Scoped) ───────────────────────────

    @Transactional(readOnly = true)
    public CallBusinessActionSummaryDto getSummary() {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OffsetDateTime now = OffsetDateTime.now(clock);
        List<CallBusinessAction> all = actionRepository.findByMerchantIdOrderByCreatedAtDesc(ctx.merchantId());

        long pendingReview = all.stream().filter(a -> a.getStatus() == CallBusinessActionStatus.PENDING_REVIEW).count();
        long pendingCallbacks = all.stream()
                .filter(a -> a.getStatus() == CallBusinessActionStatus.PENDING_REVIEW
                        && a.getActionType() == CallBusinessActionType.CALLBACK_REQUEST)
                .count();
        long pendingCancels = all.stream()
                .filter(a -> a.getStatus() == CallBusinessActionStatus.PENDING_REVIEW
                        && (a.getActionType() == CallBusinessActionType.CANCELLATION_REQUEST
                                || a.getActionType() == CallBusinessActionType.DELIVERY_DISPUTE))
                .count();
        long pendingAddress = all.stream()
                .filter(a -> a.getStatus() == CallBusinessActionStatus.PENDING_REVIEW
                        && a.getActionType() == CallBusinessActionType.ADDRESS_CHANGE_REQUEST)
                .count();
        long pendingOptOuts = all.stream()
                .filter(a -> a.getStatus() == CallBusinessActionStatus.PENDING_REVIEW
                        && a.getActionType() == CallBusinessActionType.OPT_OUT)
                .count();
        long pendingEscalations = all.stream()
                .filter(a -> a.getStatus() == CallBusinessActionStatus.PENDING_REVIEW
                        && (a.getActionType() == CallBusinessActionType.HUMAN_ESCALATION
                                || a.getActionType() == CallBusinessActionType.CLARIFICATION_REQUIRED
                                || a.getActionType() == CallBusinessActionType.WRONG_RECIPIENT))
                .count();
        long scheduledCallbacks = all.stream()
                .filter(a -> a.getStatus() == CallBusinessActionStatus.SCHEDULED)
                .count();
        long slaBreached = all.stream()
                .filter(a -> a.getStatus() == CallBusinessActionStatus.PENDING_REVIEW
                        && a.getSlaDueAt() != null && a.getSlaDueAt().isBefore(now))
                .count();
        long resolved = all.stream()
                .filter(a -> a.getStatus().isTerminal())
                .count();

        return new CallBusinessActionSummaryDto(
                pendingReview,
                pendingCallbacks,
                pendingCancels,
                pendingAddress,
                pendingOptOuts,
                pendingEscalations,
                scheduledCallbacks,
                slaBreached,
                resolved);
    }

    @Transactional(readOnly = true)
    public PagedResponse<CallBusinessActionDto> listActions(
            CallBusinessActionType actionType,
            CallBusinessActionStatus status,
            String search,
            int page,
            int size) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        PaginationValidator.validate(page, size);
        UUID merchantId = ctx.merchantId();

        Set<UUID> matchingOrderIds = null;
        if (search != null && !search.isBlank()) {
            String q = search.trim().toLowerCase(Locale.ROOT);
            matchingOrderIds = orderRepository.findAllByMerchantIdWithCustomerOrderByCreatedAtDesc(merchantId)
                    .stream()
                    .filter(o -> o.getOrderNumber().toLowerCase(Locale.ROOT).contains(q)
                            || o.getCustomer().getFullName().toLowerCase(Locale.ROOT).contains(q)
                            || o.getCustomer().getPhoneNumber().toLowerCase(Locale.ROOT).contains(q))
                    .map(Order::getId)
                    .collect(Collectors.toSet());
            if (matchingOrderIds.isEmpty()) {
                return new PagedResponse<>(List.of(), page, size, 0, 0, false);
            }
        }

        final Set<UUID> filterOrders = matchingOrderIds;
        Specification<CallBusinessAction> spec = (root, query, cb) -> {
            List<Predicate> preds = new ArrayList<>();
            preds.add(cb.equal(root.get("merchantId"), merchantId));
            if (actionType != null) {
                preds.add(cb.equal(root.get("actionType"), actionType));
            }
            if (status != null) {
                preds.add(cb.equal(root.get("status"), status));
            }
            if (filterOrders != null) {
                preds.add(root.get("orderId").in(filterOrders));
            }
            return cb.and(preds.toArray(new Predicate[0]));
        };

        Page<CallBusinessAction> result = actionRepository.findAll(
                spec, PageRequest.of(page, size, Sort.by(Sort.Direction.DESC, "createdAt")));
        List<CallBusinessActionDto> dtos = toDtosBatch(merchantId, result.getContent());
        return new PagedResponse<>(
                dtos,
                result.getNumber(),
                result.getSize(),
                result.getTotalElements(),
                result.getTotalPages(),
                result.hasNext());
    }

    @Transactional(readOnly = true)
    public List<CallBusinessActionDto> listSessionActions(UUID merchantId, UUID sessionId) {
        List<CallBusinessAction> actions =
                actionRepository.findByCallSessionIdAndMerchantIdOrderByCreatedAtDesc(sessionId, merchantId);
        return toDtosBatch(merchantId, actions);
    }

    @Transactional(readOnly = true)
    public CallBusinessActionDto getActionDetail(UUID actionId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        CallBusinessAction action = actionRepository.findById(actionId)
                .filter(a -> a.getMerchantId().equals(ctx.merchantId()))
                .orElseThrow(() -> new ResourceNotFoundException("Business action not found in active merchant workspace"));
        return toDtosBatch(ctx.merchantId(), List.of(action)).get(0);
    }

    // ── 1. Callback Scheduling ───────────────────────────────────────────────

    @Transactional
    public CallBusinessActionDto scheduleCallback(
            UUID actionId,
            ScheduleCallbackActionRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        LockedActionBundle bundle = loadAndLockActionable(ctx.merchantId(), actionId, EnumSet.of(
                CallBusinessActionType.CALLBACK_REQUEST,
                CallBusinessActionType.CLARIFICATION_REQUIRED,
                CallBusinessActionType.HUMAN_ESCALATION));

        CallBusinessAction action = bundle.action();
        CallSession session = bundle.session();
        Order order = bundle.order();
        Customer customer = bundle.customer();
        OffsetDateTime now = OffsetDateTime.now(clock);

        if (request != null && request.expectedOrderVersion() != null) {
            assertOrderVersionMatches(order, request.expectedOrderVersion());
        }
        if (!CallingEnrollmentService.isEligibleForInitialVerification(order)) {
            throw new OrdexaException(
                    "Order is no longer eligible for COD verification callback (status=" + order.getOrderStatus() + ")",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }

        if (isVoiceCallingSuppressed(ctx.merchantId(), customer.getId())) {
            throw new OrdexaException(
                    "Cannot schedule callback: customer has an active or provisional voice opt-out",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }

        CallingConfiguration cfg = configRepository.findByMerchantId(ctx.merchantId())
                .orElseThrow(() -> new OrdexaException(
                        "Merchant calling configuration not found",
                        ErrorCode.CALL_ACTION_NOT_ALLOWED,
                        HttpStatus.UNPROCESSABLE_ENTITY));
        if (!cfg.isEnabled()) {
            throw new OrdexaException(
                    "Merchant automated calling is currently disabled",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }

        String normalizedPhone = CallingDndPolicy.normalizeToE164(customer.getPhoneNumber());
        if (normalizedPhone == null) {
            throw new OrdexaException(
                    "Customer phone number is unroutable for automated callback",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }

        int effectiveMaxAttempts = Math.min(session.getMaxAttempts(), cfg.getMaxAttempts());
        if (session.getAttemptCount() >= effectiveMaxAttempts) {
            throw new OrdexaException(
                    "Automated call attempt cap (" + effectiveMaxAttempts
                            + ") reached; resolve via human specialist instead of automated callback",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }
        OffsetDateTime explicitSlot = request != null ? request.scheduledAt() : null;
        if (explicitSlot != null && explicitSlot.isBefore(now.minusMinutes(1))) {
            throw new OrdexaException(
                    "Scheduled callback time must not be in the past",
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.BAD_REQUEST);
        }
        if (!outbox.canScheduleCallback(session)) {
            throw new OrdexaException(
                    "Prior call dispatch is still active or unverified; reconcile before scheduling callback",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.CONFLICT);
        }

        CallbackPreference effectivePref = (request != null && request.preferredWindow() != null)
                ? request.preferredWindow()
                : parseCallbackPref(action.getCallbackPreference());

        OffsetDateTime resolvedSlot = CallingDndPolicy.resolveCallbackSlot(
                now,
                CallingDndPolicy.resolveZoneOrDefault(cfg.getMerchantTimezone()),
                effectivePref,
                explicitSlot,
                cfg.getRetryBackoffMinutes1(),
                cfg.getDndStartHourIst(),
                cfg.getDndEndHourIst(),
                cfg.getDndResumeMinuteIst());

        session.setPhoneNumber(normalizedPhone);
        session.setStatus(CallSessionStatus.RETRY_SCHEDULED);
        session.setDoNotCallFurther(false);
        session.setCompletedAt(null);
        session.setNextAttemptAt(resolvedSlot);
        session.setLastError(null);
        session.setRecommendedAction("Customer-requested callback (" + effectivePref + ") scheduled for " + resolvedSlot);
        sessionRepository.save(session);

        String note = request != null ? request.note() : null;
        action.markScheduled(effectivePref.name(), resolvedSlot, ctx.userId(), ctx.fullName(), note, now);
        supersedeOtherPendingActions(ctx.merchantId(), order.getId(), action.getId(), "SUPERSEDED_BY_CALLBACK", now);

        PostCallSyncResult intel = postCallIntelligence.synchronize(
                session, ctx.userId(), ctx.fullName(), clientIp, false);
        action.linkIntelligence(intel.rtoAssessmentId(), intel.nbieRecommendationId(), now);
        CallBusinessAction saved = actionRepository.save(action);

        recordCallEvent(session, action.getCallAttemptId(), "CALLBACK_SCHEDULED", ctx.fullName(),
                "window=" + effectivePref + " nextAttemptAt=" + resolvedSlot, now);
        recordAudit(ctx, "CALL_CALLBACK_SCHEDULED", saved.getId(),
                "Scheduled COD callback for order " + order.getOrderNumber() + " at " + resolvedSlot, clientIp);

        return toDtosBatch(ctx.merchantId(), List.of(saved)).get(0);
    }

    // ── 2. Cancellation & Delivery-Dispute Approval ──────────────────────────

    @Transactional
    public CallBusinessActionDto approveCancellation(
            UUID actionId,
            ApproveCancellationActionRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        LockedActionBundle bundle = loadAndLockActionable(ctx.merchantId(), actionId, EnumSet.of(
                CallBusinessActionType.CANCELLATION_REQUEST,
                CallBusinessActionType.DELIVERY_DISPUTE));

        CallBusinessAction action = bundle.action();
        CallSession session = bundle.session();
        Order order = bundle.order();
        Customer customer = bundle.customer();
        OffsetDateTime now = OffsetDateTime.now(clock);

        assertOrderVersionMatches(order, request.expectedOrderVersion());
        assertPreDispatchCancellable(order);

        OrderStatus previousStatus = order.getOrderStatus();
        boolean isDispute = action.getActionType() == CallBusinessActionType.DELIVERY_DISPUTE;
        CallOutcome resolvedCallOutcome = isDispute ? CallOutcome.REJECTED : CallOutcome.CANCELLATION_REQUESTED;
        String reason = (request.note() != null && !request.note().isBlank())
                ? request.note().trim()
                : (isDispute
                        ? "Order cancelled following operator review of buyer delivery dispute"
                        : "Order cancelled following operator review of customer voice cancellation request");

        order.setOrderStatus(OrderStatus.CANCELLED);
        customer.deductCancelledOrDeletedOrder(order.getTotalAmount());
        customerRepository.save(customer);
        statusHistoryRepository.save(new OrderStatusHistory(
                UUID.randomUUID(),
                ctx.merchantId(),
                order,
                previousStatus,
                OrderStatus.CANCELLED,
                ctx.fullName(),
                reason));
        orderRepository.save(order);

        outbox.cancelReadyForSession(session.getId(), now, "ORDER_CANCELLED_BY_OPERATOR");
        session.setStatus(CallSessionStatus.COMPLETED);
        session.setFinalOutcome(resolvedCallOutcome);
        session.setDoNotCallFurther(true);
        session.setNextAttemptAt(null);
        session.setCompletedAt(now);
        session.setRecommendedAction("Order cancelled after operator verification (" + resolvedCallOutcome + ").");
        sessionRepository.save(session);

        behaviouralEventRepository.save(new CustomerBehaviouralEvent(
                UUID.randomUUID(),
                ctx.merchantId(),
                customer.getId(),
                order.getId(),
                isDispute
                        ? CustomerBehaviouralEventType.CALL_VERIFICATION_REJECTED
                        : CustomerBehaviouralEventType.CALL_CANCELLATION_REQUESTED,
                isDispute
                        ? "Buyer order denial confirmed (" + order.getOrderNumber() + ")"
                        : "Customer voice cancellation approved (" + order.getOrderNumber() + ")",
                reason,
                now));

        action.markResolved(
                CallBusinessActionStatus.APPROVED,
                "ORDER_CANCELLED",
                reason,
                ctx.userId(),
                ctx.fullName(),
                null,
                now);
        supersedeOtherPendingActions(ctx.merchantId(), order.getId(), action.getId(), "ORDER_CANCELLED", now);

        PostCallSyncResult intel = postCallIntelligence.synchronize(
                session, ctx.userId(), ctx.fullName(), clientIp, false);
        action.linkIntelligence(intel.rtoAssessmentId(), intel.nbieRecommendationId(), now);
        CallBusinessAction saved = actionRepository.save(action);

        recordCallEvent(session, action.getCallAttemptId(), "CANCELLATION_APPROVED", ctx.fullName(),
                "previousStatus=" + previousStatus + " newStatus=CANCELLED outcome=" + resolvedCallOutcome, now);
        recordAudit(ctx, "CALL_CANCELLATION_APPROVED", saved.getId(),
                "Approved cancellation for order " + order.getOrderNumber() + ": " + reason, clientIp);

        return toDtosBatch(ctx.merchantId(), List.of(saved)).get(0);
    }

    // ── 3. Address-Change Approval ───────────────────────────────────────────

    @Transactional
    public CallBusinessActionDto approveAddressChange(
            UUID actionId,
            ApproveAddressChangeActionRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        LockedActionBundle bundle = loadAndLockActionable(ctx.merchantId(), actionId, EnumSet.of(
                CallBusinessActionType.ADDRESS_CHANGE_REQUEST));

        CallBusinessAction action = bundle.action();
        CallSession session = bundle.session();
        Order order = bundle.order();
        Customer customer = bundle.customer();
        OffsetDateTime now = OffsetDateTime.now(clock);

        assertOrderVersionMatches(order, request.expectedOrderVersion());
        if (order.getOrderStatus() == OrderStatus.SHIPPED
                || order.getOrderStatus() == OrderStatus.DELIVERED
                || order.getOrderStatus() == OrderStatus.CANCELLED) {
            throw new OrdexaException(
                    "Cannot modify shipping address in order status " + order.getOrderStatus(),
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }

        String cleanAddress = request.verifiedShippingAddress().trim();
        String cleanNotes = (request.customerNotes() != null && !request.customerNotes().isBlank())
                ? request.customerNotes().trim()
                : order.getCustomerNotes();

        AddressSignals signals = AddressSignalExtractor.extract(cleanAddress, cleanNotes);
        if (cleanAddress.length() < 16 || signals.pinValidityState() != PinValidityState.VALID) {
            throw new OrdexaException(
                    "Verified shipping address must include street/locality details and a valid 6-digit Indian PIN code",
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.BAD_REQUEST);
        }

        order.setShippingAddress(cleanAddress);
        if (request.customerNotes() != null) {
            order.setCustomerNotes(cleanNotes);
        }
        orderRepository.save(order);

        boolean scheduledFollowUp = false;
        if (Boolean.TRUE.equals(request.scheduleVerificationCallback())
                && CallingEnrollmentService.isEligibleForInitialVerification(order)) {
            CallingConfiguration cfg = configRepository.findByMerchantId(ctx.merchantId()).orElse(null);
            boolean optedOut = isVoiceCallingSuppressed(ctx.merchantId(), customer.getId());
            String normPhone = CallingDndPolicy.normalizeToE164(customer.getPhoneNumber());
            if (cfg != null && cfg.isEnabled() && !optedOut && normPhone != null
                    && session.getAttemptCount() < Math.min(session.getMaxAttempts(), cfg.getMaxAttempts())
                    && outbox.canScheduleCallback(session)) {
                OffsetDateTime slot = CallingDndPolicy.resolveCallbackSlot(
                        now,
                        CallingDndPolicy.resolveZoneOrDefault(cfg.getMerchantTimezone()),
                        CallbackPreference.LATER,
                        null,
                        cfg.getRetryBackoffMinutes1(),
                        cfg.getDndStartHourIst(),
                        cfg.getDndEndHourIst(),
                        cfg.getDndResumeMinuteIst());
                session.setPhoneNumber(normPhone);
                session.setStatus(CallSessionStatus.RETRY_SCHEDULED);
                session.setDoNotCallFurther(false);
                session.setCompletedAt(null);
                session.setNextAttemptAt(slot);
                session.setRecommendedAction("Shipping address updated; COD verification callback scheduled for " + slot);
                scheduledFollowUp = true;
            }
        }
        if (!scheduledFollowUp) {
            session.setRecommendedAction("Shipping address verified and updated by operator.");
        }
        sessionRepository.save(session);

        behaviouralEventRepository.save(new CustomerBehaviouralEvent(
                UUID.randomUUID(),
                ctx.merchantId(),
                customer.getId(),
                order.getId(),
                CustomerBehaviouralEventType.CUSTOMER_PROFILE_UPDATED,
                "Delivery address updated after call review (" + order.getOrderNumber() + ")",
                "Operator verified updated shipping address with valid PIN.",
                now));

        String note = (request.note() != null && !request.note().isBlank())
                ? request.note().trim()
                : "Verified shipping address applied by operator";
        action.markResolved(
                CallBusinessActionStatus.APPROVED,
                "SHIPPING_ADDRESS_UPDATED",
                note,
                ctx.userId(),
                ctx.fullName(),
                cleanAddress,
                now);

        PostCallSyncResult intel = postCallIntelligence.synchronize(
                session, ctx.userId(), ctx.fullName(), clientIp, false);
        action.linkIntelligence(intel.rtoAssessmentId(), intel.nbieRecommendationId(), now);
        CallBusinessAction saved = actionRepository.save(action);

        recordCallEvent(session, action.getCallAttemptId(), "ADDRESS_CHANGE_APPROVED", ctx.fullName(),
                "pinState=VALID followUpScheduled=" + scheduledFollowUp + " newRtoScore=" + intel.rtoRiskScore(), now);
        recordAudit(ctx, "CALL_ADDRESS_CHANGE_APPROVED", saved.getId(),
                "Approved verified shipping address update for order " + order.getOrderNumber(), clientIp);

        return toDtosBatch(ctx.merchantId(), List.of(saved)).get(0);
    }

    // ── 4. Customer Opt-Out Enforcement ──────────────────────────────────────

    @Transactional
    public CallBusinessActionDto approveOptOut(
            UUID actionId,
            ApproveOptOutActionRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        LockedActionBundle bundle = loadAndLockActionable(ctx.merchantId(), actionId, EnumSet.of(
                CallBusinessActionType.OPT_OUT));

        CallBusinessAction action = bundle.action();
        CallSession session = bundle.session();
        Order order = bundle.order();
        Customer customer = bundle.customer();
        OffsetDateTime now = OffsetDateTime.now(clock);

        OptOutScope effectiveScope = (request != null && request.scope() != null)
                ? request.scope()
                : (action.getOptOutScope() != null ? action.getOptOutScope() : OptOutScope.VOICE_ONLY);
        String reason = (request != null && request.note() != null && !request.note().isBlank())
                ? request.note().trim()
                : "Customer opt-out verified from voice call (" + effectiveScope + ")";

        enforceWorkspaceCustomerOptOut(ctx.merchantId(), customer.getId(), ctx.userId(), reason, effectiveScope, now);

        session.setStatus(CallSessionStatus.STOPPED);
        session.setDoNotCallFurther(true);
        session.setNextAttemptAt(null);
        session.setCompletedAt(now);
        session.setRecommendedAction("Customer opt-out (" + effectiveScope + ") enforced across workspace.");
        sessionRepository.save(session);

        action.setOptOutScope(effectiveScope);
        action.clearProvisionalOptOut(now);
        action.markResolved(
                CallBusinessActionStatus.APPROVED,
                "CUSTOMER_OPT_OUT_ENFORCED",
                reason,
                ctx.userId(),
                ctx.fullName(),
                null,
                now);

        PostCallSyncResult intel = postCallIntelligence.synchronize(
                session, ctx.userId(), ctx.fullName(), clientIp, false);
        action.linkIntelligence(intel.rtoAssessmentId(), intel.nbieRecommendationId(), now);
        CallBusinessAction saved = actionRepository.save(action);

        recordCallEvent(session, action.getCallAttemptId(), "CUSTOMER_OPT_OUT_ENFORCED", ctx.fullName(),
                "scope=" + effectiveScope, now);
        recordAudit(ctx, "CALL_OPT_OUT_APPROVED", saved.getId(),
                "Enforced customer opt-out (" + effectiveScope + ") for order " + order.getOrderNumber(), clientIp);

        return toDtosBatch(ctx.merchantId(), List.of(saved)).get(0);
    }

    @Transactional
    public void enforceWorkspaceCustomerOptOut(
            UUID merchantId,
            UUID customerId,
            UUID actorUserId,
            String reason,
            OffsetDateTime now) {
        enforceWorkspaceCustomerOptOut(merchantId, customerId, actorUserId, reason, OptOutScope.ALL_CHANNELS, now);
    }

    @Transactional
    public void enforceWorkspaceCustomerOptOut(
            UUID merchantId,
            UUID customerId,
            UUID actorUserId,
            String reason,
            OptOutScope scope,
            OffsetDateTime now) {
        OptOutScope resolvedScope = scope != null ? scope : OptOutScope.ALL_CHANNELS;
        CustomerCallingPreference pref = preferenceRepository
                .findByMerchantIdAndCustomerId(merchantId, customerId)
                .orElseGet(() -> new CustomerCallingPreference(merchantId, customerId));
        pref.markOptedOut(reason, resolvedScope, now);
        preferenceRepository.save(pref);

        for (CallBusinessAction prov : actionRepository
                .findByMerchantIdAndCustomerIdAndProvisionalOptOutActiveTrue(merchantId, customerId)) {
            prov.clearProvisionalOptOut(now);
            actionRepository.save(prov);
        }

        InterventionCustomerConsent consent = consentRepository
                .findByMerchantIdAndCustomerId(merchantId, customerId)
                .orElse(null);
        if (resolvedScope == OptOutScope.ALL_CHANNELS) {
            if (consent == null) {
                consent = new InterventionCustomerConsent(
                        merchantId,
                        customerId,
                        ConsentStatus.DENIED,
                        "NONE",
                        "ALL_CHANNEL_OPT_OUT_VERIFIED",
                        actorUserId,
                        now);
            } else {
                consent.updateConsent(ConsentStatus.DENIED, "NONE", "ALL_CHANNEL_OPT_OUT_VERIFIED", actorUserId, now);
            }
            consentRepository.save(consent);
        } else if (consent != null) {
            // VOICE_ONLY: strip VOICE_SANDBOX while retaining any separately consented non-voice channels (e.g., WHATSAPP_LINK)
            List<String> retainedNonVoice = java.util.Arrays.stream(
                            consent.getPermittedChannels() != null ? consent.getPermittedChannels().split(",") : new String[0])
                    .map(String::trim)
                    .filter(ch -> !ch.isEmpty() && !"NONE".equalsIgnoreCase(ch) && !"VOICE_SANDBOX".equalsIgnoreCase(ch))
                    .toList();
            if (consent.getConsentStatus() == ConsentStatus.GRANTED && !retainedNonVoice.isEmpty()) {
                consent.updateConsent(
                        ConsentStatus.GRANTED,
                        String.join(",", retainedNonVoice),
                        "VOICE_OPT_OUT_NON_VOICE_RETAINED",
                        actorUserId,
                        now);
            } else {
                consent.updateConsent(ConsentStatus.DENIED, "NONE", "VOICE_CALL_OPT_OUT_VERIFIED", actorUserId, now);
            }
            consentRepository.save(consent);
        }

        // Stop all active/scheduled calling sessions and outbox dispatches for this customer in this workspace
        List<CallSession> customerSessions =
                sessionRepository.findByMerchantIdAndCustomer_IdOrderByCreatedAtDesc(merchantId, customerId);
        for (CallSession cs : customerSessions) {
            outbox.cancelReadyForSession(cs.getId(), now, "CUSTOMER_OPTED_OUT");
            cs.setDoNotCallFurther(true);
            cs.setNextAttemptAt(null);
            if (!cs.getStatus().isTerminal()) {
                cs.setStatus(CallSessionStatus.STOPPED);
                cs.setCompletedAt(now);
                cs.setRecommendedAction("Suppressed due to workspace customer opt-out (" + resolvedScope + ").");
            }
            sessionRepository.save(cs);
        }

        // Cancel any previously scheduled callbacks for this customer
        List<CallBusinessAction> scheduledActions = actionRepository.findByMerchantIdAndCustomerIdAndStatusIn(
                merchantId, customerId, List.of(CallBusinessActionStatus.SCHEDULED));
        for (CallBusinessAction sa : scheduledActions) {
            sa.markResolved(
                    CallBusinessActionStatus.CANCELLED,
                    "CUSTOMER_OPTED_OUT",
                    "Scheduled callback cancelled due to customer opt-out",
                    actorUserId,
                    "SYSTEM",
                    null,
                    now);
            actionRepository.save(sa);
        }
    }

    @Transactional
    public CustomerContactEligibilityDto restoreCustomerContactEligibility(
            UUID customerId,
            RestoreCustomerContactRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        Customer customer = customerRepository.findByIdAndMerchantId(customerId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Customer not found in active merchant workspace"));
        OffsetDateTime now = OffsetDateTime.now(clock);
        String reason = request.reason().trim();

        CustomerCallingPreference pref = preferenceRepository
                .findByMerchantIdAndCustomerId(ctx.merchantId(), customer.getId())
                .orElseGet(() -> new CustomerCallingPreference(ctx.merchantId(), customer.getId()));
        pref.restoreContactEligibility(ctx.userId(), reason, now);
        preferenceRepository.save(pref);

        List<CallBusinessAction> provActions = actionRepository
                .findByMerchantIdAndCustomerIdAndProvisionalOptOutActiveTrue(ctx.merchantId(), customer.getId());
        for (CallBusinessAction prov : provActions) {
            prov.clearProvisionalOptOut(now);
            prov.getSanitizedMetadata().put("restoredByUserId", ctx.userId().toString());
            prov.getSanitizedMetadata().put("restoredAt", now.toString());
            actionRepository.save(prov);
        }

        if (Boolean.TRUE.equals(request.restoreNonVoiceConsent())) {
            consentRepository.findByMerchantIdAndCustomerId(ctx.merchantId(), customer.getId())
                    .ifPresent(c -> {
                        if (c.getConsentStatus() == ConsentStatus.DENIED) {
                            c.updateConsent(
                                    ConsentStatus.GRANTED,
                                    "WHATSAPP_SANDBOX",
                                    "ADMIN_AUTHORIZED_RESTORATION",
                                    ctx.userId(),
                                    now);
                            consentRepository.save(c);
                        }
                    });
        }

        behaviouralEventRepository.save(new CustomerBehaviouralEvent(
                UUID.randomUUID(),
                ctx.merchantId(),
                customer.getId(),
                null,
                CustomerBehaviouralEventType.CUSTOMER_PROFILE_UPDATED,
                "Automated voice contact eligibility restored by ADMIN",
                reason,
                now));

        List<CallSession> customerSessions =
                sessionRepository.findByMerchantIdAndCustomer_IdOrderByCreatedAtDesc(ctx.merchantId(), customer.getId());
        if (!customerSessions.isEmpty()) {
            recordCallEvent(customerSessions.get(0), null, "CONTACT_ELIGIBILITY_RESTORED", ctx.fullName(),
                    "reason=" + reason, now);
        }

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "CALL_OPT_OUT_RESTORED",
                "CUSTOMER",
                customer.getId().toString(),
                "Restored automated contact eligibility for customer " + customer.getId() + ": " + reason,
                clientIp));

        return new CustomerContactEligibilityDto(
                customer.getId(),
                false,
                false,
                false,
                null,
                "Automated voice contact eligibility restored by authorized administrator.",
                now);
    }

    // ── 5. Human Escalation Assignment & Resolution ──────────────────────────

    @Transactional
    public CallBusinessActionDto assignEscalation(
            UUID actionId,
            AssignEscalationActionRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        CallBusinessAction action = actionRepository.lockByIdAndMerchantId(actionId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Business action not found in active merchant workspace"));
        if (!action.getStatus().isActionable()) {
            throw new OrdexaException(
                    "Business action is already closed (" + action.getStatus() + ")",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.CONFLICT);
        }

        OffsetDateTime now = OffsetDateTime.now(clock);
        UUID targetUserId = (request != null && request.assigneeUserId() != null)
                ? request.assigneeUserId()
                : ctx.userId();
        String targetUserName = ctx.fullName();

        if (!targetUserId.equals(ctx.userId())) {
            MerchantMembership member = membershipRepository
                    .findByMerchantIdAndUserIdWithDetails(ctx.merchantId(), targetUserId)
                    .filter(m -> m.getStatus() == MembershipStatus.ACTIVE)
                    .orElseThrow(() -> new OrdexaException(
                            "Assignee user is not an active member of this merchant workspace",
                            ErrorCode.VALIDATION_ERROR,
                            HttpStatus.BAD_REQUEST));
            targetUserName = member.getUser().getFullName();
        } else if (request != null && request.assigneeName() != null && !request.assigneeName().isBlank()) {
            targetUserName = request.assigneeName().trim();
        }

        OffsetDateTime slaDueAt = (request != null && request.slaMinutes() != null && request.slaMinutes() > 0)
                ? now.plusMinutes(Math.min(1440, request.slaMinutes()))
                : action.getSlaDueAt();

        action.assignTo(targetUserId, targetUserName, slaDueAt, now);
        CallBusinessAction saved = actionRepository.save(action);

        CallSession session = sessionRepository.findById(action.getCallSessionId()).orElse(null);
        if (session != null) {
            recordCallEvent(session, action.getCallAttemptId(), "ESCALATION_ASSIGNED", ctx.fullName(),
                    "assignedTo=" + targetUserName + " slaDueAt=" + slaDueAt, now);
        }
        recordAudit(ctx, "CALL_ESCALATION_ASSIGNED", saved.getId(),
                "Assigned calling business action " + saved.getActionType() + " to " + targetUserName, clientIp);

        return toDtosBatch(ctx.merchantId(), List.of(saved)).get(0);
    }

    @Transactional
    public CallBusinessActionDto resolveEscalation(
            UUID actionId,
            ResolveEscalationActionRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        LockedActionBundle bundle = loadAndLockActionable(ctx.merchantId(), actionId, EnumSet.of(
                CallBusinessActionType.HUMAN_ESCALATION,
                CallBusinessActionType.CLARIFICATION_REQUIRED,
                CallBusinessActionType.WRONG_RECIPIENT,
                CallBusinessActionType.DELIVERY_DISPUTE));

        CallBusinessAction action = bundle.action();
        CallSession session = bundle.session();
        Order order = bundle.order();
        Customer customer = bundle.customer();
        OffsetDateTime now = OffsetDateTime.now(clock);

        HumanEscalationResolutionOutcome outcome = request.outcome();
        String note = request.note().trim();

        switch (outcome) {
            case CONFIRMED_BY_HUMAN -> {
                if (request.expectedOrderVersion() == null) {
                    throw new OrdexaException(
                            "expectedOrderVersion is required to confirm an order from escalation",
                            ErrorCode.VALIDATION_ERROR,
                            HttpStatus.BAD_REQUEST);
                }
                assertOrderVersionMatches(order, request.expectedOrderVersion());
                if (!CallingEnrollmentService.isEligibleForInitialVerification(order)) {
                    throw new OrdexaException(
                            "Order is not eligible for COD confirmation (status=" + order.getOrderStatus() + ")",
                            ErrorCode.CALL_ACTION_NOT_ALLOWED,
                            HttpStatus.UNPROCESSABLE_ENTITY);
                }
                order.setOrderStatus(OrderStatus.CONFIRMED);
                statusHistoryRepository.save(new OrderStatusHistory(
                        UUID.randomUUID(),
                        ctx.merchantId(),
                        order,
                        OrderStatus.CREATED,
                        OrderStatus.CONFIRMED,
                        ctx.fullName(),
                        "Confirmed via human specialist escalation: " + note));
                orderRepository.save(order);

                behaviouralEventRepository.save(new CustomerBehaviouralEvent(
                        UUID.randomUUID(),
                        ctx.merchantId(),
                        customer.getId(),
                        order.getId(),
                        CustomerBehaviouralEventType.CALL_VERIFICATION_CONFIRMED,
                        "COD order confirmed by human specialist (" + order.getOrderNumber() + ")",
                        note,
                        now));

                outbox.cancelReadyForSession(session.getId(), now, "CONFIRMED_BY_HUMAN");
                session.setStatus(CallSessionStatus.COMPLETED);
                session.setFinalOutcome(CallOutcome.CONFIRMED);
                session.setDoNotCallFurther(true);
                session.setNextAttemptAt(null);
                session.setCompletedAt(now);
                session.setRecommendedAction("Order confirmed by human specialist; ready for fulfillment.");
            }
            case CANCELLED_BY_HUMAN -> {
                if (request.expectedOrderVersion() == null) {
                    throw new OrdexaException(
                            "expectedOrderVersion is required to cancel an order from escalation",
                            ErrorCode.VALIDATION_ERROR,
                            HttpStatus.BAD_REQUEST);
                }
                assertOrderVersionMatches(order, request.expectedOrderVersion());
                assertPreDispatchCancellable(order);
                OrderStatus prev = order.getOrderStatus();
                order.setOrderStatus(OrderStatus.CANCELLED);
                customer.deductCancelledOrDeletedOrder(order.getTotalAmount());
                customerRepository.save(customer);
                statusHistoryRepository.save(new OrderStatusHistory(
                        UUID.randomUUID(),
                        ctx.merchantId(),
                        order,
                        prev,
                        OrderStatus.CANCELLED,
                        ctx.fullName(),
                        "Cancelled via human specialist escalation: " + note));
                orderRepository.save(order);

                behaviouralEventRepository.save(new CustomerBehaviouralEvent(
                        UUID.randomUUID(),
                        ctx.merchantId(),
                        customer.getId(),
                        order.getId(),
                        CustomerBehaviouralEventType.CALL_CANCELLATION_REQUESTED,
                        "COD order cancelled by human specialist (" + order.getOrderNumber() + ")",
                        note,
                        now));

                outbox.cancelReadyForSession(session.getId(), now, "CANCELLED_BY_HUMAN");
                session.setStatus(CallSessionStatus.COMPLETED);
                session.setFinalOutcome(CallOutcome.CANCELLATION_REQUESTED);
                session.setDoNotCallFurther(true);
                session.setNextAttemptAt(null);
                session.setCompletedAt(now);
                session.setRecommendedAction("Order cancelled by human specialist.");
            }
            case WRONG_RECIPIENT_CONFIRMED -> {
                outbox.cancelReadyForSession(session.getId(), now, "WRONG_RECIPIENT_CONFIRMED");
                session.setStatus(CallSessionStatus.COMPLETED);
                session.setFinalOutcome(CallOutcome.INVALID_NUMBER);
                session.setDoNotCallFurther(true);
                session.setNextAttemptAt(null);
                session.setCompletedAt(now);
                session.setRecommendedAction("Wrong recipient confirmed; obtain verified buyer phone before dispatch.");
            }
            case RETAINED_PENDING -> {
                outbox.cancelReadyForSession(session.getId(), now, "HUMAN_ESCALATION_RESOLVED");
                session.setStatus(CallSessionStatus.COMPLETED);
                session.setFinalOutcome(CallOutcome.HUMAN_ESCALATION);
                session.setDoNotCallFurther(true);
                session.setNextAttemptAt(null);
                session.setCompletedAt(now);
                session.setRecommendedAction("Human specialist reviewed order (" + note + ").");
            }
        }
        sessionRepository.save(session);

        action.markResolved(
                CallBusinessActionStatus.RESOLVED,
                outcome.name(),
                note,
                ctx.userId(),
                ctx.fullName(),
                null,
                now);
        supersedeOtherPendingActions(ctx.merchantId(), order.getId(), action.getId(), outcome.name(), now);

        PostCallSyncResult intel = postCallIntelligence.synchronize(
                session, ctx.userId(), ctx.fullName(), clientIp, false);
        action.linkIntelligence(intel.rtoAssessmentId(), intel.nbieRecommendationId(), now);
        CallBusinessAction saved = actionRepository.save(action);

        recordCallEvent(session, action.getCallAttemptId(), "ESCALATION_RESOLVED", ctx.fullName(),
                "resolution=" + outcome + " orderStatus=" + order.getOrderStatus(), now);
        recordAudit(ctx, "CALL_ESCALATION_RESOLVED", saved.getId(),
                "Resolved escalation (" + outcome + ") for order " + order.getOrderNumber() + ": " + note, clientIp);

        return toDtosBatch(ctx.merchantId(), List.of(saved)).get(0);
    }

    // ── 6. Reject Proposal WithoutCanonical Mutation ─────────────────────────

    @Transactional
    public CallBusinessActionDto rejectAction(
            UUID actionId,
            RejectBusinessActionRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        LockedActionBundle bundle = loadAndLockActionable(
                ctx.merchantId(), actionId, EnumSet.allOf(CallBusinessActionType.class));

        CallBusinessAction action = bundle.action();
        CallSession session = bundle.session();
        Order order = bundle.order();
        OffsetDateTime now = OffsetDateTime.now(clock);
        String note = request.note().trim();

        if (action.getActionType() == CallBusinessActionType.OPT_OUT && action.isProvisionalOptOutActive()) {
            // Preserve provisional automated calling suppression until an ADMIN executes explicit restoration
            action.getSanitizedMetadata().put("requiresAdminRestoration", true);
        }

        action.markResolved(
                CallBusinessActionStatus.REJECTED,
                "OPERATOR_REJECTED_PROPOSAL",
                note,
                ctx.userId(),
                ctx.fullName(),
                null,
                now);

        PostCallSyncResult intel = postCallIntelligence.synchronize(
                session, ctx.userId(), ctx.fullName(), clientIp, false);
        action.linkIntelligence(intel.rtoAssessmentId(), intel.nbieRecommendationId(), now);
        CallBusinessAction saved = actionRepository.save(action);

        recordCallEvent(session, action.getCallAttemptId(), "BUSINESS_ACTION_REJECTED", ctx.fullName(),
                "actionType=" + action.getActionType() + " orderStatus=" + order.getOrderStatus(), now);
        recordAudit(ctx, "CALL_BUSINESS_ACTION_REJECTED", saved.getId(),
                "Rejected " + action.getActionType() + " proposal on order " + order.getOrderNumber() + ": " + note,
                clientIp);

        return toDtosBatch(ctx.merchantId(), List.of(saved)).get(0);
    }

    // ── Internal Locking, Validation & Batch DTO Assembly ────────────────────

    private record LockedActionBundle(
            CallBusinessAction action,
            CallSession session,
            Order order,
            Customer customer
    ) {}

    private LockedActionBundle loadAndLockActionable(
            UUID merchantId,
            UUID actionId,
            Set<CallBusinessActionType> allowedTypes) {
        CallBusinessAction action = actionRepository.lockByIdAndMerchantId(actionId, merchantId)
                .orElseThrow(() -> new ResourceNotFoundException("Business action not found in active merchant workspace"));
        if (!action.getStatus().isActionable()) {
            throw new OrdexaException(
                    "Business action is already finalized (" + action.getStatus() + ")",
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.CONFLICT);
        }
        if (!allowedTypes.contains(action.getActionType())) {
            throw new OrdexaException(
                    "Operation is not permitted for action type " + action.getActionType(),
                    ErrorCode.CALL_ACTION_NOT_ALLOWED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }

        CallSession session = sessionRepository.lockById(action.getCallSessionId())
                .filter(s -> s.getMerchantId().equals(merchantId))
                .orElseThrow(() -> new ResourceNotFoundException("Associated call session not found"));
        Order order = orderRepository.lockByIdAndMerchantId(action.getOrderId(), merchantId)
                .orElseThrow(() -> new ResourceNotFoundException("Associated order not found"));
        Customer customer = entityManager.find(Customer.class, action.getCustomerId(), LockModeType.PESSIMISTIC_WRITE);
        if (customer == null || !customer.getMerchantId().equals(merchantId)) {
            throw new ResourceNotFoundException("Associated customer not found");
        }
        return new LockedActionBundle(action, session, order, customer);
    }

    private static void assertOrderVersionMatches(Order order, Long expectedVersion) {
        if (expectedVersion == null || !Objects.equals(order.getVersion(), expectedVersion)) {
            throw new OrdexaException(
                    "Order version changed since review started (expected=" + expectedVersion
                            + ", current=" + order.getVersion() + "); refresh before applying action",
                    ErrorCode.CONCURRENT_MODIFICATION,
                    HttpStatus.CONFLICT);
        }
    }

    private static void assertPreDispatchCancellable(Order order) {
        OrderStatus current = order.getOrderStatus();
        if ((current != OrderStatus.CREATED && current != OrderStatus.CONFIRMED && current != OrderStatus.PROCESSING)
                || !current.canTransitionTo(OrderStatus.CANCELLED)) {
            throw new OrdexaException(
                    "Order cannot be cancelled in status " + current,
                    ErrorCode.INVALID_STATUS_TRANSITION,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }
    }

    private void supersedeOtherPendingActions(
            UUID merchantId,
            UUID orderId,
            UUID keepActionId,
            String code,
            OffsetDateTime now) {
        List<CallBusinessAction> open = actionRepository.findByMerchantIdAndOrderIdAndStatusIn(
                merchantId, orderId, OPEN_STATUSES);
        for (CallBusinessAction other : open) {
            if (!other.getId().equals(keepActionId)) {
                other.markResolved(
                        CallBusinessActionStatus.SUPERSEDED,
                        code,
                        "Superseded by operator decision on action " + keepActionId,
                        null,
                        "SYSTEM",
                        null,
                        now);
                actionRepository.save(other);
            }
        }
    }

    private List<CallBusinessActionDto> toDtosBatch(UUID merchantId, List<CallBusinessAction> actions) {
        if (actions.isEmpty()) {
            return Collections.emptyList();
        }
        OffsetDateTime now = OffsetDateTime.now(clock);

        Set<UUID> orderIds = actions.stream().map(CallBusinessAction::getOrderId).collect(Collectors.toSet());
        Set<UUID> sessionIds = actions.stream().map(CallBusinessAction::getCallSessionId).collect(Collectors.toSet());
        Set<UUID> rtoIds = actions.stream()
                .map(CallBusinessAction::getRtoAssessmentId)
                .filter(Objects::nonNull)
                .collect(Collectors.toSet());
        Set<UUID> recIds = actions.stream()
                .map(CallBusinessAction::getNbieRecommendationId)
                .filter(Objects::nonNull)
                .collect(Collectors.toSet());

        Map<UUID, Order> ordersById = orderRepository.findAllById(orderIds).stream()
                .filter(o -> o.getMerchantId().equals(merchantId))
                .collect(Collectors.toMap(Order::getId, Function.identity()));
        Set<UUID> customerIds = actions.stream().map(CallBusinessAction::getCustomerId).collect(Collectors.toSet());
        Map<UUID, Customer> customersById = customerRepository.findAllById(customerIds).stream()
                .filter(c -> c.getMerchantId().equals(merchantId))
                .collect(Collectors.toMap(Customer::getId, Function.identity()));
        Map<UUID, CallSession> sessionsById = sessionRepository.findAllById(sessionIds).stream()
                .filter(s -> s.getMerchantId().equals(merchantId))
                .collect(Collectors.toMap(CallSession::getId, Function.identity()));
        Map<UUID, RtoRiskAssessmentRecord> rtoById = rtoIds.isEmpty()
                ? Collections.emptyMap()
                : rtoAssessmentRepository.findAllById(rtoIds).stream()
                        .filter(r -> r.getMerchantId().equals(merchantId))
                        .collect(Collectors.toMap(RtoRiskAssessmentRecord::getId, Function.identity()));
        Map<UUID, InterventionRecommendation> recById = recIds.isEmpty()
                ? Collections.emptyMap()
                : recommendationRepository.findAllByIdInAndMerchantIdWithItems(recIds, merchantId).stream()
                        .collect(Collectors.toMap(InterventionRecommendation::getId, Function.identity()));

        return actions.stream().map(a -> {
            Order o = ordersById.get(a.getOrderId());
            Customer c = customersById.get(a.getCustomerId());
            CallSession s = sessionsById.get(a.getCallSessionId());
            RtoRiskAssessmentRecord rto = a.getRtoAssessmentId() != null ? rtoById.get(a.getRtoAssessmentId()) : null;
            InterventionRecommendation rec = a.getNbieRecommendationId() != null ? recById.get(a.getNbieRecommendationId()) : null;

            boolean optedOut = c != null && isVoiceCallingSuppressed(merchantId, c.getId());

            Integer rtoScore = rto != null
                    ? rto.getRiskScore()
                    : (s != null && s.getUpdatedRtoRiskScore() != null ? s.getUpdatedRtoRiskScore()
                            : (s != null ? s.getRtoRiskScoreSnapshot() : null));
            String rtoBand = rto != null
                    ? rto.getRiskBand()
                    : (s != null && s.getUpdatedRtoRiskBand() != null ? s.getUpdatedRtoRiskBand()
                            : (s != null ? s.getRtoRiskBandSnapshot() : null));
            String nbiePrimary = rec != null
                    ? (!rec.getItems().isEmpty()
                            ? rec.getItems().get(0).getInterventionType().name()
                            : rec.getEvaluationStatus().name())
                    : null;
            boolean breached = a.getStatus() == CallBusinessActionStatus.PENDING_REVIEW
                    && a.getSlaDueAt() != null
                    && a.getSlaDueAt().isBefore(now);

            return new CallBusinessActionDto(
                    a.getId(),
                    a.getMerchantId(),
                    a.getOrderId(),
                    o != null ? o.getOrderNumber() : "UNKNOWN",
                    o != null ? o.getOrderStatus() : OrderStatus.CREATED,
                    o != null ? o.getVersion() : a.getCapturedOrderVersion(),
                    a.getCapturedOrderVersion(),
                    o != null ? o.getTotalAmount() : null,
                    o != null ? o.getCurrency() : "INR",
                    o != null ? o.getShippingAddress() : null,
                    a.getVerifiedShippingAddress(),
                    a.getCustomerId(),
                    c != null ? c.getFullName() : "Customer",
                    c != null ? CallingDndPolicy.maskPhone(c.getPhoneNumber()) : "****",
                    optedOut,
                    a.getCallSessionId(),
                    s != null ? s.getStatus() : CallSessionStatus.ESCALATED,
                    a.getCallAttemptId(),
                    s != null ? s.getAttemptCount() : 0,
                    s != null ? s.getMaxAttempts() : 3,
                    a.getActionType(),
                    a.getStatus(),
                    a.getDecisionCategory(),
                    a.getDecisionReason(),
                    a.getRecognitionSource(),
                    a.getSourceState(),
                    a.getCallbackPreference(),
                    a.getScheduledCallbackAt(),
                    a.isOptOutRequested(),
                    a.getAssignedToUserId(),
                    a.getAssignedToName(),
                    a.getSlaDueAt(),
                    breached,
                    a.getResolvedByUserId(),
                    a.getResolvedByName(),
                    a.getResolutionCode(),
                    a.getResolutionNote(),
                    a.getRtoAssessmentId(),
                    rtoScore,
                    rtoBand,
                    a.getNbieRecommendationId(),
                    nbiePrimary,
                    a.getSanitizedMetadata(),
                    a.getCreatedAt(),
                    a.getUpdatedAt(),
                    a.getResolvedAt());
        }).toList();
    }

    private static CallBusinessActionType mapActionType(OutcomeProposal p, OutcomeDecision d) {
        if (d.applied() || d.reason() == OutcomeDecision.Reason.EXPLICIT_CONFIRMATION) {
            return CallBusinessActionType.COD_CONFIRMATION;
        }
        return switch (d.reason()) {
            case CALLBACK_PREFERENCE -> CallBusinessActionType.CALLBACK_REQUEST;
            case CANCELLATION_NEEDS_ASSURANCE -> CallBusinessActionType.CANCELLATION_REQUEST;
            case DELIVERY_DISPUTE -> CallBusinessActionType.DELIVERY_DISPUTE;
            case ADDRESS_REVIEW -> CallBusinessActionType.ADDRESS_CHANGE_REQUEST;
            case OPT_OUT_REVIEW -> CallBusinessActionType.OPT_OUT;
            case WRONG_RECIPIENT -> CallBusinessActionType.WRONG_RECIPIENT;
            case SUPPORT_REQUEST -> CallBusinessActionType.HUMAN_ESCALATION;
            default -> d.decision() == OutcomeDecision.Category.REQUIRES_CLARIFICATION
                    ? CallBusinessActionType.CLARIFICATION_REQUIRED
                    : CallBusinessActionType.HUMAN_ESCALATION;
        };
    }

    private static int slaMinutesFor(CallBusinessActionType type) {
        return switch (type) {
            case CALLBACK_REQUEST, OPT_OUT, HUMAN_ESCALATION -> 30;
            default -> 60;
        };
    }

    private static CallbackPreference parseCallbackPref(String raw) {
        if (raw == null || raw.isBlank()) {
            return CallbackPreference.LATER;
        }
        try {
            return CallbackPreference.valueOf(raw.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException ignored) {
            return CallbackPreference.LATER;
        }
    }

    private void recordCallEvent(
            CallSession session,
            UUID attemptId,
            String eventType,
            String actor,
            String details,
            OffsetDateTime when) {
        eventRepository.save(new CallEvent(
                session.getMerchantId(),
                session.getId(),
                attemptId,
                null,
                eventType,
                actor != null ? actor : "OPERATOR",
                details,
                when));
    }

    private void recordAudit(
            TenantContext ctx,
            String action,
            UUID entityId,
            String summary,
            String clientIp) {
        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                action,
                "CALL_BUSINESS_ACTION",
                entityId.toString(),
                summary,
                clientIp));
    }
}
