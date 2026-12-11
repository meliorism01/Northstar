package com.ordexa.order.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.PrePersist;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.UUID;

@Entity
@Table(name = "order_addresses")
public class OrderAddress {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "order_id", nullable = false, updatable = false)
    private Order order;

    @Enumerated(EnumType.STRING)
    @Column(name = "address_type", nullable = false, length = 16)
    private OrderAddressType addressType;

    @Column(name = "house_flat_number", length = 120)
    private String houseFlatNumber;

    @Column(name = "address_line1", length = 255)
    private String addressLine1;

    @Column(name = "address_line2", length = 255)
    private String addressLine2;

    @Column(name = "locality", length = 160)
    private String locality;

    @Column(name = "landmark", length = 255)
    private String landmark;

    @Column(name = "city", length = 120)
    private String city;

    @Column(name = "state_region", length = 120)
    private String stateRegion;

    @Column(name = "pincode", length = 16)
    private String pincode;

    @Column(name = "country", nullable = false, length = 64)
    private String country = "IN";

    @Enumerated(EnumType.STRING)
    @Column(name = "completeness_status", nullable = false, length = 24)
    private AddressCompletenessStatus completenessStatus = AddressCompletenessStatus.UNKNOWN;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected OrderAddress() {
    }

    public OrderAddress(
            UUID id,
            UUID merchantId,
            Order order,
            OrderAddressType addressType,
            String houseFlatNumber,
            String addressLine1,
            String addressLine2,
            String locality,
            String landmark,
            String city,
            String stateRegion,
            String pincode,
            String country,
            AddressCompletenessStatus completenessStatus) {
        this.id = id != null ? id : UUID.randomUUID();
        this.merchantId = merchantId;
        this.order = order;
        this.addressType = addressType;
        this.houseFlatNumber = houseFlatNumber;
        this.addressLine1 = addressLine1;
        this.addressLine2 = addressLine2;
        this.locality = locality;
        this.landmark = landmark;
        this.city = city;
        this.stateRegion = stateRegion;
        this.pincode = pincode;
        this.country = (country != null && !country.isBlank()) ? country.trim().toUpperCase() : "IN";
        this.completenessStatus = completenessStatus != null ? completenessStatus : AddressCompletenessStatus.UNKNOWN;
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        this.createdAt = now;
        this.updatedAt = now;
    }

    @PrePersist
    void onCreate() {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        if (this.id == null) {
            this.id = UUID.randomUUID();
        }
        if (this.country == null || this.country.isBlank()) {
            this.country = "IN";
        }
        if (this.createdAt == null) {
            this.createdAt = now;
        }
        this.updatedAt = now;
    }

    @PreUpdate
    void onUpdate() {
        this.updatedAt = OffsetDateTime.now(ZoneOffset.UTC);
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public Order getOrder() { return order; }
    public OrderAddressType getAddressType() { return addressType; }
    public String getHouseFlatNumber() { return houseFlatNumber; }
    public String getAddressLine1() { return addressLine1; }
    public String getAddressLine2() { return addressLine2; }
    public String getLocality() { return locality; }
    public String getLandmark() { return landmark; }
    public String getCity() { return city; }
    public String getStateRegion() { return stateRegion; }
    public String getPincode() { return pincode; }
    public String getCountry() { return country; }
    public AddressCompletenessStatus getCompletenessStatus() { return completenessStatus; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
}
