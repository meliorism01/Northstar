package com.ordexa.calling.service;

import static com.ordexa.calling.service.DispatchState.*;

import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.entity.CallAttempt;
import com.ordexa.calling.entity.CallAttemptStatus;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.entity.CallingConfiguration;
import com.ordexa.calling.entity.CustomerCallingPreference;
import com.ordexa.calling.integration.VoiceCallingProvider;
import com.ordexa.calling.integration.VoiceDispatchCommand;
import com.ordexa.calling.integration.VoiceDispatchResult;
import com.ordexa.calling.repository.CallAttemptRepository;
import com.ordexa.calling.repository.CallBusinessActionRepository;
import com.ordexa.calling.repository.CallSessionRepository;
import com.ordexa.calling.repository.CallingConfigurationRepository;
import com.ordexa.calling.repository.CustomerCallingPreferenceRepository;
import com.ordexa.calling.service.DispatchOutbox.Claim;
import com.ordexa.calling.service.DispatchOutbox.Row;
import com.ordexa.customer.entity.Customer;
import com.ordexa.merchant.entity.Merchant;
import com.ordexa.merchant.entity.MerchantStatus;
import com.ordexa.order.entity.FulfillmentStatus;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.entity.PaymentStatus;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.time.Clock;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Each method is a separate short transaction. Never invoke a provider here. */
@Service
@Transactional(propagation = Propagation.REQUIRES_NEW)
public class DispatchCoordinator {
    private final DispatchOutbox outbox;
    private final CallSessionRepository sessions;
    private final CallAttemptRepository attempts;
    private final CallingConfigurationRepository configs;
    private final CustomerCallingPreferenceRepository preferences;
    private final CallBusinessActionRepository businessActions;
    private final EntityManager em;
    private final CallingProperties settings;
    private final Map<String, VoiceCallingProvider> providers;
    private final Clock clock;
    private final boolean pstnPilotModeActive;

