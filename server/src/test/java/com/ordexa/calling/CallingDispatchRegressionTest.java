package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.integration.VoiceDispatchResult;
import com.ordexa.calling.service.CallingWorkflowService;
import java.time.OffsetDateTime;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:dispatch_red;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1")
@Import(CallingCallbackFixture.Daytime.class)
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CallingDispatchRegressionTest extends CallingCallbackFixture {
    @Autowired CallingWorkflowService workflow;
    @Autowired PlatformTransactionManager transactions;

    protected CallSession order(String token) throws Exception {
        var o = createOrder(token, "TEST-123456", "9811001101", "COD", "499", "Test lane 100");
        return callSessionRepository.findByMerchantIdAndOrder_Id(id(o, "merchantId"), id(o, "id")).orElseThrow();
    }

    private void drain(CallSession s) {
        var a = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(s.getId()).orElseThrow();
        assertThat(worker.runOne(a.getId())).isTrue();
    }

    protected CallSession scheduled() throws Exception {
        String token = registerAndLoginMerchant("scheduled", "VOICE_SERVICE");
        var res = mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                .get("/api/v1/calling/configuration").header("Authorization", "Bearer " + token))
                .andReturn().getResponse();
        UUID merchant = id(objectMapper.readTree(res.getContentAsString()).get("data"), "merchantId");
        jdbc.update("update calling_configurations set dnd_start_hour_ist=13 where merchant_id=?", merchant);
        var s = order(token);
        jdbc.update("update calling_configurations set dnd_start_hour_ist=23 where merchant_id=?", merchant);
        jdbc.update("update call_sessions set next_attempt_at=? where id=?", OffsetDateTime.now(clock), s.getId());
        return s;
    }

    @Test
    void queuedOptOutIsHonored() throws Exception {
        var s = scheduled();
        var pref = new com.ordexa.calling.entity.CustomerCallingPreference(s.getMerchantId(), s.getCustomer().getId());
        pref.markOptedOut("synthetic", OffsetDateTime.now(clock));
        preferences.save(pref);
        workflow.dispatchDueQueuedSessions(50);
        drain(s);
        verify(provider, never()).initiateCall(any());
    }

    @Autowired com.ordexa.calling.repository.CustomerCallingPreferenceRepository preferences;

    @Test
    void concurrentSchedulersDoNotDialTwice() throws Exception {
        var s = scheduled();
        var rendezvous = new java.util.concurrent.CyclicBarrier(2);
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        doAnswer(inv -> {
            calls.incrementAndGet();
            return new VoiceDispatchResult(true, false, "VOICE_SERVICE", "fake", "room", true, null);
        }).when(provider).initiateCall(any());
        var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            var a = pool.submit(() -> { rendezvous.await(); return workflow.dispatchDueQueuedSessions(50); });
            var b = pool.submit(() -> { rendezvous.await(); return workflow.dispatchDueQueuedSessions(50); });
            pool.shutdown();
            assertThat(pool.awaitTermination(12, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            drain(s);
            assertThat(calls.get()).isOne();
            assertThat(a.get() + b.get()).isOne();
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void rollbackNeverCallsProvider() throws Exception {
        String token = registerAndLoginMerchant("rollback", "VOICE_SERVICE");
        int count = jdbc.queryForObject("select count(*) from call_dispatches", Integer.class);
        clearInvocations(provider);
        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            try { order(token); } catch (Exception e) { throw new AssertionError(e); }
            assertThat(jdbc.queryForObject("select count(*) from call_dispatches", Integer.class)).isEqualTo(count + 1);
            tx.setRollbackOnly();
        });
        assertThat(jdbc.queryForObject("select count(*) from call_dispatches", Integer.class)).isEqualTo(count);
        verify(provider, never()).initiateCall(any());
    }

    @Test
    void providerSeesCommittedAttemptOutsideTransaction() throws Exception {
        String token = registerAndLoginMerchant("dispatch", "VOICE_SERVICE");
        var outside = new AtomicBoolean();
        var visible = new AtomicBoolean();
        doAnswer(inv -> {
            var cmd = inv.getArgument(0, com.ordexa.calling.integration.VoiceDispatchCommand.class);
            outside.set(!TransactionSynchronizationManager.isActualTransactionActive());
            visible.set(callAttemptRepository.existsById(cmd.callAttemptId()));
            return new VoiceDispatchResult(true, false, "VOICE_SERVICE", "fake", "room", true, null);
        }).when(provider).initiateCall(any());
        var s = order(token);
        drain(s);
        verify(provider).initiateCall(any());
        assertThat(visible.get()).as("attempt committed before network").isTrue();
        assertThat(outside.get()).isTrue();
    }

    @Test
    void lostResponseMustNotFabricateNoAnswerAndRetry() throws Exception {
        doReturn(VoiceDispatchResult.ambiguousTimeout("VOICE_SERVICE", "lost")).when(provider).initiateCall(any());
        var s = order(registerAndLoginMerchant("timeout", "VOICE_SERVICE"));
        jdbc.update("update call_sessions set last_attempt_at=? where id=?", OffsetDateTime.now(clock).minusMinutes(6), s.getId());
        drain(s);
        jdbc.update("update call_sessions set last_attempt_at=? where id=?", OffsetDateTime.now(clock).minusMinutes(6), s.getId());
        workflow.sweepTimedOutActiveSessions(50);
        var current = callSessionRepository.findById(s.getId()).orElseThrow();
        assertThat(current.getNextAttemptAt()).isNull();
        assertThat(current.getFinalOutcome()).isNull();
    }

    @Test
    void changedEligibilityBeforeDialStopsDispatch() throws Exception {
        String token = registerAndLoginMerchant("revoked", "VOICE_SERVICE");
        var s = order(token);
        jdbc.update("update orders set order_status='CANCELLED' where merchant_id=?", s.getMerchantId());
        drain(s);
        verify(provider, never()).initiateCall(any());
    }
}
