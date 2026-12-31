package com.ordexa.calling;

import static org.assertj.core.api.Assertions.*;
import com.ordexa.testing.PostgresTestEnv;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.integration.*;
import com.ordexa.calling.service.*;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.time.Clock;
import java.util.UUID;
import java.util.concurrent.*;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.RepeatedTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

@SpringBootTest(properties = "spring.datasource.driver-class-name=org.postgresql.Driver")
class CallingDispatchPostgresTest extends CallingDispatchRegressionTest {
    private static final String PHASE2C_PASSWORD = System.getenv("NORTHSTAR_PHASE2C_DB_PASSWORD");
    private static final boolean USE_PHASE2C_LEGACY =
            PHASE2C_PASSWORD != null && System.getenv("NORTHSTAR_TEST_PG_URL") == null;
    private static final String PASSWORD = USE_PHASE2C_LEGACY ? PHASE2C_PASSWORD : PostgresTestEnv.password();
    private static final String USER = USE_PHASE2C_LEGACY ? "northstar_phase0_app" : PostgresTestEnv.username();
    private static final String URL = USE_PHASE2C_LEGACY
            ? "jdbc:postgresql://127.0.0.1:5433/northstar_phase2c"
            : PostgresTestEnv.url();
    private static final String SCHEMA = USE_PHASE2C_LEGACY ? "public" : "dispatch_" + UUID.randomUUID().toString().replace("-", "");

    @DynamicPropertySource
    static void nativeDatabase(DynamicPropertyRegistry r) {
        r.add("spring.datasource.url", () -> URL + "?currentSchema=" + SCHEMA);
        r.add("spring.datasource.username", () -> USER);
        r.add("spring.datasource.password", () -> PASSWORD);
        r.add("spring.flyway.schemas", () -> SCHEMA);
    }

    @BeforeAll
    static void localOnly() {
        PostgresTestEnv.ensureReachable(
                URL,
                USER,
                PASSWORD,
                USE_PHASE2C_LEGACY || PostgresTestEnv.isRequired(),
                "Dedicated native PostgreSQL unavailable");
    }

    @Autowired DispatchOutbox outbox;
    @Autowired DispatchCoordinator coordinator;

    private UUID ready() throws Exception {
        var s = order(registerAndLoginMerchant("race", "VOICE_SERVICE"));
        var id = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(s.getId()).orElseThrow().getId();
        assertThat(state(id)).isEqualTo("READY");
        return id;
    }

    private String state(UUID id) {
        return jdbc.queryForObject("select state from call_dispatches where attempt_id=?", String.class, id);
    }

    private void expire(UUID id) {
        jdbc.update("update call_dispatches set due_at=current_timestamp - interval '1 second' where attempt_id=?", id);
    }

    @RepeatedTest(5)
    void twoSchedulersAndEightWorkers() throws Exception {
        super.concurrentSchedulersDoNotDialTwice();
        clearInvocations(provider);
        UUID id = ready();
        var barrier = new CyclicBarrier(8);
        var pool = Executors.newFixedThreadPool(8);
        try {
            var tasks = new java.util.ArrayList<Future<Boolean>>();
            for (int i = 0; i < 8; i++) {
                var replica = new DispatchWorker(outbox, coordinator);
                tasks.add(pool.submit(() -> {
                    barrier.await(5, TimeUnit.SECONDS);
                    return replica.runOne(id);
                }));
            }
            int wins = 0;
            for (var result : tasks) if (result.get(10, TimeUnit.SECONDS)) wins++;
            assertThat(wins).isOne();
        } finally {
            pool.shutdownNow();
        }
        verify(provider, times(1)).initiateCall(any());
        assertThat(state(id)).isEqualTo("ACCEPTED");
    }

