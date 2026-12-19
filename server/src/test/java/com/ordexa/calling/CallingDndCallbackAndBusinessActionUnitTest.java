package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;

import com.ordexa.calling.dto.OutcomeProposal.CallbackPreference;
import com.ordexa.calling.entity.CallBusinessAction;
import com.ordexa.calling.entity.CallBusinessActionStatus;
import com.ordexa.calling.entity.CallBusinessActionType;
import com.ordexa.calling.service.CallingDndPolicy;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class CallingDndCallbackAndBusinessActionUnitTest {

    private static final ZoneId IST = ZoneId.of("Asia/Kolkata");

    @Test
    void resolveCallbackSlotHonorsWindowsRollsPastSlotsAndClampsDndHours() {
        // 05:00 UTC = 10:30 IST (after 09:30 MORNING slot, before 14:00 AFTERNOON & 18:00 EVENING)
        OffsetDateTime midMorningUtc = OffsetDateTime.of(2026, 12, 19, 5, 0, 0, 0, ZoneOffset.UTC);

        ZonedDateTime morningSlot = CallingDndPolicy.resolveCallbackSlot(
                midMorningUtc, CallbackPreference.MORNING, null, 30, 21, 9, 5).atZoneSameInstant(IST);
        assertThat(morningSlot.getDayOfMonth()).isEqualTo(20);
        assertThat(morningSlot.getHour()).isEqualTo(9);
        assertThat(morningSlot.getMinute()).isEqualTo(30);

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
    }

    @Test
    void callBusinessActionEntityLifecycleAndStatusPredicatesBehaveDeterministically() {
        OffsetDateTime now = OffsetDateTime.of(2026, 12, 19, 8, 0, 0, 0, ZoneOffset.UTC);
        UUID actionId = UUID.randomUUID();
        UUID merchantId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        UUID attemptId = UUID.randomUUID();

        CallBusinessAction autoApplied = new CallBusinessAction(
                actionId,
                merchantId,
                orderId,
                customerId,
                sessionId,
                attemptId,
                "webhook:" + merchantId + ":evt-1",
                "evt-1",
                CallBusinessActionType.COD_CONFIRMATION,
                CallBusinessActionStatus.APPLIED_AUTOMATICALLY,
                "AUTHORIZED",
                "EXPLICIT_CONFIRMATION",
                "FAST_PATH",
                "CLOSING",
                null,
                false,
                0L,
                null,
                Map.of("turnCount", 4),
                now);
        assertThat(autoApplied.getStatus().isTerminal()).isTrue();
        assertThat(autoApplied.getStatus().isActionable()).isFalse();
        assertThat(autoApplied.getResolvedAt()).isEqualTo(now);
        assertThat(autoApplied.getResolutionCode()).isEqualTo("EXPLICIT_CONFIRMATION");

        CallBusinessAction pending = new CallBusinessAction(
                UUID.randomUUID(),
                merchantId,
                orderId,
                customerId,
                sessionId,
                attemptId,
                "webhook:" + merchantId + ":evt-2",
                "evt-2",
                CallBusinessActionType.ADDRESS_CHANGE_REQUEST,
                CallBusinessActionStatus.PENDING_REVIEW,
                "REQUIRES_HUMAN_REVIEW",
                "ADDRESS_REVIEW",
                "FAST_PATH",
                "ADDRESS_CHANGE_REQUEST",
                null,
                false,
                2L,
                now.plusMinutes(60),
                null,
                now);
        assertThat(pending.getStatus().isActionable()).isTrue();
        assertThat(pending.getStatus().isTerminal()).isFalse();

        UUID specialistId = UUID.randomUUID();
        pending.assignTo(specialistId, "Specialist Priya", now.plusMinutes(45), now.plusMinutes(1));
        assertThat(pending.getAssignedToUserId()).isEqualTo(specialistId);
        assertThat(pending.getAssignedToName()).isEqualTo("Specialist Priya");

        UUID rtoId = UUID.randomUUID();
        UUID nbieId = UUID.randomUUID();
        pending.linkIntelligence(rtoId, nbieId, now.plusMinutes(2));
        assertThat(pending.getRtoAssessmentId()).isEqualTo(rtoId);
        assertThat(pending.getNbieRecommendationId()).isEqualTo(nbieId);

        String longNote = "x".repeat(600);
        pending.markResolved(
                CallBusinessActionStatus.APPROVED,
                "SHIPPING_ADDRESS_UPDATED",
                longNote,
                specialistId,
                "Specialist Priya",
                "Flat 101, Palm Residency, Near City Park, Pune 411038",
                now.plusMinutes(3));
        assertThat(pending.getStatus()).isEqualTo(CallBusinessActionStatus.APPROVED);
        assertThat(pending.getStatus().isTerminal()).isTrue();
        assertThat(pending.getResolutionNote()).hasSize(512);
        assertThat(pending.getVerifiedShippingAddress()).contains("411038");
    }
}
