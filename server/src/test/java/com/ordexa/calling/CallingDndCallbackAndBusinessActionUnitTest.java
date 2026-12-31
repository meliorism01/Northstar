package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.ordexa.calling.dto.OutcomeProposal.CallbackPreference;
import com.ordexa.calling.entity.CallBusinessAction;
import com.ordexa.calling.entity.CallBusinessActionStatus;
import com.ordexa.calling.entity.CallBusinessActionType;
import com.ordexa.calling.entity.CallOutcome;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.entity.OptOutScope;
import com.ordexa.calling.service.CallingDndPolicy;
import com.ordexa.customer.entity.Customer;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.entity.PaymentStatus;
import com.ordexa.risk.RtoRiskAssessmentDto;
import com.ordexa.risk.RtoRiskScoringService;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class CallingDndCallbackAndBusinessActionUnitTest {

    private static final ZoneId IST = ZoneId.of("Asia/Kolkata");
    private static final ZoneId DUBAI = ZoneId.of("Asia/Dubai");
    private static final ZoneId NEW_YORK = ZoneId.of("America/New_York");

    @Test
    void resolveCallbackSlotHonorsWindowsMerchantTimezonesMidnightBoundariesAndValidation() {
        // 05:00 UTC = 10:30 IST (after 09:30 MORNING slot, before 14:00 AFTERNOON & 18:00 EVENING)
        OffsetDateTime midMorningUtc = OffsetDateTime.of(2026, 12, 19, 5, 0, 0, 0, ZoneOffset.UTC);

        ZonedDateTime morningSlot = CallingDndPolicy.resolveCallbackSlot(
                midMorningUtc, CallbackPreference.MORNING, null, 30, 21, 9, 5).atZoneSameInstant(IST);
        assertThat(morningSlot.getDayOfMonth()).isEqualTo(20);
        assertThat(morningSlot.getHour()).isEqualTo(9);
        assertThat(morningSlot.getMinute()).isEqualTo(30);

        // Early morning 02:30 UTC = 08:00 IST -> MORNING schedules same-day 09:45 when dndResumeMinute=45
        OffsetDateTime earlyMorningUtc = OffsetDateTime.of(2026, 12, 19, 2, 30, 0, 0, ZoneOffset.UTC);
        ZonedDateTime sameDayMorning = CallingDndPolicy.resolveCallbackSlot(
                earlyMorningUtc, IST, CallbackPreference.MORNING, null, 30, 21, 9, 45).atZoneSameInstant(IST);
        assertThat(sameDayMorning.getDayOfMonth()).isEqualTo(19);
        assertThat(sameDayMorning.getHour()).isEqualTo(9);
        assertThat(sameDayMorning.getMinute()).isEqualTo(45);

        ZonedDateTime afternoonSlot = CallingDndPolicy.resolveCallbackSlot(
                midMorningUtc, CallbackPreference.AFTERNOON, null, 30, 21, 9, 5).atZoneSameInstant(IST);
        assertThat(afternoonSlot.getDayOfMonth()).isEqualTo(19);
        assertThat(afternoonSlot.getHour()).isEqualTo(14);

        ZonedDateTime eveningSlot = CallingDndPolicy.resolveCallbackSlot(
                midMorningUtc, CallbackPreference.EVENING, null, 30, 21, 9, 5).atZoneSameInstant(IST);
        assertThat(eveningSlot.getDayOfMonth()).isEqualTo(19);
        assertThat(eveningSlot.getHour()).isEqualTo(18);

        ZonedDateTime laterSlot = CallingDndPolicy.resolveCallbackSlot(
                midMorningUtc, CallbackPreference.LATER, null, 45, 21, 9, 5).atZoneSameInstant(IST);
        assertThat(laterSlot).isEqualTo(midMorningUtc.plusMinutes(45).atZoneSameInstant(IST));

        // 15:10 UTC = 20:40 IST -> LATER (+30m = 21:10 IST) rolls to next morning 09:05 IST
        OffsetDateTime lateEveningUtc = OffsetDateTime.of(2026, 12, 19, 15, 10, 0, 0, ZoneOffset.UTC);
        ZonedDateTime rolledLater = CallingDndPolicy.resolveCallbackSlot(
                lateEveningUtc, null, null, 30, 21, 9, 5).atZoneSameInstant(IST);
        assertThat(rolledLater.getDayOfMonth()).isEqualTo(20);
        assertThat(rolledLater.getHour()).isEqualTo(9);
        assertThat(rolledLater.getMinute()).isEqualTo(5);

        ZonedDateTime rolledAfternoon = CallingDndPolicy.resolveCallbackSlot(
                lateEveningUtc, CallbackPreference.AFTERNOON, null, 30, 21, 9, 5).atZoneSameInstant(IST);
        assertThat(rolledAfternoon.getDayOfMonth()).isEqualTo(20);
        assertThat(rolledAfternoon.getHour()).isEqualTo(14);

        ZonedDateTime rolledEvening = CallingDndPolicy.resolveCallbackSlot(
                lateEveningUtc, CallbackPreference.EVENING, null, 30, 21, 9, 5).atZoneSameInstant(IST);
        assertThat(rolledEvening.getDayOfMonth()).isEqualTo(20);
        assertThat(rolledEvening.getHour()).isEqualTo(18);

        // Explicit timestamp inside DND window is adjusted to 09:05 IST
        OffsetDateTime explicitNight = OffsetDateTime.of(2026, 12, 19, 17, 0, 0, 0, ZoneOffset.UTC);
        ZonedDateTime adjustedExplicit = CallingDndPolicy.resolveCallbackSlot(
                midMorningUtc, CallbackPreference.EVENING, explicitNight, 30, 21, 9, 5).atZoneSameInstant(IST);
        assertThat(adjustedExplicit.getDayOfMonth()).isEqualTo(20);
        assertThat(adjustedExplicit.getHour()).isEqualTo(9);
        assertThat(adjustedExplicit.getMinute()).isEqualTo(5);

        // Explicit timestamp slightly before `now` clamps safely to `now + 1m`
        ZonedDateTime clampedPast = CallingDndPolicy.resolveCallbackSlot(
                midMorningUtc, CallbackPreference.LATER, midMorningUtc.minusMinutes(2), 30, 21, 9, 5)
                .atZoneSameInstant(IST);
        assertThat(clampedPast).isEqualTo(midMorningUtc.plusMinutes(1).atZoneSameInstant(IST));

        // Midnight-start same-day window (00:00 -> 09:05 IST) MUST NOT lock out afternoon calls!
        OffsetDateTime midnightIstUtc = OffsetDateTime.of(2026, 12, 18, 18, 30, 0, 0, ZoneOffset.UTC); // 00:00 IST Dec 19
        assertThat(CallingDndPolicy.isInDndWindow(midnightIstUtc, IST, 0, 9, 5)).isTrue();
        assertThat(CallingDndPolicy.isInDndWindow(midMorningUtc, IST, 0, 9, 5)).isFalse();
        ZonedDateTime midnightAdjusted = CallingDndPolicy.adjustForDnd(midnightIstUtc, IST, 0, 9, 5).atZoneSameInstant(IST);
        assertThat(midnightAdjusted.getDayOfMonth()).isEqualTo(19);
        assertThat(midnightAdjusted.getHour()).isEqualTo(9);
        assertThat(midnightAdjusted.getMinute()).isEqualTo(5);

        // Same-day midday quiet window (13:00 -> 15:00)
        OffsetDateTime lunchIstUtc = OffsetDateTime.of(2026, 12, 19, 8, 0, 0, 0, ZoneOffset.UTC); // 13:30 IST
        assertThat(CallingDndPolicy.isInDndWindow(lunchIstUtc, IST, 13, 15, 0)).isTrue();
        assertThat(CallingDndPolicy.isInDndWindow(midMorningUtc, IST, 13, 15, 0)).isFalse();
        assertThat(CallingDndPolicy.adjustForDnd(lunchIstUtc, IST, 13, 15, 0).atZoneSameInstant(IST).getHour())
                .isEqualTo(15);
        assertThat(CallingDndPolicy.resolveCallbackSlot(
                midMorningUtc, IST, CallbackPreference.EVENING, null, 30, 13, 15, 0)
                .atZoneSameInstant(IST).getHour()).isEqualTo(18);
        assertThat(CallingDndPolicy.resolveCallbackSlot(
                earlyMorningUtc, IST, CallbackPreference.MORNING, null, 30, 13, 15, 0)
                .atZoneSameInstant(IST).getHour()).isEqualTo(9);

        // Midnight-end overnight window (22:00 -> 00:00)
        OffsetDateTime late2230Ist = OffsetDateTime.of(2026, 12, 19, 17, 0, 0, 0, ZoneOffset.UTC); // 22:30 IST
        assertThat(CallingDndPolicy.isInDndWindow(late2230Ist, IST, 22, 0, 0)).isTrue();
        assertThat(CallingDndPolicy.isInDndWindow(midnightIstUtc, IST, 22, 0, 0)).isFalse();

        // Degenerate equal-hour window (09:00 == 09:00 with resumeMinute=0 vs resumeMinute=15)
        OffsetDateTime nineZeroFiveIst = OffsetDateTime.of(2026, 12, 19, 3, 35, 0, 0, ZoneOffset.UTC); // 09:05 IST
        assertThat(CallingDndPolicy.isInDndWindow(nineZeroFiveIst, IST, 9, 9, 0)).isFalse();
        assertThat(CallingDndPolicy.isInDndWindow(nineZeroFiveIst, IST, 9, 9, 15)).isTrue();
        assertThat(CallingDndPolicy.isInDndWindow(midMorningUtc, null, 21, 9, 5)).isFalse();
        assertThat(CallingDndPolicy.adjustForDnd(lateEveningUtc.plusHours(1), null, 21, 9, 5)).isNotNull();

        // Merchant timezone awareness (Asia/Dubai vs America/New_York)
        // 16:30 UTC = 22:00 IST (in DND), 20:30 Dubai (open!), 11:30 New York (open!)
        OffsetDateTime utc1630 = OffsetDateTime.of(2026, 12, 19, 16, 30, 0, 0, ZoneOffset.UTC);
        assertThat(CallingDndPolicy.isInDndWindow(utc1630, IST, 21, 9, 5)).isTrue();
        assertThat(CallingDndPolicy.isInDndWindow(utc1630, DUBAI, 21, 9, 5)).isFalse();
        assertThat(CallingDndPolicy.isInDndWindow(utc1630, NEW_YORK, 21, 9, 5)).isFalse();

        assertThat(CallingDndPolicy.validateZoneId("Asia/Dubai")).isEqualTo(DUBAI);
        assertThat(CallingDndPolicy.resolveZoneOrDefault(null)).isEqualTo(IST);
        assertThat(CallingDndPolicy.resolveZoneOrDefault("   ")).isEqualTo(IST);
        assertThat(CallingDndPolicy.resolveZoneOrDefault("Invalid/Zone")).isEqualTo(IST);
        assertThat(CallingDndPolicy.resolveZoneOrDefault("America/New_York")).isEqualTo(NEW_YORK);

        assertThatThrownBy(() -> CallingDndPolicy.validateZoneId(null)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> CallingDndPolicy.validateZoneId("  ")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> CallingDndPolicy.validateZoneId("Not/AZone")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> CallingDndPolicy.validateWindowBounds(-1, 9, 5)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> CallingDndPolicy.validateWindowBounds(24, 9, 5)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> CallingDndPolicy.validateWindowBounds(21, -1, 5)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> CallingDndPolicy.validateWindowBounds(21, 24, 5)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> CallingDndPolicy.validateWindowBounds(21, 9, -1)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> CallingDndPolicy.validateWindowBounds(21, 9, 60)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void phoneNormalizationAndMaskingCoverIndianInternationalAndInvalidFormats() {
        assertThat(CallingDndPolicy.normalizeToE164(null)).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("   ")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("+91 98765-43210")).isEqualTo("+919876543210");
        assertThat(CallingDndPolicy.normalizeToE164("+915876543210")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("+14155552671")).isEqualTo("+14155552671");
        assertThat(CallingDndPolicy.normalizeToE164("+012345678")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("09876543210")).isEqualTo("+919876543210");
        assertThat(CallingDndPolicy.normalizeToE164("01234")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("01234567890")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("012345678901")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("9876543210")).isEqualTo("+919876543210");
        assertThat(CallingDndPolicy.normalizeToE164("5876543210")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("987654321a")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("919876543210")).isEqualTo("+919876543210");
        assertThat(CallingDndPolicy.normalizeToE164("915876543210")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("91987654321x")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("14155552671")).isEqualTo("+14155552671");
        assertThat(CallingDndPolicy.normalizeToE164("1415555267a")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("12345678901234567")).isNull();
        assertThat(CallingDndPolicy.normalizeToE164("12345")).isNull();
        assertThat(CallingDndPolicy.isRoutablePhone("9876543210")).isTrue();
        assertThat(CallingDndPolicy.isRoutablePhone("12345")).isFalse();

        OffsetDateTime noonUtc = OffsetDateTime.of(2026, 12, 19, 10, 0, 0, 0, ZoneOffset.UTC); // 15:30 IST
        assertThat(CallingDndPolicy.isInDndWindow(noonUtc, null, 9, 9, 0)).isFalse();
        assertThat(CallingDndPolicy.isInDndWindow(noonUtc, null, 9, 9, 30)).isFalse();
        assertThat(CallingDndPolicy.isInDndWindow(OffsetDateTime.of(2026, 12, 19, 3, 45, 0, 0, ZoneOffset.UTC), null, 9, 9, 10)).isFalse(); // 09:15 IST >= 09:10
        assertThat(CallingDndPolicy.isInDndWindow(OffsetDateTime.of(2026, 12, 19, 9, 40, 0, 0, ZoneOffset.UTC), null, 13, 15, 15)).isTrue(); // 15:10 IST
        assertThat(CallingDndPolicy.isInDndWindow(OffsetDateTime.of(2026, 12, 19, 9, 50, 0, 0, ZoneOffset.UTC), null, 13, 15, 15)).isFalse(); // 15:20 IST
        assertThat(CallingDndPolicy.isInDndWindow(OffsetDateTime.of(2026, 12, 19, 11, 0, 0, 0, ZoneOffset.UTC), null, 13, 15, 15)).isFalse(); // 16:30 IST
        assertThat(CallingDndPolicy.adjustForDnd(noonUtc, null, 21, 9, 5)).isEqualTo(noonUtc);
        assertThat(CallingDndPolicy.resolveCallbackSlot(
                OffsetDateTime.of(2026, 12, 19, 2, 0, 0, 0, ZoneOffset.UTC), null, CallbackPreference.MORNING, null, 30, 13, 15, 0)).isNotNull();
        assertThat(CallingDndPolicy.resolveCallbackSlot(
                OffsetDateTime.of(2026, 12, 19, 2, 0, 0, 0, ZoneOffset.UTC), null, CallbackPreference.EVENING, null, 30, 13, 15, 0)).isNotNull();
        assertThat(CallingDndPolicy.resolveCallbackSlot(
                OffsetDateTime.of(2026, 12, 19, 2, 0, 0, 0, ZoneOffset.UTC), null, CallbackPreference.EVENING, null, 30, 11, 8, 0)).isNotNull();

        assertThat(CallingDndPolicy.maskPhone(null)).isEqualTo("****");
        assertThat(CallingDndPolicy.maskPhone("12345")).isEqualTo("****");
        assertThat(CallingDndPolicy.maskPhone("+919876543210")).isEqualTo("+91 98••••3210");
        assertThat(CallingDndPolicy.maskPhone("+91987654321099")).isEqualTo("+919••••1099");
        assertThat(CallingDndPolicy.maskPhone("+14155552671")).isEqualTo("+141••••2671");
    }

    @Test
    void callBusinessActionEntityLifecycleAndAllStatusPredicatesBehaveDeterministically() {
        Set<CallBusinessActionStatus> expectedTerminals = EnumSet.of(
                CallBusinessActionStatus.APPLIED_AUTOMATICALLY,
                CallBusinessActionStatus.APPROVED,
                CallBusinessActionStatus.REJECTED,
                CallBusinessActionStatus.RESOLVED,
                CallBusinessActionStatus.SUPERSEDED,
                CallBusinessActionStatus.CANCELLED);
        for (CallBusinessActionStatus st : CallBusinessActionStatus.values()) {
            assertThat(st.isActionable()).isEqualTo(st == CallBusinessActionStatus.PENDING_REVIEW);
            assertThat(st.isTerminal()).isEqualTo(expectedTerminals.contains(st));
        }

        assertThat(OptOutScope.VOICE_ONLY.blocksNonVoiceOutreach()).isFalse();
        assertThat(OptOutScope.ALL_CHANNELS.blocksNonVoiceOutreach()).isTrue();

        OffsetDateTime now = OffsetDateTime.of(2026, 12, 19, 8, 0, 0, 0, ZoneOffset.UTC);
        UUID actionId = UUID.randomUUID();
        UUID merchantId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        UUID attemptId = UUID.randomUUID();

        CallBusinessAction autoApplied = new CallBusinessAction(
                actionId, merchantId, orderId, customerId, sessionId, attemptId,
                "webhook:" + merchantId + ":evt-1", "evt-1",
                CallBusinessActionType.COD_CONFIRMATION, CallBusinessActionStatus.APPLIED_AUTOMATICALLY,
                "AUTHORIZED", "EXPLICIT_CONFIRMATION", "FAST_PATH", "CLOSING",
                null, false, 0L, null, Map.of("turnCount", 4), now);
        assertThat(autoApplied.getId()).isEqualTo(actionId);
        assertThat(autoApplied.getMerchantId()).isEqualTo(merchantId);
        assertThat(autoApplied.getOrderId()).isEqualTo(orderId);
        assertThat(autoApplied.getCustomerId()).isEqualTo(customerId);
        assertThat(autoApplied.getCallSessionId()).isEqualTo(sessionId);
        assertThat(autoApplied.getCallAttemptId()).isEqualTo(attemptId);
        assertThat(autoApplied.getIdempotencyKey()).contains("evt-1");
        assertThat(autoApplied.getWebhookEventId()).isEqualTo("evt-1");
        assertThat(autoApplied.getDecisionCategory()).isEqualTo("AUTHORIZED");
        assertThat(autoApplied.getDecisionReason()).isEqualTo("EXPLICIT_CONFIRMATION");
        assertThat(autoApplied.getRecognitionSource()).isEqualTo("FAST_PATH");
        assertThat(autoApplied.getSourceState()).isEqualTo("CLOSING");
        assertThat(autoApplied.getCapturedOrderVersion()).isZero();
        assertThat(autoApplied.getCreatedAt()).isEqualTo(now);
        assertThat(autoApplied.getUpdatedAt()).isEqualTo(now);
        assertThat(autoApplied.getResolvedAt()).isEqualTo(now);
        assertThat(autoApplied.getResolutionCode()).isEqualTo("EXPLICIT_CONFIRMATION");

        CallBusinessAction pending = new CallBusinessAction(
                UUID.randomUUID(), merchantId, orderId, customerId, sessionId, attemptId,
                "webhook:" + merchantId + ":evt-2", "evt-2",
                CallBusinessActionType.OPT_OUT, CallBusinessActionStatus.PENDING_REVIEW,
                "REQUIRES_HUMAN_REVIEW", "OPT_OUT_REVIEW", "FAST_PATH", "CLOSING",
                null, true, 2L, now.plusMinutes(30), null, now);

        pending.activateProvisionalOptOut(null, now);
        assertThat(pending.isProvisionalOptOutActive()).isTrue();
        assertThat(pending.getOptOutScope()).isEqualTo(OptOutScope.VOICE_ONLY);
        pending.setOptOutScope(null);
        assertThat(pending.getOptOutScope()).isNull();
        pending.activateProvisionalOptOut(OptOutScope.ALL_CHANNELS, now.plusSeconds(10));
        assertThat(pending.getOptOutScope()).isEqualTo(OptOutScope.ALL_CHANNELS);
        pending.clearProvisionalOptOut(now.plusSeconds(20));
        assertThat(pending.isProvisionalOptOutActive()).isFalse();

        UUID specialistId = UUID.randomUUID();
        pending.assignTo(specialistId, "Specialist Priya", null, now.plusMinutes(1));
        assertThat(pending.getSlaDueAt()).isEqualTo(now.plusMinutes(30));
        pending.assignTo(specialistId, "Specialist Priya", now.plusMinutes(45), now.plusMinutes(1));
        assertThat(pending.getSlaDueAt()).isEqualTo(now.plusMinutes(45));

        pending.linkIntelligence(null, null, now.plusMinutes(2));
        assertThat(pending.getRtoAssessmentId()).isNull();
        UUID rtoId = UUID.randomUUID();
        UUID nbieId = UUID.randomUUID();
        pending.linkIntelligence(rtoId, nbieId, now.plusMinutes(2));
        assertThat(pending.getRtoAssessmentId()).isEqualTo(rtoId);
        assertThat(pending.getNbieRecommendationId()).isEqualTo(nbieId);

        pending.markScheduled("   ", now.plusHours(2), specialistId, "Specialist Priya", "   ", now.plusMinutes(2));
        assertThat(pending.getStatus()).isEqualTo(CallBusinessActionStatus.SCHEDULED);
        assertThat(pending.getCallbackPreference()).isNull();
        assertThat(pending.getResolutionNote()).isNull();

        pending.markScheduled("EVENING", now.plusHours(3), specialistId, "Specialist Priya", null, now.plusMinutes(2));
        assertThat(pending.getCallbackPreference()).isEqualTo("EVENING");

        pending.markResolved(
                CallBusinessActionStatus.APPROVED, "NO_ADDR", "short", specialistId, "Specialist Priya", "   ", now.plusMinutes(3));
        assertThat(pending.getVerifiedShippingAddress()).isNull();

        String longNote = "x".repeat(600);
        pending.markResolved(
                CallBusinessActionStatus.APPROVED,
                "SHIPPING_ADDRESS_UPDATED",
                longNote,
                specialistId,
                "Specialist Priya",
                "Flat 101, Palm Residency, Near City Park, Pune 411038",
                now.plusMinutes(4));
        assertThat(pending.getResolutionNote()).hasSize(512);
        assertThat(pending.getVerifiedShippingAddress()).contains("411038");
    }

    @Test
    void rtoRiskScoringSeparatesOperationalUncertaintyFromEvidenceRiskAndDeduplicatesRepeatedSignals() {
        RtoRiskScoringService service = new RtoRiskScoringService(null, null, null);
        UUID merchantId = UUID.randomUUID();
        Customer customer = new Customer(
                UUID.randomUUID(), merchantId, "Rohan Verma", "+919811223344", "rohan@example.in");
        customer.recordNewOrder(new BigDecimal("1499.00"), OffsetDateTime.now(ZoneOffset.UTC));

        Order baseOrder = new Order(
                UUID.randomUUID(), merchantId, "ORD-RTO-100", customer, OrderSource.MANUAL,
                OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("1499.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("1499.00"),
                "INR", "Flat 302, Shanti Niketan, Near City Park, Pune 411038", null, null);

        RtoRiskAssessmentDto baseline = service.computeAssessment(
                baseOrder, customer, List.of(baseOrder), null, List.of(), null);
        int baseScore = baseline.totalRiskScore(); // 12 (NEW_CUSTOMER) + 22 (CONFIRMATION_PENDING) = 34

        // 1. Operational escalations, ASR uncertainty, callbacks, address changes, opt-outs, and provider failures -> 0 RTO inflation!
        for (CallBusinessActionType operationalType : new CallBusinessActionType[]{
                null,
                CallBusinessActionType.HUMAN_ESCALATION,
                CallBusinessActionType.CLARIFICATION_REQUIRED,
                CallBusinessActionType.CALLBACK_REQUEST,
                CallBusinessActionType.ADDRESS_CHANGE_REQUEST,
                CallBusinessActionType.OPT_OUT
        }) {
            CallSession escalatedOperational = new CallSession(
                    UUID.randomUUID(), merchantId, baseOrder, customer, "k-op", "+919811223344",
                    "hi-IN", CallSessionStatus.ESCALATED, 3, baseScore, "MEDIUM", null);
            RtoRiskAssessmentDto dto = service.computeAssessment(
                    baseOrder, customer, List.of(baseOrder), escalatedOperational, List.of(), operationalType);
            assertThat(dto.callingOutcomePoints()).as("type=" + operationalType).isZero();
            assertThat(dto.totalRiskScore()).isEqualTo(baseScore);
            assertThat(dto.reasonCodes()).contains("CALL_OPERATIONAL_FOLLOWUP_NEUTRAL");
            assertThat(dto.reasonCodes()).doesNotContain("CALL_REQUIRES_HUMAN_FOLLOWUP");
        }

        // Terminal HUMAN_ESCALATION, UNCERTAIN, and CALL_FAILED outcomes also carry 0 RTO points
        for (CallOutcome neutralOutcome : List.of(
                CallOutcome.HUMAN_ESCALATION, CallOutcome.UNCERTAIN, CallOutcome.CALL_FAILED)) {
            CallSession s = new CallSession(
                    UUID.randomUUID(), merchantId, baseOrder, customer, "k-n", "+919811223344",
                    "hi-IN", CallSessionStatus.COMPLETED, 3, baseScore, "MEDIUM", null);
            s.setFinalOutcome(neutralOutcome);
            RtoRiskAssessmentDto dto = service.computeAssessment(
                    baseOrder, customer, List.of(baseOrder), s, List.of(), null);
            assertThat(dto.callingOutcomePoints()).isZero();
        }

        // 2. Evidence-backed pending proposals increase risk without stacking when confirmed
        CallSession escSession = new CallSession(
                UUID.randomUUID(), merchantId, baseOrder, customer, "k-ev", "+919811223344",
                "hi-IN", CallSessionStatus.ESCALATED, 3, baseScore, "MEDIUM", null);
        assertThat(service.computeAssessment(
                baseOrder, customer, List.of(), escSession, List.of(), CallBusinessActionType.DELIVERY_DISPUTE)
                .callingOutcomePoints()).isEqualTo(35);
        assertThat(service.computeAssessment(
                baseOrder, customer, List.of(), escSession, List.of(), CallBusinessActionType.CANCELLATION_REQUEST)
                .callingOutcomePoints()).isEqualTo(28);
        assertThat(service.computeAssessment(
                baseOrder, customer, List.of(), escSession, List.of(), CallBusinessActionType.WRONG_RECIPIENT)
                .callingOutcomePoints()).isEqualTo(20);

        // Terminal CANCELLATION_REQUESTED, INVALID_NUMBER, and exhausted BUSY
        CallSession cancelComplete = new CallSession(
                UUID.randomUUID(), merchantId, baseOrder, customer, "k-c", "+919811223344",
                "hi-IN", CallSessionStatus.COMPLETED, 3, baseScore, "MEDIUM", null);
        cancelComplete.setFinalOutcome(CallOutcome.CANCELLATION_REQUESTED);
        assertThat(service.computeAssessment(baseOrder, customer, List.of(), cancelComplete, List.of(),
                CallBusinessActionType.CANCELLATION_REQUEST).callingOutcomePoints()).isEqualTo(40); // Replaces 28, never stacks!

        CallSession invalidNum = new CallSession(
                UUID.randomUUID(), merchantId, baseOrder, customer, "k-i", "+919811223344",
                "hi-IN", CallSessionStatus.COMPLETED, 3, baseScore, "MEDIUM", null);
        invalidNum.setFinalOutcome(CallOutcome.INVALID_NUMBER);
        assertThat(service.computeAssessment(baseOrder, customer, List.of(), invalidNum, List.of(), null)
                .callingOutcomePoints()).isEqualTo(35);

        CallSession busyExhausted = new CallSession(
                UUID.randomUUID(), merchantId, baseOrder, customer, "k-b", "+919811223344",
                "hi-IN", CallSessionStatus.COMPLETED, 2, baseScore, "MEDIUM", null);
        busyExhausted.setAttemptCount(2);
        busyExhausted.setFinalOutcome(CallOutcome.BUSY);
        assertThat(service.computeAssessment(baseOrder, customer, List.of(), busyExhausted, List.of(), null)
                .callingOutcomePoints()).isEqualTo(15);

        // 3. Returning buyer history, prepaid order, high-value COD, address detail markers, & duplicate-entry deduplication
        Customer vetCustomer = new Customer(
                UUID.randomUUID(), merchantId, "Anita Desai", "+919811223355", "anita@example.in");
        vetCustomer.recordNewOrder(new BigDecimal("800.00"), OffsetDateTime.now(ZoneOffset.UTC));
        vetCustomer.recordNewOrder(new BigDecimal("900.00"), OffsetDateTime.now(ZoneOffset.UTC));
        vetCustomer.recordNewOrder(new BigDecimal("3200.00"), OffsetDateTime.now(ZoneOffset.UTC));

        Order d1 = new Order(UUID.randomUUID(), merchantId, "D-1", vetCustomer, OrderSource.MANUAL,
                OrderStatus.DELIVERED, PaymentStatus.PAID, PaymentMethod.COD,
                new BigDecimal("800.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("800.00"),
                "INR", "House 12, Sector 4, Noida", null, null);
        Order d2 = new Order(UUID.randomUUID(), merchantId, "D-2", vetCustomer, OrderSource.MANUAL,
                OrderStatus.DELIVERED, PaymentStatus.PAID, PaymentMethod.COD,
                new BigDecimal("900.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("900.00"),
                "INR", "Block B, MG Road, Pune", null, null);

        CallSession histConf1 = new CallSession(
                UUID.randomUUID(), merchantId, d1, vetCustomer, "hc1", "+919811223355",
                "en-IN", CallSessionStatus.COMPLETED, 3, 10, "LOW", null);
        histConf1.setFinalOutcome(CallOutcome.CONFIRMED);
        CallSession histConf2 = new CallSession(
                UUID.randomUUID(), merchantId, d2, vetCustomer, "hc2", "+919811223355",
                "en-IN", CallSessionStatus.COMPLETED, 3, 10, "LOW", null);
        histConf2.setFinalOutcome(CallOutcome.CONFIRMED);

        // Duplicate entries in customerOrders and customerCallHistory must be deduplicated cleanly
        Order lowCodOrder = new Order(UUID.randomUUID(), merchantId, "ORD-LOW-800", vetCustomer, OrderSource.MANUAL,
                OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("799.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("799.00"),
                "INR", "Street 5, Indira Nagar, Delhi", null, null);
        RtoRiskAssessmentDto deduped = service.computeAssessment(
                lowCodOrder, vetCustomer, List.of(d1, d1, d2, d2), null, List.of(histConf1, histConf1, histConf2, histConf2), null);
        assertThat(deduped.behaviouralRiskPoints()).isEqualTo(-25);
        assertThat(deduped.historicalConfirmationPoints()).isEqualTo(-12);
        assertThat(deduped.riskBand()).isEqualTo("LOW");

        // Prepaid + short incomplete address vs 1-cancelled vs >=2-cancelled + >=2-negative historical calls + high-value COD
        Order prepaidOrder = new Order(UUID.randomUUID(), merchantId, "ORD-PREP", vetCustomer, OrderSource.MANUAL,
                OrderStatus.CREATED, PaymentStatus.PAID, PaymentMethod.PREPAID,
                new BigDecimal("2999.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("2999.00"),
                "INR", null, null, null);
        RtoRiskAssessmentDto prepDto = service.computeAssessment(prepaidOrder, vetCustomer, List.of(d1), null, List.of(), null);
        assertThat(prepDto.reasonCodes()).contains("ADDRESS_INCOMPLETE", "PREPAID_ORDER_DISCOUNT");
        assertThat(prepDto.recommendedAction()).contains("Prepaid");

        Order c1 = new Order(UUID.randomUUID(), merchantId, "C-1", vetCustomer, OrderSource.MANUAL,
                OrderStatus.CANCELLED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("1200.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("1200.00"),
                "INR", "Short addr", null, null);
        Order c2 = new Order(UUID.randomUUID(), merchantId, "C-2", vetCustomer, OrderSource.MANUAL,
                OrderStatus.CANCELLED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("1200.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("1200.00"),
                "INR", "Short addr", null, null);
        CallSession neg1 = new CallSession(UUID.randomUUID(), merchantId, c1, vetCustomer, "n1", "+919811223355",
                "hi-IN", CallSessionStatus.COMPLETED, 3, 60, "HIGH", null);
        neg1.setFinalOutcome(CallOutcome.REJECTED);
        CallSession neg2 = new CallSession(UUID.randomUUID(), merchantId, c2, vetCustomer, "n2", "+919811223355",
                "hi-IN", CallSessionStatus.COMPLETED, 3, 60, "HIGH", null);
        neg2.setFinalOutcome(CallOutcome.CANCELLATION_REQUESTED);

        Order highValCod = new Order(UUID.randomUUID(), merchantId, "ORD-HV", vetCustomer, OrderSource.MANUAL,
                OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("3500.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("3500.00"),
                "INR", "Short", null, null);
        assertThat(service.computeAssessment(highValCod, vetCustomer, List.of(c1), null, List.of(neg1), null)
                .reasonCodes()).contains("PRIOR_DELIVERY_EXCEPTION", "HIGH_VALUE_ORDER");
        RtoRiskAssessmentDto maxRisk = service.computeAssessment(
                highValCod, vetCustomer, List.of(c1, c2), null, List.of(neg1, neg2), null);
        assertThat(maxRisk.reasonCodes()).contains("REPEATED_COD_REFUSAL", "HISTORICAL_CONFIRMATION_FAILURE");
        assertThat(maxRisk.totalRiskScore()).isEqualTo(100);
        assertThat(maxRisk.riskBand()).isEqualTo("HIGH");

        // Cover remaining null/boundary guards & address detail markers
        assertThat(service.resolvePendingEvidenceActionType(merchantId, baseOrder.getId())).isNull();
        assertThat(service.computeAssessment(baseOrder, customer, null, null, null).totalRiskScore()).isEqualTo(baseScore);
        for (String validAddr : List.of(
                "Near Old Post Office",
                "Flat 104 Sunrise",
                "House 42 Lane 22",
                "Sector 18 Market",
                "Linking Road West",
                "Park Street Kolkata",
                "Indira Nagar Phase 2",
                "Block D Green View",
                "1234567890123456789012345678")) {
            Order addrOrder = new Order(UUID.randomUUID(), merchantId, "ORD-ADDR", customer, OrderSource.MANUAL,
                    OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                    new BigDecimal("999.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("999.00"),
                    "INR", validAddr, null, null);
            assertThat(service.computeAssessment(addrOrder, customer, List.of(), null, List.of(), null).reasonCodes())
                    .as(validAddr)
                    .doesNotContain("ADDRESS_INCOMPLETE");
        }
        Order longNoKeywordButShortCheck = new Order(UUID.randomUUID(), merchantId, "ORD-SHORT-KW", customer, OrderSource.MANUAL,
                OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("999.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("999.00"),
                "INR", "Near Bus", null, null); // < 16 chars despite "Near"
        assertThat(service.computeAssessment(longNoKeywordButShortCheck, customer, List.of(), null, List.of(), null).reasonCodes())
                .contains("ADDRESS_INCOMPLETE");

        CallSession orphanSession = new CallSession(UUID.randomUUID(), merchantId, null, vetCustomer, "orp", "+919811223355",
                "hi-IN", CallSessionStatus.COMPLETED, 3, 10, "LOW", null);
        orphanSession.setFinalOutcome(CallOutcome.CONFIRMED);
        CallSession sameOrderSession = new CallSession(UUID.randomUUID(), merchantId, lowCodOrder, vetCustomer, "so", "+919811223355",
                "hi-IN", CallSessionStatus.COMPLETED, 3, 10, "LOW", null);
        sameOrderSession.setFinalOutcome(CallOutcome.CONFIRMED);
        java.util.List<CallSession> mixedHist = new java.util.ArrayList<>(List.of(histConf1, histConf2, neg1, orphanSession, sameOrderSession));
        mixedHist.add(null);
        RtoRiskAssessmentDto mixedDto = service.computeAssessment(lowCodOrder, vetCustomer, List.of(d1, d2, c1), sameOrderSession, mixedHist, null);
        assertThat(mixedDto.historicalConfirmationPoints()).isZero(); // >=2 confirmed AND 1 negative -> neutral 0
    }
}
