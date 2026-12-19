package com.ordexa.calling.entity;

public enum CallBusinessActionStatus {
    APPLIED_AUTOMATICALLY,
    PENDING_REVIEW,
    SCHEDULED,
    APPROVED,
    REJECTED,
    RESOLVED,
    SUPERSEDED,
    CANCELLED;

    public boolean isActionable() {
        return this == PENDING_REVIEW;
    }

    public boolean isTerminal() {
        return this == APPLIED_AUTOMATICALLY
                || this == APPROVED
                || this == REJECTED
                || this == RESOLVED
                || this == SUPERSEDED
                || this == CANCELLED;
    }
}