    public DispatchCoordinator(DispatchOutbox outbox, CallSessionRepository sessions, CallAttemptRepository attempts,
                               CallingConfigurationRepository configs, CustomerCallingPreferenceRepository preferences,
                               EntityManager em, CallingProperties settings, List<VoiceCallingProvider> providers, Clock clock) {
        this(outbox, sessions, attempts, configs, preferences, null, em, settings, providers, clock, false);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public DispatchCoordinator(DispatchOutbox outbox, CallSessionRepository sessions, CallAttemptRepository attempts,
                               CallingConfigurationRepository configs, CustomerCallingPreferenceRepository preferences,
                               @org.springframework.beans.factory.annotation.Autowired(required = false)
                               CallBusinessActionRepository businessActions,
                               EntityManager em, CallingProperties settings, List<VoiceCallingProvider> providers, Clock clock,
                               @org.springframework.beans.factory.annotation.Value("${ordexa.calling.pstn-pilot.enabled:false}")
                               boolean pstnPilotModeActive) {
        this.outbox = outbox;
        this.sessions = sessions;
        this.attempts = attempts;
        this.configs = configs;
        this.preferences = preferences;
        this.businessActions = businessActions;
        this.em = em;
        this.settings = settings;
        this.providers = providers.stream().collect(Collectors.toMap(VoiceCallingProvider::providerCode, Function.identity()));
        this.clock = clock;
        this.pstnPilotModeActive = pstnPilotModeActive;
    }

    public record Work(VoiceCallingProvider provider, VoiceDispatchCommand command) {}

    public Optional<Work> prepare(Claim claim) {
        var s = sessions.lockById(claim.session()).orElseThrow();
        var owned = outbox.owned(claim, claim.lookup() ? CHECKING : CLAIMED);
        if (owned.isEmpty()) return Optional.empty();
        var row = owned.get();
        var a = attempts.findById(claim.attempt()).orElseThrow();
        var command = outbox.command(s, a);
        var provider = providers.get(a.getProvider());
        boolean intact = row.digest().equals(outbox.digest(command)) && provider != null;
        if (claim.lookup()) {
            if (!intact || claim.exhausted() || provider.recovery() == VoiceCallingProvider.Recovery.NONE) {
                close(row, s, a, REVIEW, "LOOKUP_UNAVAILABLE");
                return Optional.empty();
            }
            return Optional.of(new Work(provider, command));
        }

        var merchant = em.find(Merchant.class, s.getMerchantId(), LockModeType.PESSIMISTIC_READ);
        var order = em.find(Order.class, s.getOrder().getId(), LockModeType.PESSIMISTIC_READ);
        var customer = em.find(Customer.class, s.getCustomer().getId(), LockModeType.PESSIMISTIC_READ);
        var cfg = configs.lockForOutcome(s.getMerchantId()).orElse(null);
        if (!intact || merchant == null || merchant.getStatus() != MerchantStatus.ACTIVE
                || order == null || customer == null
                || !eligible(s, a, row, command, order, customer, cfg)) {
            close(row, s, a, CANCELLED,
                    pstnPilotModeActive ? "PSTN_PILOT_MODE_BLOCKS_GENERAL_DISPATCH" : "ELIGIBILITY_REVOKED");
            return Optional.empty();
        }
        var now = OffsetDateTime.now(clock);
        var allowed = CallingDndPolicy.adjustForDnd(
                now,
                CallingDndPolicy.resolveZoneOrDefault(cfg.getMerchantTimezone()),
                cfg.getDndStartHourIst(),
                cfg.getDndEndHourIst(),
                cfg.getDndResumeMinuteIst());
        if (allowed.isAfter(now)) {
            outbox.move(row, READY, "DND_DEFERRED", null, outbox.now().plus(Duration.between(now, allowed)));
            s.setNextAttemptAt(allowed);
            return Optional.empty();
        }
        var time = outbox.now();
        if (!row.due().isAfter(time)) return Optional.empty();
        a.markSending(now);
        s.setLastAttemptAt(now);
        s.setNextAttemptAt(null);
        outbox.move(row, IN_FLIGHT, "REQUEST_START", claim.token(), time.plusSeconds(30));
        return Optional.of(new Work(provider, command));
    }

    private boolean eligible(CallSession s, CallAttempt a, Row row, VoiceDispatchCommand command,
                             Order order, Customer customer, CallingConfiguration cfg) {
        String secret = settings.webhookSecret();
        boolean liveKeyOk = !"LIVE".equals(command.dispatchMode())
                || (secret != null && secret.length() >= 32 && !secret.startsWith("northstar-dev-"));
        return !pstnPilotModeActive && settings.enabled() && liveKeyOk && cfg != null && cfg.isEnabled() && cfg.getProvider().equals(a.getProvider())
                && ("SANDBOX".equals(a.getProvider()) || a.getProvider().equals(settings.provider()))
                && Arrays.asList(cfg.getSupportedLanguages().split(",")).contains(a.getLanguage())
                && s.getStatus() == CallSessionStatus.DISPATCHING && !s.isDoNotCallFurther()
                && a.getStatus() == CallAttemptStatus.INITIATED && a.getEndedAt() == null
                && a.getAttemptNumber() == s.getAttemptCount()
                && a.getAttemptNumber() <= Math.min(s.getMaxAttempts(), cfg.getMaxAttempts())
                && !outbox.hasActiveOrAmbiguousSibling(s.getId(), a.getId())
                && s.getMerchantId().equals(order.getMerchantId()) && s.getMerchantId().equals(customer.getMerchantId())
                && order.getCustomer().getId().equals(customer.getId()) && order.getVersion() == row.version()
                && order.getOrderStatus() == OrderStatus.CREATED && order.getPaymentMethod() == PaymentMethod.COD
                && order.getPaymentStatus() == PaymentStatus.PENDING
                && order.getFulfillmentStatus() == FulfillmentStatus.UNFULFILLED
                && s.getPhoneNumber().equals(CallingDndPolicy.normalizeToE164(customer.getPhoneNumber()))
                && !preferences.findByMerchantIdAndCustomerId(s.getMerchantId(), customer.getId())
                        .map(CustomerCallingPreference::isOptedOut).orElse(false)
                && (businessActions == null || !businessActions
                        .existsByMerchantIdAndCustomerIdAndProvisionalOptOutActiveTrue(
                                s.getMerchantId(), customer.getId()));
    }

    public boolean finish(Claim claim, VoiceDispatchResult result) {
        var s = sessions.lockById(claim.session()).orElseThrow();
        var owned = outbox.owned(claim, claim.lookup() ? CHECKING : IN_FLIGHT);
        if (owned.isEmpty()) return false;
        var row = owned.get();
        var a = attempts.findById(claim.attempt()).orElseThrow();
        if (result.accepted()) {
            a.setProviderCallId(result.providerCallId());
            a.setRoomName(result.roomName());
            if (result.live()) a.bindLiveOrderVersion(row.version());
            if (active(s, a)) {
                a.setStatus(CallAttemptStatus.IN_PROGRESS);
                s.setStatus(CallSessionStatus.IN_PROGRESS);
                s.setLastError(null);
            }
            outbox.move(row, ACCEPTED, claim.lookup() ? "RECOVERED" : "ACKNOWLEDGED", null, null);
        } else if (!claim.lookup() && !result.ambiguousTimeout()) {
            close(row, s, a, REJECTED, "DEFINITE_REJECTION");
        } else if (row.checks() >= DispatchOutbox.MAX_CHECKS) {
            close(row, s, a, REVIEW, "UNRESOLVED");
        } else {
            if (active(s, a)) s.setLastError("Dispatch uncertain. Reconciling without redial.");
            outbox.move(row, UNKNOWN, "AMBIGUOUS", null, outbox.now().plusSeconds(2L << row.checks()));
        }
        return true;
    }

    private boolean active(CallSession s, CallAttempt a) {
        return s.getStatus() == CallSessionStatus.DISPATCHING && s.getAttemptCount() == a.getAttemptNumber()
                && a.getStatus() == CallAttemptStatus.INITIATED;
    }

    private void close(Row row, CallSession s, CallAttempt a, DispatchState state, String reason) {
        outbox.move(row, state, reason, null, null);
        if (active(s, a)) hold(s, a, reason, OffsetDateTime.now(clock));
    }

    static void hold(CallSession s, CallAttempt a, String reason, OffsetDateTime now) {
        a.setStatus("DEFINITE_REJECTION".equals(reason)
                || "ELIGIBILITY_REVOKED".equals(reason)
                || "PSTN_PILOT_MODE_BLOCKS_GENERAL_DISPATCH".equals(reason)
                ? CallAttemptStatus.FAILED : CallAttemptStatus.TIMED_OUT);
        a.setFailureReason(reason);
        a.setEndedAt(now);
        s.setStatus(CallSessionStatus.ESCALATED);
        s.setLastError(reason);
        s.setRecommendedAction("Review dispatch evidence before further contact");
        s.setDoNotCallFurther(true);
        s.setNextAttemptAt(null);
        s.setCompletedAt(now);
    }
}
