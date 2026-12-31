package com.ordexa.calling.service;

import static com.ordexa.calling.dto.OutcomeDecision.Category.*;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.*;
import static com.ordexa.calling.dto.OutcomeDecision.of;
import static com.ordexa.calling.integration.HttpVoiceServiceCallingProvider.CODE;

import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.OutcomeProposal.ActionProposal;
import com.ordexa.calling.dto.OutcomeProposal.Intent;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextRequest;
import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.entity.CallAttemptStatus;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.entity.CallingConfiguration;
import com.ordexa.order.entity.FulfillmentStatus;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.entity.PaymentStatus;
import java.time.OffsetDateTime;
import java.util.Objects;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** Evaluated only against the locked dispatch and current tenant policy. */
@Component
public class CallingOutcomeAuthorization {
    private final CallingProperties settings;
    private final CallingIntentPolicy intent;
    private final boolean reviewOnlyMode;

    public CallingOutcomeAuthorization(CallingProperties settings, CallingIntentPolicy intent) {
        this(settings, intent, false);
    }

    @Autowired
    public CallingOutcomeAuthorization(
            CallingProperties settings,
            CallingIntentPolicy intent,
            @Value("${ordexa.calling.review-only-mode:false}") boolean reviewOnlyMode) {
        this.settings = settings;
        this.intent = intent;
        this.reviewOnlyMode = reviewOnlyMode;
    }

    public boolean matches(OutcomeProposal p, CallSession s, CallAttempt a) {
        return matchesEnvelope(
                legacy(p), p.callSessionId(), p.callAttemptId(), p.providerCallId(), p.roomName(),
                p.merchantId(), p.orderId(), p.provider(), p.providerAccount(), s, a);
    }

    public boolean matchesContextRequest(RecipientContextRequest r, CallSession s, CallAttempt a) {
        return r != null && matchesEnvelope(
                false, r.callSessionId(), r.callAttemptId(), r.providerCallId(), r.roomName(),
                r.merchantId(), r.orderId(), r.provider(), r.providerAccount(), s, a);
    }

    private boolean matchesEnvelope(
            boolean legacySchema, UUID callSessionId, UUID callAttemptId,
            String providerCallId, String roomName, UUID merchantId, UUID orderId,
            String provider, String providerAccount, CallSession s, CallAttempt a) {
        if (a == null || !s.getId().equals(callSessionId) || !a.getId().equals(callAttemptId)
                || !s.getId().equals(a.getCallSession().getId())
                || !s.getMerchantId().equals(a.getMerchantId())
                || providerCallId == null || providerCallId.isBlank()
                || !providerCallId.equals(a.getProviderCallId())
                || roomName == null || roomName.isBlank() || !roomName.equals(a.getRoomName())) {
            return false;
        }
        var order = s.getOrder();
        var customer = s.getCustomer();
        if (order == null || customer == null || !s.getMerchantId().equals(order.getMerchantId())
                || !s.getMerchantId().equals(customer.getMerchantId())
                || order.getCustomer() == null || !customer.getId().equals(order.getCustomer().getId())) return false;
        String configuredAccount = settings.providerAccount();
        String expectedAccount = (configuredAccount == null || configuredAccount.isBlank()) ? null : configuredAccount.trim();
        return legacySchema
                ? merchantId == null && orderId == null && provider == null && providerAccount == null
                : s.getMerchantId().equals(merchantId) && order.getId().equals(orderId)
                        && a.getProvider().equals(provider) && Objects.equals(expectedAccount, providerAccount);
    }

    public OutcomeDecision.Reason authorizeRecipientContext(
            RecipientContextRequest r, CallSession s, CallAttempt a, CallingConfiguration cfg,
            boolean attested, boolean optedOut, OffsetDateTime now) {
        OutcomeDecision precheck = checkLiveEligibility(
                new OutcomeProposal(r.requestId(), "CALL_PROGRESS", r.callSessionId(), r.callAttemptId(),
                        r.providerCallId(), r.roomName(), null, null, null, null, null, false, null,
                        r.transcriptTurns(), r.schemaVersion(), r.merchantId(), r.orderId(), r.provider(),
                        r.providerAccount(), r.executionMode(), r.occurredAt(), null, null),
                false, s, a, cfg, attested, optedOut, now);
        if (precheck != null) return precheck.reason();
        CallingIntentPolicy.RecipientCheck check = intent.verifyRecipientDialogue(
                r.transcriptTurns(), s.getCustomer().getFullName(), s.getOrder().getOrderNumber(),
                a.getLanguage(), a.getStartedAt(), r.occurredAt());
        return check.verified() ? EXPLICIT_CONFIRMATION : check.failureReason();
    }