    @Test
    void committedIntentSurvivesShutdownAndAbandonedClaim() throws Exception {
        UUID id = ready();
        var stopped = new DispatchWorker(outbox, coordinator);
        stopped.shutdown();
        assertThat(stopped.runOne(id)).isFalse();
        var first = outbox.claim(id).orElseThrow();
        assertThat(worker.runOne(id)).isFalse();
        expire(id);
        var current = outbox.claim(id).orElseThrow();
        assertThat(current.token()).isNotEqualTo(first.token());
        assertThat(coordinator.prepare(first)).isEmpty();
        assertThat(coordinator.prepare(current)).isPresent();
        assertThat(coordinator.prepare(current)).isEmpty();
        // Simulate death immediately before sending. A new process cannot prove that nothing happened.
        expire(id);
        doThrow(new IllegalStateException("lookup disconnected")).when(provider).lookup(any());
        for (int i = 0; i < 3; i++) {
            assertThat(new DispatchWorker(outbox, coordinator).runOne(id)).isTrue();
            if (i < 2) expire(id);
        }
        assertThat(state(id)).isEqualTo("REVIEW");
        assertThat(worker.runOne(id)).isFalse();
        verify(provider, times(3)).lookup(any());
        verify(provider, never()).initiateCall(any());
        assertThat(callSessionRepository.findById(first.session()).orElseThrow().isDoNotCallFurther()).isTrue();
    }

    @Test
    void staleFinalizerLosesBeforeAndAfterRecovery() throws Exception {
        UUID id = ready();
        var old = outbox.claim(id).orElseThrow();
        var work = coordinator.prepare(old).orElseThrow();
        var accepted = provider.initiateCall(work.command());
        expire(id);
        assertThat(coordinator.finish(old, accepted)).isFalse();
        var current = outbox.claim(id).orElseThrow();
        assertThat(current.lookup()).isTrue();
        assertThat(coordinator.finish(old, accepted)).isFalse();
        expire(id);
        doReturn(accepted).when(provider).lookup(work.command());
        assertThat(worker.runOne(id)).isTrue();
        assertThat(coordinator.finish(old, VoiceDispatchResult.rejected("VOICE_SERVICE", "late"))).isFalse();
        assertThat(state(id)).isEqualTo("ACCEPTED");
        assertThat(callAttemptRepository.findById(id).orElseThrow().getProviderCallId()).isEqualTo(accepted.providerCallId());
        verify(provider, times(1)).initiateCall(any());
    }

    @Test
    void constraintsAndFailedFinalizationPreserveInFlight() throws Exception {
        UUID id = ready();
        for (String sql : new String[]{
                "insert into call_dispatches select * from call_dispatches where attempt_id=?",
                "update call_dispatches set state='FUTURE' where attempt_id=?",
                "update call_dispatches set merchant_id=gen_random_uuid() where attempt_id=?",
                "update call_dispatches set request_key='tamper' where attempt_id=?",
                "update call_dispatches set state='CLAIMED' where attempt_id=?"}) {
            assertThatThrownBy(() -> jdbc.update(sql, id)).isInstanceOf(DataIntegrityViolationException.class);
        }
        var claim = outbox.claim(id).orElseThrow();
        var work = coordinator.prepare(claim).orElseThrow();
        var accepted = provider.initiateCall(work.command());
        // Force a real PostgreSQL varchar failure while committing the result.
        var invalid = VoiceDispatchResult.accepted("VOICE_SERVICE", "x".repeat(129), "room");
        assertThatThrownBy(() -> coordinator.finish(claim, invalid)).isInstanceOf(DataIntegrityViolationException.class);
        assertThat(state(id)).isEqualTo("IN_FLIGHT");
        assertThat(callAttemptRepository.findById(id).orElseThrow().getProviderCallId()).isNull();
        expire(id);
        doReturn(accepted).when(provider).lookup(work.command());
        worker.runOne(id);
        assertThat(state(id)).isEqualTo("ACCEPTED");
        verify(provider, times(1)).initiateCall(any());
    }

