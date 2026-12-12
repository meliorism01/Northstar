package com.ordexa.risk.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "pin_code_performance")
public class PinCodePerformance {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "pin_code", nullable = false, length = 16)
    private String pinCode;

    @Column(name = "total_orders", nullable = false)
    private int totalOrders;

    @Column(name = "delivered_count", nullable = false)
    private int deliveredCount;

    @Column(name = "rto_count", nullable = false)
    private int rtoCount;

    @Column(name = "ndr_count", nullable = false)
    private int ndrCount;

    @Column(name = "delivery_success_rate", precision = 6, scale = 4)
    private BigDecimal deliverySuccessRate;

    @Column(name = "rto_rate", precision = 6, scale = 4)
    private BigDecimal rtoRate;

    @Column(name = "ndr_frequency", precision = 6, scale = 4)
    private BigDecimal ndrFrequency;

    @Column(name = "data_coverage", nullable = false, length = 32)
    private String dataCoverage;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected PinCodePerformance() {
    }

    public PinCodePerformance(UUID id, UUID merchantId, String pinCode, OffsetDateTime updatedAt) {
        this.id = id;
        this.merchantId = merchantId;
        this.pinCode = pinCode;
        this.dataCoverage = "INSUFFICIENT_DATA";
        this.updatedAt = updatedAt;
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public String getPinCode() { return pinCode; }
    public int getTotalOrders() { return totalOrders; }
    public void setTotalOrders(int totalOrders) { this.totalOrders = totalOrders; }
    public int getDeliveredCount() { return deliveredCount; }
    public void setDeliveredCount(int deliveredCount) { this.deliveredCount = deliveredCount; }
    public int getRtoCount() { return rtoCount; }
    public void setRtoCount(int rtoCount) { this.rtoCount = rtoCount; }
    public int getNdrCount() { return ndrCount; }
    public void setNdrCount(int ndrCount) { this.ndrCount = ndrCount; }
    public BigDecimal getDeliverySuccessRate() { return deliverySuccessRate; }
    public void setDeliverySuccessRate(BigDecimal deliverySuccessRate) { this.deliverySuccessRate = deliverySuccessRate; }
    public BigDecimal getRtoRate() { return rtoRate; }
    public void setRtoRate(BigDecimal rtoRate) { this.rtoRate = rtoRate; }
    public BigDecimal getNdrFrequency() { return ndrFrequency; }
    public void setNdrFrequency(BigDecimal ndrFrequency) { this.ndrFrequency = ndrFrequency; }
    public String getDataCoverage() { return dataCoverage; }
    public void setDataCoverage(String dataCoverage) { this.dataCoverage = dataCoverage; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(OffsetDateTime updatedAt) { this.updatedAt = updatedAt; }
}