    public OutcomeDecision decide(OutcomeProposal p, CallSession s, CallAttempt a, CallingConfiguration cfg,
                                  boolean attested, boolean optedOut, OffsetDateTime now) {
        boolean isLegacy = legacy(p);
        OutcomeDecision precheck = checkLiveEligibility(p, isLegacy, s, a, cfg, attested, optedOut, now);
        if (precheck != null) return precheck;
        if ("CALL_PROGRESS".equals(p.eventType()) && p.outcome() == null
                && p.callbackPreference() == null && p.actionProposal() == null
                && !Boolean.TRUE.equals(p.customerOptOut())) {
            return of(p, AUTHORIZED, PROGRESS);
        }
        if (!"CALL_COMPLETED".equals(p.eventType()) || p.outcome() == null
                || (p.callbackPreference() != null && p.outcome() != Intent.CALLBACK_REQUESTED)
                || !actionProposalConsistent(p)) {
            return of(p, REJECTED, INVALID_EVENT);
        }
        if (isLegacy) return of(p, REQUIRES_HUMAN_REVIEW, LEGACY_EVIDENCE);
        boolean autoConfirmAllowed = !reviewOnlyMode && cfg.isAutoConfirmOrderOnYes();
        return intent.evaluate(p, s.getCustomer().getFullName(), s.getOrder().getOrderNumber(),
                a.getLanguage(), a.getStartedAt(), autoConfirmAllowed);
    }

    private OutcomeDecision checkLiveEligibility(
            OutcomeProposal p, boolean isLegacy, CallSession s, CallAttempt a,
            CallingConfiguration cfg, boolean attested, boolean optedOut, OffsetDateTime now) {
        if (!isLegacy && !Integer.valueOf(2).equals(p.schemaVersion())) return of(p, REJECTED, UNSUPPORTED_SCHEMA);
        if (!CODE.equals(a.getProvider()) || !CODE.equals(settings.provider()) || a.getLiveOrderVersion() == null
                || !Objects.equals(isLegacy ? null : "LIVE", p.executionMode())) return of(p, REJECTED, NOT_LIVE);
        if (!isLegacy && !attested) return of(p, REJECTED, UNTRUSTED_CAPTURE);
        if (a.getAttemptNumber() != s.getAttemptCount() || a.getStatus() != CallAttemptStatus.IN_PROGRESS
                || a.getEndedAt() != null || a.getOutcome() != null || s.getStatus() != CallSessionStatus.IN_PROGRESS
                || s.isDoNotCallFurther()) return of(p, STALE_OR_CONFLICTING, ATTEMPT_CLOSED);
        var order = s.getOrder();
        if (order.getOrderStatus() != OrderStatus.CREATED || order.getVersion() != a.getLiveOrderVersion()
                || order.getPaymentMethod() != PaymentMethod.COD || order.getPaymentStatus() != PaymentStatus.PENDING
                || order.getFulfillmentStatus() != FulfillmentStatus.UNFULFILLED
                || !Objects.equals(s.getPhoneNumber(), CallingDndPolicy.normalizeToE164(s.getCustomer().getPhoneNumber()))) {
            return of(p, STALE_OR_CONFLICTING, ORDER_INELIGIBLE);
        }
        if (!settings.enabled() || cfg == null || !cfg.isEnabled() || !CODE.equals(cfg.getProvider()) || optedOut) {
            return of(p, REJECTED, POLICY_DISABLED);
        }
        if (!isLegacy && (p.occurredAt() == null || p.occurredAt().isBefore(a.getStartedAt())
                || p.occurredAt().isAfter(now.plusSeconds(5)) || p.occurredAt().isBefore(now.minusSeconds(60))
                || now.isAfter(a.getStartedAt().plusMinutes(5)))) return of(p, STALE_OR_CONFLICTING, STALE_EVENT);
        return null;
    }

    private static boolean actionProposalConsistent(OutcomeProposal p) {
        ActionProposal ap = p.actionProposal();
        if (ap == null) return true;
        boolean optOut = Boolean.TRUE.equals(p.customerOptOut());
        boolean apOptOut = Boolean.TRUE.equals(ap.optOutRequested());
        if (optOut != apOptOut) return false;
        OutcomeProposal.CallbackPreference expectedWindow =
                ap.actionType() == OutcomeProposal.ActionType.CALLBACK_REQUEST ? p.callbackPreference() : null;
        if (!Objects.equals(ap.requestedCallbackWindow(), expectedWindow)) return false;
        if (optOut) {
            return ap.actionType() == OutcomeProposal.ActionType.OPT_OUT
                    && (p.outcome() == Intent.HUMAN_ESCALATION || p.outcome() == Intent.REJECTED);
        }
        return switch (ap.actionType()) {
            case COD_CONFIRMATION -> p.outcome() == Intent.CONFIRMED;
            case CANCELLATION_REQUEST -> p.outcome() == Intent.CANCELLATION_REQUESTED || p.outcome() == Intent.REJECTED;
            case CALLBACK_REQUEST -> p.outcome() == Intent.CALLBACK_REQUESTED;
            case ADDRESS_CHANGE_REQUEST -> p.outcome() == Intent.ADDRESS_CHANGE_REQUESTED;
            case WRONG_RECIPIENT -> p.outcome() == Intent.WRONG_RECIPIENT;
            case HUMAN_ASSISTANCE -> p.outcome() == Intent.HUMAN_ESCALATION;
            case UNCERTAIN_OUTCOME -> p.outcome() == Intent.UNCERTAIN;
            case OPT_OUT -> false;
        };
    }

    private static boolean legacy(OutcomeProposal p) {
        return p.schemaVersion() == null || p.schemaVersion() == 1;
    }
}
