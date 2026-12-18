package com.ordexa.calling.service;

import static com.ordexa.calling.dto.OutcomeDecision.Category.*;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.*;
import static com.ordexa.calling.dto.OutcomeDecision.of;
import static com.ordexa.calling.integration.HttpVoiceServiceCallingProvider.CODE;

import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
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
import org.springframework.stereotype.Component;

/** Evaluated only against the locked dispatch and current tenant policy. */
@Component
public class CallingOutcomeAuthorization {
    private final CallingProperties settings;
    private final CallingIntentPolicy intent;

    public CallingOutcomeAuthorization(CallingProperties settings, CallingIntentPolicy intent) {
        this.settings = settings;
        this.intent = intent;
    }

    public boolean matches(OutcomeProposal p, CallSession s, CallAttempt a) {
        if (a == null || !s.getId().equals(p.callSessionId()) || !a.getId().equals(p.callAttemptId())
                || !s.getId().equals(a.getCallSession().getId())
                || !s.getMerchantId().equals(a.getMerchantId())
                || p.providerCallId() == null || p.providerCallId().isBlank()
                || !p.providerCallId().equals(a.getProviderCallId())
                || p.roomName() == null || p.roomName().isBlank() || !p.roomName().equals(a.getRoomName())) {
            return false;
        }
        var order = s.getOrder();
        var customer = s.getCustomer();
        if (order == null || customer == null || !s.getMerchantId().equals(order.getMerchantId())
                || !s.getMerchantId().equals(customer.getMerchantId())
                || order.getCustomer() == null || !customer.getId().equals(order.getCustomer().getId())) return false;
        String configuredAccount = settings.providerAccount();
        String expectedAccount = (configuredAccount == null || configuredAccount.isBlank()) ? null : configuredAccount.trim();
        return legacy(p)
                ? p.merchantId() == null && p.orderId() == null && p.provider() == null && p.providerAccount() == null
                : s.getMerchantId().equals(p.merchantId()) && order.getId().equals(p.orderId())
                        && a.getProvider().equals(p.provider()) && Objects.equals(expectedAccount, p.providerAccount());
    }

    public OutcomeDecision decide(OutcomeProposal p, CallSession s, CallAttempt a, CallingConfiguration cfg,
                                  boolean attested, boolean optedOut, OffsetDateTime now) {
        if (!legacy(p) && !Integer.valueOf(2).equals(p.schemaVersion())) return of(p, REJECTED, UNSUPPORTED_SCHEMA);
        if (!CODE.equals(a.getProvider()) || !CODE.equals(settings.provider()) || a.getLiveOrderVersion() == null
                || !Objects.equals(legacy(p) ? null : "LIVE", p.executionMode())) return of(p, REJECTED, NOT_LIVE);
        if (!legacy(p) && !attested) return of(p, REJECTED, UNTRUSTED_CAPTURE);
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
        if (!legacy(p) && (p.occurredAt() == null || p.occurredAt().isBefore(a.getStartedAt())
                || p.occurredAt().isAfter(now.plusSeconds(5)) || p.occurredAt().isBefore(now.minusSeconds(60))
                || now.isAfter(a.getStartedAt().plusMinutes(5)))) return of(p, STALE_OR_CONFLICTING, STALE_EVENT);
        if ("CALL_PROGRESS".equals(p.eventType()) && p.outcome() == null
                && p.callbackPreference() == null && !Boolean.TRUE.equals(p.customerOptOut())) {
            return of(p, AUTHORIZED, PROGRESS);
        }
        if (!"CALL_COMPLETED".equals(p.eventType()) || p.outcome() == null
                || (p.callbackPreference() != null && p.outcome() != OutcomeProposal.Intent.CALLBACK_REQUESTED)) {
            return of(p, REJECTED, INVALID_EVENT);
        }
        if (legacy(p)) return of(p, REQUIRES_HUMAN_REVIEW, LEGACY_EVIDENCE);
        return intent.evaluate(p, s.getCustomer().getFullName(), order.getOrderNumber(),
                a.getLanguage(), a.getStartedAt(), cfg.isAutoConfirmOrderOnYes());
    }

    private static boolean legacy(OutcomeProposal p) {
        return p.schemaVersion() == null || p.schemaVersion() == 1;
    }
}
