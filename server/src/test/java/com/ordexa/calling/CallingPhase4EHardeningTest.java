package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.config.CallingProdSecurityGuard;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.config.CallingWebhookRateLimitFilter;
import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.OutcomeProposal.Intent;
import com.ordexa.calling.dto.OutcomeProposal.Turn;
import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.entity.CallingConfiguration;
import com.ordexa.calling.lab.VoiceLabController;
import com.ordexa.calling.pilot.PstnPilotController;
import com.ordexa.calling.service.CallingIntentPolicy;
import com.ordexa.calling.service.CallingOutcomeAuthorization;
import com.ordexa.customer.entity.Customer;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.entity.PaymentStatus;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Profile;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.util.ReflectionTestUtils;

class CallingPhase4EHardeningTest {

    private static final String WH = "wh_phase4e_strong_secret_value_0123456789abcdef";
    private static final String EV = "ev_phase4e_distinct_secret_val_9876543210fedcba";

    @Test
    void callingConfigurationDefaultsToReviewOnlyAutoConfirmDisabled() {
        CallingConfiguration cfg = new CallingConfiguration(UUID.randomUUID(), "SANDBOX");
        assertThat(cfg.isAutoConfirmOrderOnYes()).isFalse();
        assertThat(cfg.isAutoCancelOrderOnRequest()).isFalse();
    }

    @Test
    void devOnlyControllersExcludeProdProfile() {
        Profile labProfile = VoiceLabController.class.getAnnotation(Profile.class);
        Profile pilotProfile = PstnPilotController.class.getAnnotation(Profile.class);
        assertThat(labProfile).isNotNull();
        assertThat(labProfile.value()).containsExactly("!prod");
        assertThat(pilotProfile).isNotNull();
        assertThat(pilotProfile.value()).containsExactly("!prod");
    }

    @Test
    void prodSecurityGuardFailsClosedOnWeakSecretsAndDevFlags() {
        CallingProperties weakProps = new CallingProperties(
                true, "SANDBOX", "default", "http://127.0.0.1:3104",
                "northstar-dev-calling-webhook-signing-secret-min-32b", false, 15000L, 10, 8);
        assertThatThrownBy(() -> new CallingProdSecurityGuard(weakProps, EV, "DRY_RUN", false, false, false)
                .validateProductionPosture())
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("CALLING_WEBHOOK_SECRET");

        CallingProperties strongSandbox = new CallingProperties(
                true, "SANDBOX", "default", "http://127.0.0.1:3104", WH, false, 15000L, 10, 8);
        assertThatThrownBy(() -> new CallingProdSecurityGuard(strongSandbox, WH, "DRY_RUN", false, false, false)
                .validateProductionPosture())
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("CALLING_EVIDENCE_SECRET");
        assertThatThrownBy(() -> new CallingProdSecurityGuard(strongSandbox, EV, "DRY_RUN", true, false, false)
                .validateProductionPosture())
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Voice Lab");
        assertThatThrownBy(() -> new CallingProdSecurityGuard(strongSandbox, EV, "DRY_RUN", false, true, false)
                .validateProductionPosture())
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("PSTN pilot");
        assertThatThrownBy(() -> new CallingProdSecurityGuard(strongSandbox, EV, "DRY_RUN", false, false, true)
                .validateProductionPosture())
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("simulator");

        CallingProperties liveMissingAcct = new CallingProperties(
                true, "VOICE_SERVICE", null, "http://127.0.0.1:3104", WH, false, 15000L, 10, 8);
        assertThatThrownBy(() -> new CallingProdSecurityGuard(liveMissingAcct, EV, "LIVE", false, false, false)
                .validateProductionPosture())
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("CALLING_PROVIDER_ACCOUNT");

        // Valid strict prod posture passes
        new CallingProdSecurityGuard(strongSandbox, EV, "DRY_RUN", false, false, false)
                .validateProductionPosture();
    }

