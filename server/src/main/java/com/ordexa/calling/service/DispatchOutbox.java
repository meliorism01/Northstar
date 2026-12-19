package com.ordexa.calling.service;

import static com.ordexa.calling.service.DispatchState.*;

import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.entity.CallEvent;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.integration.VoiceDispatchCommand;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.repository.CallEventRepository;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Shares the JPA transaction and connection. Claim never waits on a session lock. */
@Component
@Transactional(propagation = Propagation.MANDATORY)
public class DispatchOutbox {
    private static final Logger log = LoggerFactory.getLogger(DispatchOutbox.class);
    static final int MAX_CHECKS = 3;
    private final JdbcTemplate db;
    private final CallEventRepository events;
    private final MeterRegistry metrics;
    private final WebhookSignatureVerifier signer;
    private final Clock clock;
    private final String account;
    private final String mode;
    private final String timeSql;

    public DispatchOutbox(JdbcTemplate db, CallEventRepository events, MeterRegistry metrics,
                          WebhookSignatureVerifier signer, Clock clock,
                          @Value("${ordexa.calling.provider-account:default}") String account,
                          @Value("${ordexa.calling.dispatch-mode:DRY_RUN}") String mode) {
        this.db = db;
        this.events = events;
        this.metrics = metrics;
        this.signer = signer;
        this.clock = clock;
        this.account = account;
        this.mode = mode;
        if (account == null || !account.matches("[a-z0-9][a-z0-9_-]{1,31}")
                || !List.of("LIVE", "DRY_RUN").contains(mode)) {
            throw new IllegalArgumentException("Invalid calling account or mode");
        }
        // PostgreSQL CURRENT_TIMESTAMP is fixed at transaction start, potentially before a lock wait.
        timeSql = db.execute((ConnectionCallback<String>) connection ->
                "PostgreSQL".equals(connection.getMetaData().getDatabaseProductName())
                        ? "select clock_timestamp()" : "select current_timestamp");
    }

    public record Claim(UUID attempt, UUID session, UUID token, boolean lookup, boolean exhausted) {}

    record Row(UUID attempt, UUID session, UUID merchant, DispatchState state, UUID token, int checks,
               String digest, long version, OffsetDateTime due) {}

    private Row read(ResultSet rs, int index) throws SQLException {
        return new Row(rs.getObject("attempt_id", UUID.class), rs.getObject("session_id", UUID.class),
                rs.getObject("merchant_id", UUID.class), DispatchState.valueOf(rs.getString("state")),
                rs.getObject("lease_token", UUID.class), rs.getInt("checks"), rs.getString("payload_digest"),
                rs.getLong("order_version"), rs.getObject("due_at", OffsetDateTime.class));
    }

    OffsetDateTime now() { return db.queryForObject(timeSql, OffsetDateTime.class); }

    VoiceDispatchCommand command(CallSession s, CallAttempt a) {
        return new VoiceDispatchCommand(s.getMerchantId(), s.getId(), a.getId(), a.getAttemptNumber(),
                a.getIdempotencyKey(), s.getOrder().getId(), s.getOrder().getOrderNumber(), s.getPhoneNumber(),
                a.getLanguage(), account, "SANDBOX".equals(a.getProvider()) ? "SANDBOX" : mode);
    }

    String digest(VoiceDispatchCommand cmd) {
        return signer.computeSignature(0, "dispatch-v1|" + cmd.merchantId() + "|" + cmd.callSessionId()
                + "|" + cmd.callAttemptId() + "|" + cmd.attemptNumber() + "|" + cmd.idempotencyKey()
                + "|" + cmd.orderId() + "|" + cmd.phoneNumber() + "|" + cmd.language()
                + "|" + cmd.providerAccount() + "|" + cmd.dispatchMode());
    }

