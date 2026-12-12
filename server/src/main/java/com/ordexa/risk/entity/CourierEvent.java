package com.ordexa.risk.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "courier_events")
public class CourierEvent {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "order_id", nullable = false, updatable = false)
    private UUID orderId;

    @Column(name = "courier_provider", nullable = false, length = 48)
    private String courierProvider;

    @Column(name = "tracking_id", length = 128)
    private String trackingId;

    @Column(name = "external_event_id", nullable = false, length = 160)
    private String externalEventId;

    @Column(name = "raw_status", nullable = false, length = 128)
    private String rawStatus;

    @Enumerated(EnumType.STRING)
    @Column(name = "normalized_event", nullable = false, length = 48)
    private NormalizedCourierEvent normalizedEvent;

    @Column(name = "pin_code", length = 16)
    private String pinCode;

    @Column(name = "simulated", nullable = false)
    private boolean simulated;

    @Column(name = "payload_ref", length = 256)
    private String payloadRef;

    @Column(name = "event_timestamp", nullable = false)
    private OffsetDateTime eventTimestamp;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    protected CourierEvent() {
    }

    public CourierEvent(
            UUID id,
            UUID merchantId,
            UUID orderId,
            String courierProvider,
            String trackingId,
            String externalEventId,
            String rawStatus,
            NormalizedCourierEvent normalizedEvent,
            String pinCode,
            boolean simulated,
            String payloadRef,
            OffsetDateTime eventTimestamp,
            OffsetDateTime createdAt) {
        this.id = id;
        this.merchantId = merchantId;
        this.orderId = orderId;
        this.courierProvider = courierProvider;
        this.trackingId = trackingId;
        this.externalEventId = externalEventId;
        this.rawStatus = rawStatus;
        this.normalizedEvent = normalizedEvent;
        this.pinCode = pinCode;
        this.simulated = simulated;
        this.payloadRef = payloadRef;
        this.eventTimestamp = eventTimestamp;
        this.createdAt = createdAt;
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public UUID getOrderId() { return orderId; }
    public String getCourierProvider() { return courierProvider; }
    public String getTrackingId() { return trackingId; }
    public String getExternalEventId() { return externalEventId; }
    public String getRawStatus() { return rawStatus; }
    public NormalizedCourierEvent getNormalizedEvent() { return normalizedEvent; }
    public String getPinCode() { return pinCode; }
    public boolean isSimulated() { return simulated; }
    public String getPayloadRef() { return payloadRef; }
    public OffsetDateTime getEventTimestamp() { return eventTimestamp; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
}
