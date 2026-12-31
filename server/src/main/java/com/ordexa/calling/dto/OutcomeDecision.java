package com.ordexa.calling.dto;

public record OutcomeDecision(String eventId, Category decision, Reason reason, boolean applied,
                              boolean idempotentReplay, boolean reviewRequired) {
    public enum Category {
        PENDING_DISPATCH, AUTHORIZED, REQUIRES_CLARIFICATION, REQUIRES_HUMAN_REVIEW, REJECTED, DUPLICATE, STALE_OR_CONFLICTING
    }

    public enum Reason {
        BINDING_MISMATCH, UNSUPPORTED_SCHEMA, INVALID_EVENT, NOT_LIVE, UNTRUSTED_CAPTURE,
        EVENT_REPLAY, EVENT_CONFLICT, ATTEMPT_CLOSED, ORDER_INELIGIBLE, STALE_EVENT, POLICY_DISABLED,
        LEGACY_EVIDENCE, NO_DIALOGUE, INVALID_CONTEXT, RECIPIENT_UNVERIFIED, LOW_CONFIDENCE,
        AMBIGUOUS_INTENT, EXPLICIT_CONFIRMATION, CANCELLATION_NEEDS_ASSURANCE, DELIVERY_DISPUTE,
        CALLBACK_PREFERENCE, ADDRESS_REVIEW, WRONG_RECIPIENT, SUPPORT_REQUEST, OPT_OUT_REVIEW,
        TELEPHONY_RESULT, PROGRESS, AWAITING_IDENTITY, SUPERVISED_PILOT_REVIEW_ONLY
    }

    public static OutcomeDecision of(OutcomeProposal proposal, Category category, Reason reason) {
        return new OutcomeDecision(proposal.eventId(), category, reason,
                reason == Reason.EXPLICIT_CONFIRMATION, category == Category.DUPLICATE,
                category == Category.REQUIRES_HUMAN_REVIEW || category == Category.REQUIRES_CLARIFICATION);
    }
}