    void admit(CallSession s, CallAttempt a) {
        var cmd = command(s, a);
        db.update("""
                insert into call_dispatches(attempt_id,session_id,merchant_id,request_key,provider_account,
                    dispatch_mode,payload_digest,order_version,state,reason,due_at)
                values(?,?,?,?,?,?,?,?,'READY','ADMITTED',current_timestamp)
                """, a.getId(), s.getId(), s.getMerchantId(), a.getIdempotencyKey(), account,
                cmd.dispatchMode(), digest(cmd), s.getOrder().getVersion());
        observe(a.getId(), READY, "ADMITTED");
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public Optional<Claim> claim(UUID target) {
        var time = now();
        String query = "select * from call_dispatches where due_at <= ? "
                + (target == null ? "" : "and attempt_id=? ")
                + "order by due_at, attempt_id limit 1 for update skip locked";
        var candidates = db.query(query, this::read, target == null ? new Object[]{time} : new Object[]{time, target});
        return candidates.stream().findFirst().map(row -> {
            boolean lookup = row.state != READY && row.state != CLAIMED;
            UUID token = UUID.randomUUID();
            String reason = switch (row.state) {
                case READY -> "CLAIMED";
                case UNKNOWN -> "RECONCILING";
                default -> "LEASE_RECOVERED";
            };
            move(row, lookup ? CHECKING : CLAIMED, reason, token, time.plusSeconds(30));
            return new Claim(row.attempt, row.session, token, lookup, row.checks >= MAX_CHECKS);
        });
    }

    // Session must be locked first. Holding this row lock fences the transition through commit.
    Optional<Row> owned(Claim claim, DispatchState expected) {
        return db.query("select * from call_dispatches where attempt_id=? for update", this::read, claim.attempt)
                .stream().filter(row -> row.state == expected && claim.token.equals(row.token)
                        && claim.session.equals(row.session) && row.due.isAfter(now())).findFirst();
    }

    void move(Row row, DispatchState state, String reason, UUID token, OffsetDateTime due) {
        row.state.requireTransitionTo(state);
        int checks = state == CHECKING ? Math.min(MAX_CHECKS, row.checks + 1) : row.checks;
        db.update("""
                update call_dispatches set state=?,reason=?,lease_token=?,due_at=?,checks=?,updated_at=?
                where attempt_id=?
                """, state.name(), reason, token, due, checks, now(), row.attempt);
        events.save(new CallEvent(row.merchant, row.session, row.attempt, null, "DISPATCH_" + state,
                "DISPATCHER", reason, OffsetDateTime.now(clock)));
        observe(row.attempt, state, reason);
    }

    void cancelReadyForSession(UUID sessionId, OffsetDateTime now, String reason) {
        var rows = db.query("select * from call_dispatches where session_id=? and state='READY' for update",
                this::read, sessionId);
        for (var row : rows) {
            move(row, CANCELLED, reason, null, null);
            db.update("""
                    update call_attempts set status='FAILED', failure_reason=?, ended_at=?
                    where id=? and ended_at is null
                    """, reason, now, row.attempt);
        }
    }

    private void observe(UUID attempt, DispatchState state, String reason) {
        log.info("calling attempt={} state={} reason={}", attempt, state, reason);
        metrics.counter("calling.dispatch.transitions", "state", state.name(), "reason", reason).increment();
    }

    boolean pending(VoiceDispatchCommand cmd) {
        return db.queryForObject("""
                select count(*) from call_dispatches where attempt_id=? and session_id=? and merchant_id=?
                and provider_account=? and dispatch_mode='LIVE' and state in ('IN_FLIGHT','UNKNOWN','CHECKING')
                """, Integer.class, cmd.callAttemptId(), cmd.callSessionId(), cmd.merchantId(), account) == 1;
    }

    boolean hasActiveOrAmbiguousSibling(UUID sessionId, UUID attemptId) {
        return db.queryForObject("""
                select count(*) from call_dispatches d join call_attempts a on d.attempt_id=a.id
                where d.session_id=? and d.attempt_id<>?
                and (d.state in ('CLAIMED','IN_FLIGHT','UNKNOWN','CHECKING','REVIEW')
                     or (d.state='ACCEPTED' and a.ended_at is null))
                """, Integer.class, sessionId, attemptId) > 0;
    }

    boolean canScheduleCallback(CallSession s) {
        if (s.getAttemptCount() == 0) {
            return true;
        }
        return db.queryForObject("""
                select count(*) from call_dispatches d join call_attempts a on d.attempt_id=a.id
                where d.session_id=? and d.merchant_id=? and a.attempt_number=? and d.state='ACCEPTED'
                and a.status='COMPLETED' and a.ended_at is not null
                """, Integer.class, s.getId(), s.getMerchantId(), s.getAttemptCount()) == 1
                && db.queryForObject("""
                        select count(*) from call_dispatches d join call_attempts a on d.attempt_id=a.id
                        where d.session_id=? and (d.state in ('CLAIMED','IN_FLIGHT','UNKNOWN','CHECKING','REVIEW')
                             or (d.state='ACCEPTED' and a.ended_at is null))
                        """, Integer.class, s.getId()) == 0;
    }

    boolean canRetry(CallSession s) {
        // V12 transport failures and timeout sweeps could manufacture a retry without a real outcome.
        // Operator-authorized callbacks (SCHEDULED in call_business_actions on a COMPLETED attempt) are also permitted.
        return db.queryForObject("""
                select count(*) from call_dispatches d join call_attempts a on d.attempt_id=a.id
                where d.session_id=? and d.merchant_id=? and a.attempt_number=? and d.state='ACCEPTED'
                and a.ended_at is not null
                and (a.outcome in ('NO_ANSWER','BUSY','CALL_FAILED')
                     or (a.status='COMPLETED' and exists (
                         select 1 from call_business_actions ba
                         where ba.call_session_id=d.session_id
                           and ba.merchant_id=d.merchant_id
                           and ba.status in ('SCHEDULED','APPROVED'))))
                """, Integer.class, s.getId(), s.getMerchantId(), s.getAttemptCount()) == 1;
    }

    boolean accountMatches(UUID attempt) {
        return db.queryForObject("""
                select count(*) from call_dispatches where attempt_id=? and provider_account<>?
                """, Integer.class, attempt, account) == 0;
    }

    boolean exists(UUID attempt) {
        return db.queryForObject("select count(*) from call_dispatches where attempt_id=?", Integer.class, attempt) > 0;
    }
}
