package com.ordexa.calling.service;

import static com.ordexa.calling.dto.OutcomeDecision.Reason.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.dto.OutcomeDecision.Reason;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.entity.*;
import com.ordexa.customer.entity.Customer;
import com.ordexa.order.entity.*;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class CallingOutcomeAuthorizationTest {
    private final UUID merchant = UUID.randomUUID();
    private final OffsetDateTime now = OffsetDateTime.now();
    private final CallingConfiguration config = new CallingConfiguration(merchant, "VOICE_SERVICE");
    private final Customer buyer = mock(Customer.class);
    private final Order order = mock(Order.class);
    private final CallSession session = new CallSession(null, merchant, order, buyer, "fixture", "+919811001101",
            "en-IN", CallSessionStatus.IN_PROGRESS, 3, 0, "LOW", null);
    private final CallAttempt attempt = new CallAttempt(null, merchant, session, 1, "test", "VOICE_SERVICE",
            "voice-1", "room", CallAttemptStatus.IN_PROGRESS, "en-IN", now.minusSeconds(90));
    private final OutcomeProposal proposal = mock(OutcomeProposal.class);
    private final CallingProperties settings = mock(CallingProperties.class);
    private final CallingOutcomeAuthorization auth = new CallingOutcomeAuthorization(settings, new CallingIntentPolicy());

    @BeforeEach
    void setUp() {
        when(settings.enabled()).thenReturn(true);
        when(settings.provider()).thenReturn("VOICE_SERVICE");
        when(buyer.getId()).thenReturn(UUID.randomUUID());
        when(buyer.getPhoneNumber()).thenReturn("9811001101");
        when(buyer.getMerchantId()).thenReturn(merchant);
        when(order.getId()).thenReturn(UUID.randomUUID());
        when(order.getMerchantId()).thenReturn(merchant);
        when(order.getOrderStatus()).thenReturn(OrderStatus.CREATED);
        when(order.getPaymentMethod()).thenReturn(PaymentMethod.COD);
        when(order.getPaymentStatus()).thenReturn(PaymentStatus.PENDING);
        when(order.getFulfillmentStatus()).thenReturn(FulfillmentStatus.UNFULFILLED);
        when(order.getCustomer()).thenReturn(buyer);
        when(proposal.callAttemptId()).thenReturn(attempt.getId());
        when(proposal.callSessionId()).thenReturn(session.getId());
        when(proposal.schemaVersion()).thenReturn(2);
        when(proposal.merchantId()).thenReturn(merchant);
        UUID orderId = order.getId();
        when(proposal.orderId()).thenReturn(orderId);
        when(proposal.provider()).thenReturn("VOICE_SERVICE");
        when(proposal.providerCallId()).thenReturn("voice-1");
        when(proposal.roomName()).thenReturn("room");
        when(proposal.executionMode()).thenReturn("LIVE");
        when(proposal.occurredAt()).thenReturn(now);
        when(proposal.eventType()).thenReturn("CALL_COMPLETED");
        when(proposal.outcome()).thenReturn(OutcomeProposal.Intent.CONFIRMED);
        session.setAttemptCount(1);
        attempt.bindLiveOrderVersion(0);
    }

    private Reason decision() {
        return auth.decide(proposal, session, attempt, config, true, false, now).reason();
    }

    @Test
    void providerAndTenantPolicy() {
        assertThat(decision()).isEqualTo(NO_DIALOGUE);
        assertThat(auth.decide(proposal, session, attempt, null, true, false, now).reason()).isEqualTo(POLICY_DISABLED);
        assertThat(auth.decide(proposal, session, attempt, config, true, true, now).reason()).isEqualTo(POLICY_DISABLED);
        config.setProvider("SANDBOX");
        assertThat(decision()).isEqualTo(POLICY_DISABLED);
        config.setEnabled(false);
        assertThat(decision()).isEqualTo(POLICY_DISABLED);
        when(settings.enabled()).thenReturn(false);
        assertThat(decision()).isEqualTo(POLICY_DISABLED);
        when(settings.provider()).thenReturn("SANDBOX");
        assertThat(decision()).isEqualTo(NOT_LIVE);
    }

    @Test
    void staleOrIneligible() {
        when(proposal.outcome()).thenReturn(null);
        assertThat(decision()).isEqualTo(INVALID_EVENT);
        when(proposal.occurredAt()).thenReturn(now.minusSeconds(70));
        assertThat(decision()).isEqualTo(STALE_EVENT);
        when(proposal.occurredAt()).thenReturn(null);
        assertThat(decision()).isEqualTo(STALE_EVENT);
        when(buyer.getPhoneNumber()).thenReturn("9811001111");
        assertThat(decision()).isEqualTo(ORDER_INELIGIBLE);
        when(order.getFulfillmentStatus()).thenReturn(FulfillmentStatus.FULFILLED);
        assertThat(decision()).isEqualTo(ORDER_INELIGIBLE);
        when(order.getPaymentStatus()).thenReturn(PaymentStatus.PAID);
        assertThat(decision()).isEqualTo(ORDER_INELIGIBLE);
        when(order.getPaymentMethod()).thenReturn(PaymentMethod.PREPAID);
        assertThat(decision()).isEqualTo(ORDER_INELIGIBLE);
        for (OrderStatus status : OrderStatus.values()) {
            if (status == OrderStatus.CREATED) continue;
            when(order.getOrderStatus()).thenReturn(status);
            assertThat(decision()).isEqualTo(ORDER_INELIGIBLE);
        }
        session.setDoNotCallFurther(true);
        assertThat(decision()).isEqualTo(ATTEMPT_CLOSED);
        session.setStatus(CallSessionStatus.STOPPED);
        assertThat(decision()).isEqualTo(ATTEMPT_CLOSED);
        attempt.setOutcome(CallOutcome.CONFIRMED);
        assertThat(decision()).isEqualTo(ATTEMPT_CLOSED);
        attempt.setEndedAt(now);
        assertThat(decision()).isEqualTo(ATTEMPT_CLOSED);
    }

    @Test
    void contradictoryLegacyFieldsAndExpiredAttempts() {
        when(proposal.occurredAt()).thenReturn(now.plusMinutes(5));
        assertThat(auth.decide(proposal, session, attempt, config, true, false, now.plusMinutes(5)).reason())
                .isEqualTo(STALE_EVENT);
        when(proposal.schemaVersion()).thenReturn(1);
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.merchantId()).thenReturn(null);
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.orderId()).thenReturn(null);
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.provider()).thenReturn(null);
        assertThat(auth.matches(proposal, session, attempt)).isTrue();
        when(order.getCustomer()).thenReturn(null);
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.callAttemptId()).thenReturn(UUID.randomUUID());
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.callSessionId()).thenReturn(UUID.randomUUID());
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
    }

    @Test
    void missingOrUnrelatedRecordsAndIdentifiers() {
        assertThat(auth.matches(proposal, session, attempt)).isTrue();
        var partial = mock(CallSession.class);
        UUID sid = session.getId();
        when(partial.getId()).thenReturn(sid);
        when(partial.getMerchantId()).thenReturn(merchant);
        assertThat(auth.matches(proposal, partial, attempt)).isFalse();
        when(partial.getOrder()).thenReturn(order);
        assertThat(auth.matches(proposal, partial, attempt)).isFalse();
        when(order.getCustomer()).thenReturn(mock(Customer.class));
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(buyer.getMerchantId()).thenReturn(UUID.randomUUID());
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(order.getMerchantId()).thenReturn(UUID.randomUUID());
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.roomName()).thenReturn(" ");
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.roomName()).thenReturn(null);
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.providerCallId()).thenReturn("");
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.providerCallId()).thenReturn(null);
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(partial.getMerchantId()).thenReturn(UUID.randomUUID());
        assertThat(auth.matches(proposal, partial, attempt)).isFalse();
    }

    @Test
    void providerAccountBindingAndProgressGuards() {
        when(settings.providerAccount()).thenReturn("vobiz-in");
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.providerAccount()).thenReturn("twilio-us");
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.providerAccount()).thenReturn("vobiz-in");
        assertThat(auth.matches(proposal, session, attempt)).isTrue();

        when(settings.providerAccount()).thenReturn("   ");
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.providerAccount()).thenReturn(null);
        assertThat(auth.matches(proposal, session, attempt)).isTrue();

        when(proposal.schemaVersion()).thenReturn(1);
        when(proposal.merchantId()).thenReturn(null);
        when(proposal.orderId()).thenReturn(null);
        when(proposal.provider()).thenReturn(null);
        when(proposal.providerAccount()).thenReturn("vobiz-in");
        assertThat(auth.matches(proposal, session, attempt)).isFalse();
        when(proposal.providerAccount()).thenReturn(null);
        assertThat(auth.matches(proposal, session, attempt)).isTrue();

        // CALL_PROGRESS cannot smuggle callbackPreference or customerOptOut
        when(proposal.schemaVersion()).thenReturn(2);
        when(proposal.merchantId()).thenReturn(merchant);
        UUID oid = order.getId();
        when(proposal.orderId()).thenReturn(oid);
        when(proposal.provider()).thenReturn("VOICE_SERVICE");
        when(proposal.eventType()).thenReturn("CALL_PROGRESS");
        when(proposal.outcome()).thenReturn(null);
        assertThat(decision()).isEqualTo(PROGRESS);
        when(proposal.callbackPreference()).thenReturn(OutcomeProposal.CallbackPreference.EVENING);
        assertThat(decision()).isEqualTo(INVALID_EVENT);
        when(proposal.callbackPreference()).thenReturn(null);
        when(proposal.customerOptOut()).thenReturn(true);
        assertThat(decision()).isEqualTo(INVALID_EVENT);
    }

    @Test
    void typedActionProposalConsistencyAndRecipientContextAuthorization() {
        // 1. Valid typed ActionProposal for each ActionType passes consistency check
        for (var validCase : java.util.List.of(
                java.util.Map.entry(OutcomeProposal.Intent.CONFIRMED,
                        new OutcomeProposal.ActionProposal(OutcomeProposal.ActionType.COD_CONFIRMATION, "AWAITING_DECISION", "FAST_PATH", null, null, 0, 1)),
                java.util.Map.entry(OutcomeProposal.Intent.CANCELLATION_REQUESTED,
                        new OutcomeProposal.ActionProposal(OutcomeProposal.ActionType.CANCELLATION_REQUEST, "AWAITING_DECISION", "FAST_PATH", null, false, 0, 0)),
                java.util.Map.entry(OutcomeProposal.Intent.CALLBACK_REQUESTED,
                        new OutcomeProposal.ActionProposal(OutcomeProposal.ActionType.CALLBACK_REQUEST, "CALLBACK_REQUEST", "FAST_PATH", OutcomeProposal.CallbackPreference.EVENING, false, 0, 0)),
                java.util.Map.entry(OutcomeProposal.Intent.ADDRESS_CHANGE_REQUESTED,
                        new OutcomeProposal.ActionProposal(OutcomeProposal.ActionType.ADDRESS_CHANGE_REQUEST, "ADDRESS_CHANGE_REQUEST", "FAST_PATH", null, false, 0, 0)),
                java.util.Map.entry(OutcomeProposal.Intent.WRONG_RECIPIENT,
                        new OutcomeProposal.ActionProposal(OutcomeProposal.ActionType.WRONG_RECIPIENT, "RECIPIENT_VERIFICATION", "FAST_PATH", null, false, 0, 0)),
                java.util.Map.entry(OutcomeProposal.Intent.HUMAN_ESCALATION,
                        new OutcomeProposal.ActionProposal(OutcomeProposal.ActionType.HUMAN_ASSISTANCE, "HUMAN_ASSISTANCE", "FAST_PATH", null, false, 0, 0)),
                java.util.Map.entry(OutcomeProposal.Intent.UNCERTAIN,
                        new OutcomeProposal.ActionProposal(OutcomeProposal.ActionType.UNCERTAIN_OUTCOME, "CLARIFICATION", "WATCHDOG", null, false, 2, 0)))) {
            when(proposal.outcome()).thenReturn(validCase.getKey());
            when(proposal.customerOptOut()).thenReturn(false);
            when(proposal.callbackPreference()).thenReturn(
                    validCase.getKey() == OutcomeProposal.Intent.CALLBACK_REQUESTED ? OutcomeProposal.CallbackPreference.EVENING : null);
            when(proposal.actionProposal()).thenReturn(validCase.getValue());
            assertThat(decision()).isNotEqualTo(INVALID_EVENT);
        }

        // OPT_OUT requires customerOptOut=true & optOutRequested=true
        when(proposal.outcome()).thenReturn(OutcomeProposal.Intent.HUMAN_ESCALATION);
        when(proposal.callbackPreference()).thenReturn(null);
        when(proposal.customerOptOut()).thenReturn(true);
        when(proposal.actionProposal()).thenReturn(new OutcomeProposal.ActionProposal(
                OutcomeProposal.ActionType.OPT_OUT, "HUMAN_ASSISTANCE", "FAST_PATH", null, true, 0, 0));
        assertThat(decision()).isEqualTo(OPT_OUT_REVIEW);

        // Mismatched ActionProposal fails closed with INVALID_EVENT
        when(proposal.customerOptOut()).thenReturn(false);
        when(proposal.outcome()).thenReturn(OutcomeProposal.Intent.CANCELLATION_REQUESTED);
        when(proposal.actionProposal()).thenReturn(new OutcomeProposal.ActionProposal(
                OutcomeProposal.ActionType.COD_CONFIRMATION, "AWAITING_DECISION", "FAST_PATH", null, false, 0, 0));
        assertThat(decision()).isEqualTo(INVALID_EVENT);

        when(proposal.outcome()).thenReturn(OutcomeProposal.Intent.HUMAN_ESCALATION);
        when(proposal.customerOptOut()).thenReturn(true);
        when(proposal.actionProposal()).thenReturn(new OutcomeProposal.ActionProposal(
                OutcomeProposal.ActionType.HUMAN_ASSISTANCE, "HUMAN_ASSISTANCE", "FAST_PATH", null, false, 0, 0));
        assertThat(decision()).isEqualTo(INVALID_EVENT);

        // Additional negative branches across ActionType mismatches, OPT_OUT with REJECTED, and unexpected callback window
        when(proposal.outcome()).thenReturn(OutcomeProposal.Intent.REJECTED);
        when(proposal.customerOptOut()).thenReturn(true);
        when(proposal.actionProposal()).thenReturn(new OutcomeProposal.ActionProposal(
                OutcomeProposal.ActionType.OPT_OUT, "HUMAN_ASSISTANCE", "FAST_PATH", null, true, 0, 0));
        assertThat(decision()).isEqualTo(OPT_OUT_REVIEW);

        when(proposal.outcome()).thenReturn(OutcomeProposal.Intent.CONFIRMED);
        when(proposal.customerOptOut()).thenReturn(true);
        when(proposal.actionProposal()).thenReturn(new OutcomeProposal.ActionProposal(
                OutcomeProposal.ActionType.OPT_OUT, "AWAITING_DECISION", "FAST_PATH", null, true, 0, 0));
        assertThat(decision()).isEqualTo(INVALID_EVENT);

        when(proposal.customerOptOut()).thenReturn(false);
        when(proposal.outcome()).thenReturn(OutcomeProposal.Intent.CONFIRMED);
        when(proposal.actionProposal()).thenReturn(new OutcomeProposal.ActionProposal(
                OutcomeProposal.ActionType.COD_CONFIRMATION, "AWAITING_DECISION", "FAST_PATH", OutcomeProposal.CallbackPreference.LATER, false, 0, 0));
        assertThat(decision()).isEqualTo(INVALID_EVENT);

        when(proposal.outcome()).thenReturn(OutcomeProposal.Intent.REJECTED);
        when(proposal.actionProposal()).thenReturn(new OutcomeProposal.ActionProposal(
                OutcomeProposal.ActionType.CANCELLATION_REQUEST, "AWAITING_DECISION", "FAST_PATH", null, false, 0, 0));
        assertThat(decision()).isNotEqualTo(INVALID_EVENT);

        for (var mismatchType : java.util.List.of(
                OutcomeProposal.ActionType.CANCELLATION_REQUEST,
                OutcomeProposal.ActionType.CALLBACK_REQUEST,
                OutcomeProposal.ActionType.ADDRESS_CHANGE_REQUEST,
                OutcomeProposal.ActionType.WRONG_RECIPIENT,
                OutcomeProposal.ActionType.HUMAN_ASSISTANCE,
                OutcomeProposal.ActionType.UNCERTAIN_OUTCOME,
                OutcomeProposal.ActionType.OPT_OUT)) {
            when(proposal.outcome()).thenReturn(OutcomeProposal.Intent.CONFIRMED);
            when(proposal.customerOptOut()).thenReturn(false);
            when(proposal.callbackPreference()).thenReturn(null);
            when(proposal.actionProposal()).thenReturn(new OutcomeProposal.ActionProposal(
                    mismatchType, "AWAITING_DECISION", "FAST_PATH", null, false, 0, 0));
            assertThat(decision()).isEqualTo(INVALID_EVENT);
        }

        // CALL_PROGRESS with non-null actionProposal rejected
        when(proposal.eventType()).thenReturn("CALL_PROGRESS");
        when(proposal.outcome()).thenReturn(null);
        when(proposal.actionProposal()).thenReturn(new OutcomeProposal.ActionProposal(
                OutcomeProposal.ActionType.UNCERTAIN_OUTCOME, "CLARIFICATION", "FAST_PATH", null, false, 0, 0));
        assertThat(decision()).isEqualTo(INVALID_EVENT);
        when(proposal.eventType()).thenReturn("CALL_COMPLETED");

        // 2. matchesContextRequest & authorizeRecipientContext checks
        when(buyer.getFullName()).thenReturn("Test Buyer");
        when(order.getOrderNumber()).thenReturn("REF-1001");
        var validTurns = java.util.List.of(
                new OutcomeProposal.Turn(0, "AGENT", CallingIntentPolicy.CONCISE_GREETING.get("en-IN"), "en-IN", null, now.minusSeconds(10)),
                new OutcomeProposal.Turn(1, "CUSTOMER", "Test Buyer REF-1001", "en-IN", java.math.BigDecimal.ONE, now.minusSeconds(5)));
        var ctxReq = new com.ordexa.calling.dto.RecipientContextDtos.RecipientContextRequest(
                "req-1", 2, merchant, order.getId(), session.getId(), attempt.getId(),
                "VOICE_SERVICE", null, "LIVE", "voice-1", "room", now, validTurns);

        assertThat(auth.matchesContextRequest(null, session, attempt)).isFalse();
        assertThat(auth.matchesContextRequest(ctxReq, session, null)).isFalse();
        assertThat(auth.matchesContextRequest(ctxReq, session, attempt)).isTrue();
        assertThat(auth.authorizeRecipientContext(ctxReq, session, attempt, config, true, false, now))
                .isEqualTo(EXPLICIT_CONFIRMATION);
        assertThat(auth.authorizeRecipientContext(ctxReq, session, attempt, config, false, false, now))
                .isEqualTo(UNTRUSTED_CAPTURE);
        assertThat(auth.authorizeRecipientContext(ctxReq, session, attempt, config, true, true, now))
                .isEqualTo(POLICY_DISABLED);
        assertThat(auth.authorizeRecipientContext(
                new com.ordexa.calling.dto.RecipientContextDtos.RecipientContextRequest(
                        "req-2", 99, merchant, order.getId(), session.getId(), attempt.getId(),
                        "VOICE_SERVICE", null, "LIVE", "voice-1", "room", now, validTurns),
                session, attempt, config, true, false, now)).isEqualTo(UNSUPPORTED_SCHEMA);
    }
}
