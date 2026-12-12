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
        // Order-related
        ORDER_INTENT,
        PRODUCT_SELECTION,
        QUANTITY_UPDATE,
        VARIANT_UPDATE,
        PRICE_ENQUIRY,
        AVAILABILITY_ENQUIRY,
        // Customer information
        ADDRESS_UPDATE,
        PHONE_NUMBER_UPDATE,
        LANDMARK_CLARIFICATION,
        CUSTOMER_DETAILS_UPDATE,
        // Payment
        PAYMENT_PREFERENCE,
        COD_ENQUIRY,
        PAYMENT_CONFIRMATION,
        PAYMENT_ISSUE,
        // Order lifecycle
        ORDER_CONFIRMATION,
        CANCELLATION_INTENT,
        ORDER_STATUS_QUERY,
        DELIVERY_ENQUIRY,
        RETURN_REQUEST,
        // Other
        GREETING,
        GENERAL_ENQUIRY,
        COMPLAINT,
        OTHER
    }

    public enum IntentLifecycleStatus {
        DETECTED,
        IN_PROGRESS,
        AWAITING_INFORMATION,
        CUSTOMER_CONFIRMED,
        MERCHANT_REVIEW_REQUIRED,
        VERIFIED,
        REJECTED,
        SUPERSEDED
    }

    public enum MessageSenderRole {
        BUYER,
        SELLER,
        UNKNOWN
    }

    public enum AiValidationOutcome {
        ACCEPTED,
        ACCEPTED_WITH_WARNINGS,
        NEEDS_REVIEW,
        REJECTED,
        FAILED
    }

    public enum CanonicalValidationStatus {
        VALID,
        INVALID,
        NEEDS_REVIEW,
        INCOMPLETE
    }

    public enum FieldVerificationState {
        SOURCE_PROVIDED,
        AI_EXTRACTED,
        DETERMINISTICALLY_VALIDATED,
        EXTERNALLY_VERIFIED,
        MERCHANT_APPROVED,
        REJECTED,
        NEEDS_REVIEW
    }
}
