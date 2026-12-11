package com.ordexa.order.entity;

/**
 * Fulfillment state is tracked independently from {@link PaymentStatus} and {@link OrderStatus}.
 */
public enum FulfillmentStatus {
    UNFULFILLED,
    PARTIALLY_FULFILLED,
    FULFILLED,
    RESTOCKED,
    UNKNOWN
}
