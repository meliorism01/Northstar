package com.ordexa.intake.model;

import com.ordexa.order.entity.PaymentMethod;

public final class IntakeEnums {

    private IntakeEnums() {
    }

    public enum ImportJobStatus {
        UPLOADED,
        MAPPING_REQUIRED,
        READY_TO_PROCESS,
        QUEUED,
        PROCESSING,
        COMPLETED,
        COMPLETED_WITH_ERRORS,
        FAILED
    }

    public enum DraftLifecycleStatus {
        UPLOADED,
        QUEUED,
        PROCESSING,
        EXTRACTION_PENDING,
        REVIEW_REQUIRED,
        APPROVED,
        REJECTED,
        FAILED;

        public boolean canApprove() {
            return this == REVIEW_REQUIRED || this == EXTRACTION_PENDING || this == UPLOADED;
        }

        public boolean canReject() {
            return this != APPROVED && this != REJECTED;
        }
    }

    public enum WebhookProcessingStatus {
        RECEIVED,
        PROCESSED,
        DUPLICATE_IGNORED,
        OUT_OF_ORDER_IGNORED,
        RETRY_PENDING,
        FAILED
    }

    /**
     * Five-state deterministic validation classification.
     * Distinguishes format validity from completeness, review requirement, and unknown state.
     */
    public enum ValidationState {
        VALID,
        INVALID,
        MISSING,
        NEEDS_REVIEW,
        UNKNOWN
    }

    /**
     * Canonical payment mode during normalization and draft review.
     * Unknown payment mode is NEVER silently coerced to COD.
     */
    public enum CanonicalPaymentMode {
        COD,
        PREPAID,
        UPI,
        CARD,
        NETBANKING,
        UNKNOWN;

        public PaymentMethod toConfirmedPaymentMethodOrNull() {
            return switch (this) {
                case COD -> PaymentMethod.COD;
                case PREPAID -> PaymentMethod.PREPAID;
                case UPI -> PaymentMethod.UPI;
                case CARD -> PaymentMethod.CARD;
                case NETBANKING -> PaymentMethod.NETBANKING;
                case UNKNOWN -> null;
            };
        }
    }

    public enum ConversationIntent {
        ORDER_INTENT,
        PRODUCT_SELECTION,
        QUANTITY_UPDATE,
        VARIANT_UPDATE,
        ADDRESS_UPDATE,
        PAYMENT_PREFERENCE,
        ORDER_CONFIRMATION,
        CANCELLATION_INTENT,
        ORDER_STATUS_QUERY,
        OTHER
    }

    public enum MessageSenderRole {
        BUYER,
        SELLER,
        UNKNOWN
    }
}
