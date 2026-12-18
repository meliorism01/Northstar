package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.controller.CallingWebhookController;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.service.CallingWorkflowService;
import com.ordexa.common.exception.OrdexaException;
import jakarta.validation.Validator;
import java.time.Clock;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class CallingWebhookControllerTest {
    private final Clock clock = Clock.fixed(java.time.Instant.parse("2026-12-18T09:00:00Z"), java.time.ZoneOffset.UTC);
    private final long ts = clock.instant().getEpochSecond();
    private final String key = UUID.randomUUID().toString();
    private final String evidence = UUID.randomUUID().toString();
    private final CallingWorkflowService workflow = mock(CallingWorkflowService.class);
    private final String body = """
            {"eventId":"synthetic","eventType":"CALL_COMPLETED","schemaVersion":2}
            """;

    private CallingProperties settings(String secret) {
        return new CallingProperties(true, "VOICE_SERVICE", null, secret, false, null, null, null);
    }

    private void submit(String webhook, String capture, String raw, boolean signed) {
        var properties = settings(webhook);
        var signer = new WebhookSignatureVerifier(properties, clock);
        var controller = new CallingWebhookController(signer, workflow, new ObjectMapper(),
                mock(Validator.class), clock, properties, capture);
        String signature = signed ? WebhookSignatureVerifier.computeSignatureWithSecret(capture, ts, raw) : null;
        controller.receiveProviderWebhook(Long.toString(ts), signer.computeSignature(ts, raw), signature, raw);
    }

    @Test
    void evidenceKeysMustBeSeparateAndConfiguredWithoutDevelopmentDefaults() {
        var digests = org.mockito.ArgumentCaptor.forClass(String.class);
        submit(key, "", body, false);
        submit(key, "short", body, true);
        submit(key, "northstar-dev-calling-evidence-signing-secret-32b", body, true);
        submit(key, key, body, true);
        submit("short", evidence, body, true);
        submit(null, evidence, body, true);
        submit(key, evidence, body, false);
        verify(workflow, times(7)).processProviderWebhook(any(), eq(false), digests.capture());
        String unattestedDigest = digests.getValue();
        var attestedDigests = org.mockito.ArgumentCaptor.forClass(String.class);
        submit(key, evidence, body, true);
        verify(workflow).processProviderWebhook(any(), eq(true), attestedDigests.capture());
        assertThat(attestedDigests.getValue()).isNotEqualTo(unattestedDigest);

        when(workflow.processProviderWebhook(any(), eq(true), anyString())).thenReturn(
                new com.ordexa.calling.dto.OutcomeDecision("synthetic",
                        com.ordexa.calling.dto.OutcomeDecision.Category.PENDING_DISPATCH,
                        com.ordexa.calling.dto.OutcomeDecision.Reason.AWAITING_IDENTITY, false, false, false));
        var props = settings(key);
        var signer = new WebhookSignatureVerifier(props, clock);
        var controller = new CallingWebhookController(signer, workflow, new ObjectMapper(),
                mock(Validator.class), clock, props, evidence);
        var pendingRes = controller.receiveProviderWebhook(Long.toString(ts), signer.computeSignature(ts, body),
                WebhookSignatureVerifier.computeSignatureWithSecret(evidence, ts, body), body);
        assertThat(pendingRes.getStatusCode().value()).isEqualTo(202);
    }

    @Test
    void missingAndOversizedBodiesDoNotReachWorkflow() {
        assertThatThrownBy(() -> submit(key, evidence, null, false)).isInstanceOf(OrdexaException.class);
        assertThatThrownBy(() -> submit(key, evidence, "x".repeat(65537), true)).isInstanceOf(OrdexaException.class);
        verifyNoInteractions(workflow);
    }

    @Test
    void futureOverflowAndEmptyHeadersFailEvenWithValidBody() {
        var signer = new WebhookSignatureVerifier(settings(key), clock);
        for (long time : new long[]{ts + 301, Long.MIN_VALUE + ts, Long.MAX_VALUE}) {
            assertThat(signer.verify(Long.toString(time), signer.computeSignature(time, body), body)).isFalse();
        }
        assertThat(signer.verify(" ", "x", body)).isFalse();
        assertThat(signer.verify("abc", "x", body)).isFalse();
        assertThat(signer.verify(Long.toString(ts), null, body)).isFalse();
        assertThat(signer.verify(Long.toString(ts), " ", body)).isFalse();
    }
}
