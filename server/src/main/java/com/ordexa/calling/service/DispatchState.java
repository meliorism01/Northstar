package com.ordexa.calling.service;

import java.util.Set;

public enum DispatchState {
    READY, CLAIMED, IN_FLIGHT, UNKNOWN, CHECKING, ACCEPTED, REJECTED, CANCELLED, REVIEW;

    public void requireTransitionTo(DispatchState next) {
        Set<DispatchState> allowed = switch (this) {
            case READY -> Set.of(CLAIMED, CANCELLED);
            case CLAIMED -> Set.of(CLAIMED, READY, CANCELLED, IN_FLIGHT);
            case IN_FLIGHT -> Set.of(ACCEPTED, REJECTED, UNKNOWN, CHECKING, REVIEW);
            case UNKNOWN -> Set.of(CHECKING);
            case CHECKING -> Set.of(CHECKING, ACCEPTED, UNKNOWN, REVIEW);
            default -> Set.of();
        };
        if (!allowed.contains(next)) throw new IllegalStateException("Invalid dispatch transition " + this + " -> " + next);
    }
}