    @Test
    void actualGatewayLostReplyEarlyEvidenceAndReconciliation(@TempDir Path tmp) throws Exception {
        String secret = UUID.randomUUID().toString();
        var builder = new ProcessBuilder("node", "../voice-service/test/fake-gateway.mjs", tmp.resolve("gateway.db").toString());
        builder.environment().put("TEST_SECRET", secret);
        var gateway = builder.start();
        try (var output = gateway.inputReader()) {
            int port = Integer.parseInt(output.readLine());
            var settings = new CallingProperties(true, "VOICE_SERVICE", "http://127.0.0.1:" + port,
                    secret, false, null, null, 3);
            var realTime = Clock.systemUTC();
            var http = new HttpVoiceServiceCallingProvider(settings, new WebhookSignatureVerifier(settings, realTime),
                    objectMapper, realTime);
            String token = registerAndLoginMerchant("e2e", "VOICE_SERVICE");
            var order = createOrder(token, "ORD-123456", "9811001101", "COD", "499", "Test lane 100");
            var s = callSessionRepository.findByMerchantIdAndOrder_Id(id(order, "merchantId"), id(order, "id")).orElseThrow();
            var attempt = callAttemptRepository.findFirstByCallSession_IdOrderByAttemptNumberDesc(s.getId()).orElseThrow();
            UUID id = attempt.getId();
            assertThat(state(id)).isEqualTo("READY");
            var claim = outbox.claim(id).orElseThrow();
            var command = coordinator.prepare(claim).orElseThrow().command();
            var accepted = http.initiateCall(command);
            assertThat(accepted.live()).isTrue();
            assertThat(http.initiateCall(command)).isEqualTo(accepted);
            assertThat(output.readLine()).isEqualTo("fake-origination-1");
            assertThat(output.readLine()).contains("status=202");
            assertThat(output.readLine()).contains("replay=true");
            var p = proposal(order, s.getId(), attempt).put("providerCallId", accepted.providerCallId())
                    .put("roomName", accepted.roomName());
            assertThat(signed(p, false).path("decision").asText()).isEqualTo("REJECTED");
            for (String key : new String[]{"merchantId", "orderId", "callAttemptId", "callSessionId",
                    "providerCallId", "roomName", "provider", "providerAccount", "executionMode"}) {
                var other = p.deepCopy().put(key, switch (key) {
                    case "provider" -> "SANDBOX";
                    case "providerAccount" -> "substituted";
                    case "executionMode" -> "DRY_RUN";
                    case "providerCallId" -> command.liveIdentity().replace("default", "substituted");
                    default -> UUID.randomUUID().toString();
                });
                assertThat(signed(other).path("decision").asText()).isEqualTo("REJECTED");
            }
            for (int i = 0; i < 2; i++) {
                var early = signed(p, true, 202);
                assertThat(early.path("decision").asText()).isEqualTo("PENDING_DISPATCH");
                assertThat(early.path("applied").asBoolean()).isFalse();
            }
            assertThat(signed(p.deepCopy().put("outcome", "BUSY")).path("reason").asText()).isEqualTo("EVENT_CONFLICT");
            assertThat(confirmations(p)).isZero();
            // Discard the successful HTTP reply. Only a signed positive status lookup can recover identity.
            coordinator.finish(claim, VoiceDispatchResult.ambiguousTimeout("VOICE_SERVICE", "lost"));
            assertThat(state(id)).isEqualTo("UNKNOWN");
            expire(id);
            doAnswer(inv -> http.lookup(inv.getArgument(0))).when(provider).lookup(any());
            new DispatchWorker(outbox, coordinator).runOne(id);
            assertThat(output.readLine()).contains("operation=STATUS");
            assertThat(state(id)).isEqualTo("ACCEPTED");
            assertThat(callAttemptRepository.findById(id).orElseThrow().getProviderCallId()).isEqualTo(command.liveIdentity());
            assertThat(confirmations(p)).isZero();
            assertThat(signed(p, false).path("decision").asText()).isEqualTo("REJECTED");
            assertThat(signed(p).path("applied").asBoolean()).isTrue();
            assertThat(signed(p).path("decision").asText()).isEqualTo("DUPLICATE");
            assertThat(confirmations(p)).isOne();
            assertThat(orderStatus(p)).isEqualTo("CONFIRMED");
            assertThat(jdbc.queryForObject("select event_type from call_events where webhook_event_id=?",
                    String.class, p.get("eventId").asText())).isEqualTo("DECISION_AUTHORIZED");
        } finally {
            gateway.destroyForcibly().waitFor(5, TimeUnit.SECONDS);
        }
    }
}
