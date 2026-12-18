package com.ordexa.calling.service;

import com.ordexa.calling.integration.VoiceDispatchResult;
import jakarta.annotation.PreDestroy;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Component
public class DispatchWorker {
    private final DispatchOutbox outbox;
    private final DispatchCoordinator coordinator;
    private final AtomicBoolean busy = new AtomicBoolean();
    private volatile boolean stopping;

    public DispatchWorker(DispatchOutbox outbox, DispatchCoordinator coordinator) {
        this.outbox = outbox;
        this.coordinator = coordinator;
    }

    @PreDestroy
    public void shutdown() { stopping = true; }

    /** One network operation per JVM at a time. A lost finalization leaves a recoverable lease. */
    @Transactional(propagation = Propagation.NEVER)
    public boolean runOne(UUID target) {
        if (stopping || Thread.currentThread().isInterrupted() || !busy.compareAndSet(false, true)) return false;
        try {
            var next = outbox.claim(target);
            if (next.isEmpty()) return false;
            var claim = next.get();
            if (stopping) return false;
            var work = coordinator.prepare(claim);
            if (work.isEmpty()) return true;
            var provider = work.get().provider();
            var command = work.get().command();
            VoiceDispatchResult result;
            try {
                result = claim.lookup() ? provider.lookup(command) : provider.initiateCall(command);
            } catch (RuntimeException failure) {
                result = VoiceDispatchResult.ambiguousTimeout(provider.providerCode(), "NETWORK_FAILURE");
            }
            coordinator.finish(claim, result);
            return true;
        } finally {
            busy.set(false);
        }
    }
}
