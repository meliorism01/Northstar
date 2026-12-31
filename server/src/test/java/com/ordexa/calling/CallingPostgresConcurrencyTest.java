package com.ordexa.calling;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import com.ordexa.testing.PostgresTestEnv;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.persistence.EntityManager;
import java.sql.DriverManager;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataAccessException;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(properties = "spring.datasource.driver-class-name=org.postgresql.Driver")
@Import(CallingCallbackFixture.Daytime.class)
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CallingPostgresConcurrencyTest extends CallingCallbackFixture {
    private static final String PG_URL = PostgresTestEnv.url();
    private static final String PG_USER = PostgresTestEnv.username();
    private static final String PG_PASS = PostgresTestEnv.password();

    @DynamicPropertySource
    static void postgresProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> PG_URL);
        registry.add("spring.datasource.username", () -> PG_USER);
        registry.add("spring.datasource.password", () -> PG_PASS);
    }

    @Autowired PlatformTransactionManager transactions;

    @BeforeAll
    static void localDatabase() {
        PostgresTestEnv.ensureReachable(
                PG_URL,
                PG_USER,
                PG_PASS,
                PostgresTestEnv.isRequired(),
                "Dedicated native PostgreSQL test database unavailable");
    }

    @Test
    void concurrentReplayAppliesOnce() throws Exception {
        var p = fixture();
        assertThat(race(p, p.deepCopy())).containsExactlyInAnyOrder("AUTHORIZED", "DUPLICATE");
        assertThat(confirmations(p)).isOne();
        assertThat(orderStatus(p)).isEqualTo("CONFIRMED");
    }

    @Test
    void concurrentConflictCannotCancelOrOverwrite() throws Exception {
        var p = fixture();
        var other = p.deepCopy().put("eventId", UUID.randomUUID().toString()).put("outcome", "CANCELLATION_REQUESTED");
        ((ObjectNode) other.at("/transcriptTurns/3")).put("text", "Order cancel kar do");
        var decisions = race(p, other);
        assertThat(decisions).contains("STALE_OR_CONFLICTING");
        boolean confirmed = decisions.contains("AUTHORIZED");
        if (!confirmed) assertThat(decisions).contains("REQUIRES_HUMAN_REVIEW");
        assertThat(orderStatus(p)).isEqualTo(confirmed ? "CONFIRMED" : "CREATED");
        assertThat(confirmations(p)).isEqualTo(confirmed ? 1 : 0);
    }

    private Set<String> race(ObjectNode first, ObjectNode second) throws Exception {
        var barrier = new CyclicBarrier(2);
        var pool = Executors.newFixedThreadPool(2);
        try {
            var left = pool.submit(() -> {
                barrier.await(10, TimeUnit.SECONDS);
                return signed(first).get("decision").asText();
            });
            var right = pool.submit(() -> {
                barrier.await(10, TimeUnit.SECONDS);
                return signed(second).get("decision").asText();
            });
            return Set.of(left.get(30, TimeUnit.SECONDS), right.get(30, TimeUnit.SECONDS));
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void databaseFailureAfterFlushRollsBackAllEffectsAndPermitsRetry() throws Exception {
        var p = fixture();
        assertThatThrownBy(() -> new TransactionTemplate(transactions).executeWithoutResult(status -> {
            try {
                assertThat(signed(p).get("applied").asBoolean()).isTrue();
            } catch (Exception e) {
                throw new AssertionError(e);
            }
            entityManager.flush();
            assertThat(confirmations(p)).isOne();
            jdbc.queryForObject("select 1/0", Integer.class);
        })).isInstanceOf(DataAccessException.class);
        assertThat(orderStatus(p)).isEqualTo("CREATED");
        assertThat(confirmations(p)).isZero();
        assertThat(jdbc.queryForObject("select count(*) from call_events where webhook_event_id=?",
                Integer.class, p.get("eventId").asText())).isZero();
        assertThat(jdbc.queryForObject("select count(*) from customer_behavioural_events where order_id=? " +
                "and event_type='CALL_VERIFICATION_CONFIRMED'", Integer.class, id(p, "orderId"))).isZero();
        assertThat(signed(p).get("applied").asBoolean()).isTrue();
    }

    @Autowired EntityManager entityManager;
}