    @Test
    void reviewOnlyModeOverridesMerchantAutoConfirmOnYes() {
        UUID merchantId = UUID.randomUUID();
        CallingProperties props = new CallingProperties(
                true, "VOICE_SERVICE", "default", "http://127.0.0.1:3104", WH, false, 15000L, 10, 8);
        CallingOutcomeAuthorization auth = new CallingOutcomeAuthorization(props, new CallingIntentPolicy(), true);

        Customer customer = new Customer(UUID.randomUUID(), merchantId, "Rohan Verma", "+919876543210", null);
        Order order = new Order(
                UUID.randomUUID(), merchantId, "ORD-472951", customer,
                OrderSource.MANUAL, OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("1499.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("1499.00"),
                "INR", "Test addr 400001", "Test addr 400001", null);
        ReflectionTestUtils.setField(order, "version", 0L);

        OffsetDateTime started = OffsetDateTime.of(2026, 12, 28, 10, 0, 0, 0, ZoneOffset.UTC);
        CallSession session = new CallSession(
                UUID.randomUUID(), merchantId, order, customer,
                "k-" + UUID.randomUUID(), "+919876543210", "en-IN",
                com.ordexa.calling.entity.CallSessionStatus.IN_PROGRESS, 3, 10, "LOW", null);
        session.setAttemptCount(1);
        CallAttempt attempt = new CallAttempt(
                UUID.randomUUID(), merchantId, session, 1, "ak-" + UUID.randomUUID(),
                "VOICE_SERVICE", "voice-default-1", "northstar-cod-default-1",
                com.ordexa.calling.entity.CallAttemptStatus.IN_PROGRESS, "en-IN", started);
        attempt.bindLiveOrderVersion(0L);

        CallingConfiguration cfg = new CallingConfiguration(merchantId, "VOICE_SERVICE");
        cfg.setAutoConfirmOrderOnYes(true); // Merchant opted in, global prod review-only MUST override!

        List<Turn> turns = List.of(
                new Turn(0, "AGENT", "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name and order reference. Never share OTPs.", "en-IN", null, started.plusSeconds(1)),
                new Turn(1, "CUSTOMER", "Rohan Verma ORD-472951", "en-IN", new BigDecimal("0.98"), started.plusSeconds(5)),
                new Turn(2, "AGENT", "Do you want to confirm that order and accept cash on delivery? Please state your decision explicitly.", "en-IN", null, started.plusSeconds(9)),
                new Turn(3, "CUSTOMER", "Yes, confirm my order.", "en-IN", new BigDecimal("0.98"), started.plusSeconds(14))
        );
        OutcomeProposal proposal = new OutcomeProposal(
                "evt-review-only-1", "CALL_COMPLETED", session.getId(), attempt.getId(),
                "voice-default-1", "northstar-cod-default-1", Intent.CONFIRMED,
                20, null, null, null, false, null, turns, 2,
                merchantId, order.getId(), "VOICE_SERVICE", "default", "LIVE",
                started.plusSeconds(18), null, null);

        OutcomeDecision decision = auth.decide(proposal, session, attempt, cfg, true, false, started.plusSeconds(20));
        assertThat(decision.applied()).isFalse();
        assertThat(decision.reviewRequired()).isTrue();
        assertThat(decision.decision()).isEqualTo(OutcomeDecision.Category.REQUIRES_HUMAN_REVIEW);
    }

    @Test
    void webhookRateLimitFilterEnforces429AndSkipsUnrelatedRoutes() throws Exception {
        Clock fixed = Clock.fixed(Instant.parse("2026-12-28T10:00:00Z"), ZoneOffset.UTC);
        CallingWebhookRateLimitFilter filter = new CallingWebhookRateLimitFilter(fixed, new ObjectMapper().findAndRegisterModules());

        // Non-webhook path passes unconditionally
        MockHttpServletRequest other = new MockHttpServletRequest("GET", "/api/v1/health");
        MockHttpServletResponse otherRes = new MockHttpServletResponse();
        filter.doFilter(other, otherRes, new MockFilterChain());
        assertThat(otherRes.getStatus()).isEqualTo(200);

        // First 600 requests allowed on webhook endpoint
        for (int i = 0; i < 600; i++) {
            MockHttpServletRequest req = new MockHttpServletRequest("POST", "/api/v1/calling/webhooks/provider");
            req.setRemoteAddr("10.0.0.5");
            MockHttpServletResponse res = new MockHttpServletResponse();
            filter.doFilter(req, res, new MockFilterChain());
            assertThat(res.getStatus()).isEqualTo(200);
        }

        // Request #601 is throttled with 429
        MockHttpServletRequest blocked = new MockHttpServletRequest("POST", "/api/v1/calling/webhooks/provider");
        blocked.setRemoteAddr("10.0.0.5");
        MockHttpServletResponse blockedRes = new MockHttpServletResponse();
        filter.doFilter(blocked, blockedRes, new MockFilterChain());
        assertThat(blockedRes.getStatus()).isEqualTo(429);
        assertThat(blockedRes.getContentAsString()).contains("RATE_LIMIT_EXCEEDED");

        filter.resetCounters();
    }
}
