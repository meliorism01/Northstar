package com.ordexa.intervention.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "rescue_effectiveness_records")
public class RescueEffectivenessRecord {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "order_id", nullable = false, updatable = false)
    private UUID orderId;

    @Column(name = "recommendation_id")
    private UUID recommendationId;

    @Column(name = "initial_risk_score")
    private Integer initialRiskScore;

    @Column(name = "initial_risk_band", length = 24)
    private String initialRiskBand;

    @Column(name = "recommended_action", nullable = false, length = 48)
    private String recommendedAction;

    @Column(name = "channel_used", length = 32)
    private String channelUsed;

    @Column(name = "customer_responded", nullable = false)
    private boolean customerResponded;

    @Column(name = "customer_confirmed", nullable = false)
    private boolean customerConfirmed;

    @Column(name = "final_delivery_outcome", nullable = false, length = 48)
    private String finalDeliveryOutcome = "PENDING";

    @Column(name = "attribution_status", nullable = false, length = 48)
    private String attributionStatus = "OUTCOME_PENDING";

    @Column(name = "estimated_cost_inr", nullable = false, precision = 10, scale = 2)
    private BigDecimal estimatedCostInr = BigDecimal.ZERO;

    @Column(name = "estimated_order_val_inr", nullable = false, precision = 14, scale = 2)
    private BigDecimal estimatedOrderValInr = BigDecimal.ZERO;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected RescueEffectivenessRecord() {
    }

    public RescueEffectivenessRecord(
            UUID id,
            UUID merchantId,
            UUID orderId,
            UUID recommendationId,
            Integer initialRiskScore,
            String initialRiskBand,
            String recommendedAction,
            String channelUsed,
            BigDecimal estimatedCostInr,
            BigDecimal estimatedOrderValInr,
            OffsetDateTime now) {
        this.id = id;
        this.merchantId = merchantId;
        this.orderId = orderId;
        this.recommendationId = recommendationId;
        this.initialRiskScore = initialRiskScore;
        this.initialRiskBand = initialRiskBand;
        this.recommendedAction = recommendedAction;
        this.channelUsed = channelUsed;
        this.estimatedCostInr = estimatedCostInr;
        this.estimatedOrderValInr = estimatedOrderValInr;
        this.createdAt = now;
        this.updatedAt = now;
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public UUID getOrderId() { return orderId; }
    public UUID getRecommendationId() { return recommendationId; }
    public Integer getInitialRiskScore() { return initialRiskScore; }
    public String getInitialRiskBand() { return initialRiskBand; }
    public String getRecommendedAction() { return recommendedAction; }
    public String getChannelUsed() { return channelUsed; }
    public boolean isCustomerResponded() { return customerResponded; }
    public void setCustomerResponded(boolean customerResponded) { this.customerResponded = customerResponded; }
    public boolean isCustomerConfirmed() { return customerConfirmed; }
    public void setCustomerConfirmed(boolean customerConfirmed) { this.customerConfirmed = customerConfirmed; }
    public String getFinalDeliveryOutcome() { return finalDeliveryOutcome; }
    public void setFinalDeliveryOutcome(String finalDeliveryOutcome) { this.finalDeliveryOutcome = finalDeliveryOutcome; }
    public String getAttributionStatus() { return attributionStatus; }
    public void setAttributionStatus(String attributionStatus) { this.attributionStatus = attributionStatus; }
    public BigDecimal getEstimatedCostInr() { return estimatedCostInr; }
    public BigDecimal getEstimatedOrderValInr() { return estimatedOrderValInr; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(OffsetDateTime updatedAt) { this.updatedAt = updatedAt; }
}
