package com.ordexa.risk.entity;

public enum NormalizedCourierEvent {
    ORDER_CREATED,
    ORDER_CONFIRMED,
    READY_TO_SHIP,
    SHIPMENT_CREATED,
    PICKED_UP,
    IN_TRANSIT,
    OUT_FOR_DELIVERY,
    DELIVERED,
    NDR_RAISED,
    DELIVERY_ATTEMPT_FAILED,
    CUSTOMER_REFUSED,
    ADDRESS_ISSUE,
    CUSTOMER_UNAVAILABLE,
    RTO_INITIATED,
    RTO_IN_TRANSIT,
    RTO_DELIVERED,
    SHIPMENT_CANCELLED;

    public boolean isRtoOutcome() {
        return this == RTO_INITIATED || this == RTO_IN_TRANSIT || this == RTO_DELIVERED || this == CUSTOMER_REFUSED;
    }

    public boolean isNdrOutcome() {
        return this == NDR_RAISED || this == DELIVERY_ATTEMPT_FAILED
                || this == ADDRESS_ISSUE || this == CUSTOMER_UNAVAILABLE;
    }
}
