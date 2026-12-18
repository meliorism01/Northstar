package com.ordexa.calling;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.integration.*;
import com.ordexa.calling.scheduler.CallingQueueScheduler;
import com.ordexa.calling.service.*;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.ActiveProfiles;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:dispatch_policy;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1")
@Import(CallingCallbackFixture.Daytime.class)
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CallingDispatchPolicyTest extends CallingCallbackFixture {
    @Autowired DispatchOutbox outbox;
    @Autowired DispatchCoordinator coordinator;
    @Autowired CallingWorkflowService workflow;

    private CallAttempt admitted(String providerCode) throws Exception {
        fixtureToken = registerAndLoginMerchant("eligibility", providerCode);
        var order = createOrder(fixtureToken, "ORD-123456", "9811001101", "COD", "499", "Test lane 100");
        var sid = callSessionRepository.findByMerchantIdAndOrder_Id(id(order, "merchantId"), id(order, "id")).orElseThrow().getId();
        return callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(sid).orElseThrow();
    }

    private String state(CallAttempt a) {
        return jdbc.queryForObject("select state from call_dispatches where attempt_id=?", String.class, a.getId());
    }

    private void due(CallAttempt a) {
        jdbc.update("update call_dispatches set due_at=current_timestamp where attempt_id=?", a.getId());
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "update merchants set status='SUSPENDED' where id=?",
        "update calling_configurations set enabled=false where merchant_id=?",
        "delete from calling_configurations where merchant_id=?",
        "update calling_configurations set provider='SANDBOX' where merchant_id=?",
        "update calling_configurations set supported_languages='en-IN' where merchant_id=?",
        "update orders set version=version+1 where merchant_id=?",
        "update orders set payment_method='PREPAID' where merchant_id=?",
        "update orders set payment_status='PAID' where merchant_id=?",
        "update orders set fulfillment_status='FULFILLED' where merchant_id=?",
        "update customers set phone_number='+12025550123' where merchant_id=?",
        "update call_sessions set phone_number='+12025550123' where merchant_id=?",
        "update call_sessions set attempt_count=2 where merchant_id=?",
        "update call_sessions set max_attempts=0 where merchant_id=?",
        "update call_sessions set do_not_call_further=true where merchant_id=?",
        "update call_sessions set status='STOPPED' where merchant_id=?",
        "update call_attempts set status='FAILED' where merchant_id=?",
        "update call_attempts set ended_at=current_timestamp where merchant_id=?",
        "update call_attempts set provider='MISSING' where merchant_id=?",
    })
    void revocationBetweenClaimAndSend(String sql) throws Exception {
        var a = admitted("VOICE_SERVICE");
        var claim = outbox.claim(a.getId()).orElseThrow();
        jdbc.update(sql, a.getMerchantId());
        assertThat(coordinator.prepare(claim)).isEmpty();
        assertThat(state(a)).isEqualTo("CANCELLED");
        verify(provider, never()).initiateCall(any());
    }

    @Test
    void dndDefersOriginalIdentityThenRejectionHolds() throws Exception {
        var a = admitted("VOICE_SERVICE");
        jdbc.update("update calling_configurations set dnd_start_hour_ist=13 where merchant_id=?", a.getMerchantId());
        worker.runOne(a.getId());
        assertThat(state(a)).isEqualTo("READY");
        assertThat(worker.runOne(a.getId())).isFalse();
        verify(provider, never()).initiateCall(any());
        jdbc.update("update calling_configurations set dnd_start_hour_ist=23 where merchant_id=?", a.getMerchantId());
        due(a);
        doReturn(VoiceDispatchResult.rejected("VOICE_SERVICE", "synthetic")).when(provider).initiateCall(any());
        worker.runOne(a.getId());
        assertThat(state(a)).isEqualTo("REJECTED");
        assertThat(worker.runOne(a.getId())).isFalse();
        verify(provider).initiateCall(argThat(cmd -> cmd.idempotencyKey().equals(a.getIdempotencyKey())));
    }

    @Test
    void sandboxIsNotLiveAndCannotRecoverByDialing() throws Exception {
        var a = admitted("SANDBOX");
        worker.runOne(a.getId());
        assertThat(state(a)).isEqualTo("ACCEPTED");
        assertThat(callAttemptRepository.findById(a.getId()).orElseThrow().getLiveOrderVersion()).isNull();
        var b = admitted("SANDBOX");
        var claim = outbox.claim(b.getId()).orElseThrow();
        var work = coordinator.prepare(claim).orElseThrow();
        assertThat(work.provider().recovery()).isEqualTo(VoiceCallingProvider.Recovery.NONE);
        assertThat(work.provider().lookup(work.command()).ambiguousTimeout()).isTrue();
        due(b);
        worker.runOne(b.getId());
        assertThat(state(b)).isEqualTo("REVIEW");
        verify(provider, never()).initiateCall(any());
    }

    @Test
    void repeatedRecoveryCrashExhaustsBudget() throws Exception {
        var a = admitted("VOICE_SERVICE");
        coordinator.prepare(outbox.claim(a.getId()).orElseThrow()).orElseThrow();
        for (int i = 0; i < 3; i++) {
            due(a);
            assertThat(outbox.claim(a.getId()).orElseThrow().lookup()).isTrue();
        }
        due(a);
        worker.runOne(a.getId());
        assertThat(state(a)).isEqualTo("REVIEW");
        verify(provider, never()).lookup(any());
    }

    @Test
    void stopRacingProviderCannotBeReopenedByLateAcceptance() throws Exception {
        var a = admitted("VOICE_SERVICE");
        UUID sid = a.getCallSession().getId();
        var claim = outbox.claim(a.getId()).orElseThrow();
        var work = coordinator.prepare(claim).orElseThrow();
        var other = registerAndLoginMerchant("foreign", "VOICE_SERVICE");
        action(sid, "stop", other, 404);
        action(sid, "retry", fixtureToken, 409);
        action(sid, "stop", fixtureToken, 200);
        coordinator.finish(claim, provider.initiateCall(work.command()));
        assertThat(state(a)).isEqualTo("ACCEPTED");
        assertThat(callSessionRepository.findById(sid).orElseThrow().getStatus().name()).isEqualTo("STOPPED");
        action(sid, "retry", fixtureToken, 422);
        action(sid, "escalate", fixtureToken, 409);
    }

    private void action(UUID sid, String action, String token, int code) throws Exception {
        mockMvc.perform(post("/api/v1/calling/sessions/{id}/" + action, sid)
                .header("Authorization", "Bearer " + token)
                .contentType("application/json").content("{}")).andExpect(status().is(code));
    }

    @Test
    void onlyAuthorizedTelephonyCanCreateANewAttempt() throws Exception {
        var p = fixture().put("outcome", "BUSY");
        p.remove("transcriptTurns");
        assertThat(signed(p).path("reason").asText()).isEqualTo("TELEPHONY_RESULT");
        UUID sid = id(p, "callSessionId");
        action(sid, "retry", fixtureToken, 422);
        jdbc.update("update call_sessions set next_attempt_at=? where id=?", OffsetDateTime.now(clock), sid);
        action(sid, "retry", fixtureToken, 200);
        var a = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(sid).orElseThrow();
        assertThat(a.getAttemptNumber()).isEqualTo(2);
        assertThat(a.getId()).isNotEqualTo(id(p, "callAttemptId"));
        assertThat(state(a)).isEqualTo("READY");
        jdbc.update("update calling_configurations set max_attempts=1 where merchant_id=?", a.getMerchantId());
        worker.runOne(a.getId());
        assertThat(state(a)).isEqualTo("CANCELLED");
    }

    @Test
    void legacyRetryWithoutProofEscalates() throws Exception {
        var a = admitted("VOICE_SERVICE");
        var sid = a.getCallSession().getId();
        jdbc.update("delete from call_dispatches where attempt_id=?", a.getId());
        jdbc.update("update call_sessions set status='RETRY_SCHEDULED' where id=?", sid);
        workflow.dispatchDueQueuedSessions(50);
        assertThat(callSessionRepository.findById(sid).orElseThrow().getStatus().name()).isEqualTo("ESCALATED");
        verify(provider, never()).initiateCall(any());
    }

    @Test
    void invalidTransitionsCannotLeaveTerminalOrUncertainStates() {
        for (var state : DispatchState.values()) {
            if (state != DispatchState.CLAIMED) {
                assertThatThrownBy(() -> state.requireTransitionTo(DispatchState.IN_FLIGHT))
                        .isInstanceOf(IllegalStateException.class);
            }
        }
    }

    @Test
    void shutdownInterruptAndBusyWorkersDoNotStartAnotherRequest() {
        var out = mock(DispatchOutbox.class);
        var tx = mock(DispatchCoordinator.class);
        var isolated = new DispatchWorker(out, tx);
        var id = UUID.randomUUID();
        try {
            Thread.currentThread().interrupt();
            assertThat(isolated.runOne(id)).isFalse();
        } finally {
            Thread.interrupted();
        }
        when(out.claim(id)).thenAnswer(inv -> {
            assertThat(isolated.runOne(id)).isFalse();
            isolated.shutdown();
            return java.util.Optional.of(new DispatchOutbox.Claim(id, id, id, false, false));
        });
        assertThat(isolated.runOne(id)).isFalse();
        verify(out, times(1)).claim(id);
        verifyNoInteractions(tx);
    }

    @Test
    void badDeploymentConfigurationAndRebindingAreRejected() throws Exception {
        assertThatThrownBy(() -> new DispatchOutbox(null, null, null, null, clock, "INVALID!", "LIVE"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new DispatchOutbox(null, null, null, null, clock, "default", "OTHER"))
                .isInstanceOf(IllegalArgumentException.class);
        var p = fixture();
        var a = callAttemptRepository.findById(id(p, "callAttemptId")).orElseThrow();
        assertThatThrownBy(() -> a.bindLiveOrderVersion(1)).isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> a.markSending(OffsetDateTime.now(clock))).isInstanceOf(IllegalStateException.class);
        jdbc.update("update call_dispatches set provider_account='another' where attempt_id=?", a.getId());
        assertThat(signed(p).path("decision").asText()).isEqualTo("REJECTED");
        assertThat(confirmations(p)).isZero();
    }

    @Test
    void noEarlyReservationBeforeTheCommittedSendOrForWrongAttempt() throws Exception {
        var p = fixture();
        var a = admitted("VOICE_SERVICE");
        var s = callSessionRepository.findById(a.getCallSession().getId()).orElseThrow();
        var early = p.deepCopy().put("callSessionId", s.getId().toString())
                .put("orderId", s.getOrder().getId().toString()).put("merchantId", a.getMerchantId().toString())
                .put("providerCallId", "voice-default-" + a.getId()).put("roomName", "northstar-cod-default-" + a.getId());
        assertThat(signed(early).path("decision").asText()).isEqualTo("REJECTED");
        early.put("callAttemptId", a.getId().toString());
        assertThat(signed(early).path("decision").asText()).isEqualTo("REJECTED");
        early.put("schemaVersion", 3);
        assertThat(signed(early).path("decision").asText()).isEqualTo("REJECTED");
        assertThat(jdbc.queryForObject("select count(*) from call_events where webhook_event_id=?",
                Integer.class, p.get("eventId").asText())).isZero();
    }

    @Test
    void stoppedUncertainCallAndChangedDigestCannotCauseAnotherOrigin() throws Exception {
        var a = admitted("VOICE_SERVICE");
        var claim = outbox.claim(a.getId()).orElseThrow();
        var b = admitted("VOICE_SERVICE");
        var swapped = new DispatchOutbox.Claim(a.getId(), b.getCallSession().getId(), claim.token(), false, false);
        assertThat(coordinator.prepare(swapped)).isEmpty();
        coordinator.prepare(claim).orElseThrow();
        jdbc.update("update call_sessions set status='STOPPED' where id=?", claim.session());
        coordinator.finish(claim, VoiceDispatchResult.ambiguousTimeout("VOICE_SERVICE", "lost"));
        due(a);
        jdbc.update("update call_dispatches set payload_digest='changed' where attempt_id=?", a.getId());
        worker.runOne(a.getId());
        assertThat(state(a)).isEqualTo("REVIEW");
        assertThat(callSessionRepository.findById(claim.session()).orElseThrow().getStatus().name()).isEqualTo("STOPPED");
        verify(provider, never()).lookup(any());
    }

    @Test
    void manualAdmissionCannotBypassWindowOrDisabledMerchant() throws Exception {
        var a = admitted("VOICE_SERVICE");
        UUID id = a.getCallSession().getId();
        jdbc.update("update call_sessions set status='QUEUED' where id=?", id);
        jdbc.update("update calling_configurations set enabled=false where merchant_id=?", a.getMerchantId());
        action(id, "retry", fixtureToken, 422);
        workflow.dispatchDueQueuedSessions(10);
        jdbc.update("update call_sessions set next_attempt_at=null,max_attempts=1 where id=?", id);
        jdbc.update("update calling_configurations set enabled=true where merchant_id=?", a.getMerchantId());
        action(id, "retry", fixtureToken, 422);
        workflow.dispatchDueQueuedSessions(10);
        jdbc.update("update call_sessions set next_attempt_at=null,max_attempts=3 where id=?", id);
        jdbc.update("update calling_configurations set dnd_start_hour_ist=13 where merchant_id=?", a.getMerchantId());
        action(id, "retry", fixtureToken, 200);
        var deferred = callSessionRepository.findById(id).orElseThrow();
        assertThat(deferred.getNextAttemptAt()).isAfter(OffsetDateTime.now(clock));
        assertThat(deferred.getAttemptCount()).isOne();
        verify(provider, never()).initiateCall(any());
    }

    @Test
    void schedulerBoundsWorkAndIsolatesStageFailures() {
        var service = mock(CallingWorkflowService.class);
        var fake = mock(DispatchWorker.class);
        var settings = new CallingProperties(true, "SANDBOX", null, null, true, null, 100, null);
        var scheduler = new CallingQueueScheduler(settings, service, fake);
        when(service.dispatchDueQueuedSessions(50)).thenThrow(new IllegalStateException());
        when(fake.runOne(null)).thenReturn(true);
        scheduler.processQueueAndTimeouts();
        verify(fake, times(50)).runOne(null);
        verify(service).sweepTimedOutActiveSessions(50);
        when(fake.runOne(null)).thenReturn(false);
        scheduler.processQueueAndTimeouts();
        verify(fake, times(51)).runOne(null);
        for (boolean enabled : new boolean[]{false, true}) {
            var disabled = new CallingProperties(enabled, "SANDBOX", null, null, false, null, 1, null);
            new CallingQueueScheduler(disabled, service, fake).processQueueAndTimeouts();
        }
        verify(fake, times(51)).runOne(null);
    }

    @Autowired com.ordexa.calling.repository.CallingConfigurationRepository callingConfigRepository;
    @Autowired com.ordexa.calling.repository.CustomerCallingPreferenceRepository preferenceRepository;
    @Autowired jakarta.persistence.EntityManager entityManager;
    @Autowired org.springframework.transaction.PlatformTransactionManager txManager;

    @Test
    void operatorStopEscalationOptOutSiblingAndWeakAccountsFailClosedImmediately() throws Exception {
        assertThatThrownBy(() -> new DispatchOutbox(null, null, null, null, clock, "a", "LIVE"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new DispatchOutbox(null, null, null, null, clock, null, "DRY_RUN"))
                .isInstanceOf(IllegalArgumentException.class);

        String token = registerAndLoginMerchant("optout-multi", "VOICE_SERVICE");
        var o1 = createOrder(token, "ORD-OPT-101", "9811007777", "COD", "499", "Test lane 100");
        var o2 = createOrder(token, "ORD-OPT-102", "9811007777", "COD", "699", "Test lane 100");
        var s1 = callSessionRepository.findByMerchantIdAndOrder_Id(id(o1, "merchantId"), id(o1, "id")).orElseThrow();
        var s2 = callSessionRepository.findByMerchantIdAndOrder_Id(id(o2, "merchantId"), id(o2, "id")).orElseThrow();
        var a1 = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(s1.getId()).orElseThrow();
        var a2 = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(s2.getId()).orElseThrow();

        // Operator stops s1 with optOutCustomer=true while s1 is READY -> immediately cancels s1 READY row,
        // and revokes s2 before dialing when worker claims s2!
        mockMvc.perform(post("/api/v1/calling/sessions/{id}/stop", s1.getId())
                .header("Authorization", "Bearer " + token)
                .contentType("application/json")
                .content("{\"reason\":\"Buyer requested DNC\",\"optOutCustomer\":true}"))
                .andExpect(status().isOk());
        assertThat(state(a1)).isEqualTo("CANCELLED");
        worker.runOne(a2.getId());
        assertThat(state(a2)).isEqualTo("CANCELLED");

        // Operator escalate on a READY session immediately cancels its READY outbox row
        var o3 = createOrder(token, "ORD-ESC-103", "9811008888", "COD", "899", "Test lane 100");
        var s3 = callSessionRepository.findByMerchantIdAndOrder_Id(id(o3, "merchantId"), id(o3, "id")).orElseThrow();
        var a3 = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(s3.getId()).orElseThrow();
        action(s3.getId(), "escalate", token, 200);
        assertThat(state(a3)).isEqualTo("CANCELLED");

        // Weak/missing/placeholder webhookSecret fails closed before LIVE dispatch
        for (String badSecret : new String[]{null, "short-secret", "northstar-dev-placeholder-32-character-secret"}) {
            var oWeak = createOrder(token, "ORD-WK-" + UUID.randomUUID().toString().substring(0, 6), "9811009999", "COD", "599", "Test lane 100");
            var sWeak = callSessionRepository.findByMerchantIdAndOrder_Id(id(oWeak, "merchantId"), id(oWeak, "id")).orElseThrow();
            var aWeak = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(sWeak.getId()).orElseThrow();
            var claimWeak = outbox.claim(aWeak.getId()).orElseThrow();
            var weakSettings = new CallingProperties(true, "VOICE_SERVICE", "default", "http://127.0.0.1:1",
                    badSecret, false, 15000L, 50, 8);
            var weakCoord = new DispatchCoordinator(outbox, callSessionRepository, callAttemptRepository,
                    callingConfigRepository, preferenceRepository, entityManager, weakSettings, java.util.List.of(provider), clock);
            new org.springframework.transaction.support.TransactionTemplate(txManager).executeWithoutResult(tx ->
                    assertThat(weakCoord.prepare(claimWeak)).isEmpty());
            assertThat(state(aWeak)).isEqualTo("CANCELLED");
        }

        // Sibling active/ambiguous dispatch blocks a second attempt on the same session
        var pBusy = fixture().put("outcome", "BUSY");
        pBusy.remove("transcriptTurns");
        assertThat(signed(pBusy).path("reason").asText()).isEqualTo("TELEPHONY_RESULT");
        UUID sidSibling = id(pBusy, "callSessionId");
        UUID firstAttemptId = id(pBusy, "callAttemptId");
        jdbc.update("update call_sessions set next_attempt_at=? where id=?", OffsetDateTime.now(clock), sidSibling);
        action(sidSibling, "retry", fixtureToken, 200);
        var secondAttempt = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(sidSibling).orElseThrow();
        jdbc.update("update call_dispatches set state='UNKNOWN', due_at=current_timestamp where attempt_id=?", firstAttemptId);
        worker.runOne(secondAttempt.getId());
        assertThat(state(secondAttempt)).isEqualTo("CANCELLED");
    }
}
