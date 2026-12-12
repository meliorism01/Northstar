package com.ordexa.risk.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "merchant_risk_configurations")
public class MerchantRiskConfiguration {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "high_ticket_cod_threshold", nullable = false, precision = 14, scale = 2)
    private BigDecimal highTicketCodThreshold = new BigDecimal("2500.00");

    @Column(name = "cod_confirm_threshold", nullable = false, precision = 14, scale = 2)
    private BigDecimal codConfirmThreshold = new BigDecimal("1000.00");

    @Column(name = "low_band_max_score", nullable = false)
    private int lowBandMaxScore = 24;

    @Column(name = "medium_band_max_score", nullable = false)
    private int mediumBandMaxScore = 54;

    @Column(name = "min_historical_sample_size", nullable = false)
    private int minHistoricalSampleSize = 5;

    @Column(name = "require_landmark_for_cod", nullable = false)
    private boolean requireLandmarkForCod = true;

    @Column(name = "require_cod_confirmation", nullable = false)
    private boolean requireCodConfirmation = true;

    @Column(name = "config_version", nullable = false)
    private int configVersion = 1;

    @Column(name = "updated_by_user_id")
    private UUID updatedByUserId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected MerchantRiskConfiguration() {
    }

    public MerchantRiskConfiguration(UUID id, UUID merchantId, OffsetDateTime now) {
        this.id = id;
        this.merchantId = merchantId;
        this.createdAt = now;
        this.updatedAt = now;
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public BigDecimal getHighTicketCodThreshold() { return highTicketCodThreshold; }
    public void setHighTicketCodThreshold(BigDecimal highTicketCodThreshold) { this.highTicketCodThreshold = highTicketCodThreshold; }
    public BigDecimal getCodConfirmThreshold() { return codConfirmThreshold; }
    public void setCodConfirmThreshold(BigDecimal codConfirmThreshold) { this.codConfirmThreshold = codConfirmThreshold; }
    public int getLowBandMaxScore() { return lowBandMaxScore; }
    public void setLowBandMaxScore(int lowBandMaxScore) { this.lowBandMaxScore = lowBandMaxScore; }
    public int getMediumBandMaxScore() { return mediumBandMaxScore; }
    public void setMediumBandMaxScore(int mediumBandMaxScore) { this.mediumBandMaxScore = mediumBandMaxScore; }
    public int getMinHistoricalSampleSize() { return minHistoricalSampleSize; }
    public void setMinHistoricalSampleSize(int minHistoricalSampleSize) { this.minHistoricalSampleSize = minHistoricalSampleSize; }
    public boolean isRequireLandmarkForCod() { return requireLandmarkForCod; }
    public void setRequireLandmarkForCod(boolean requireLandmarkForCod) { this.requireLandmarkForCod = requireLandmarkForCod; }
    public boolean isRequireCodConfirmation() { return requireCodConfirmation; }
    public void setRequireCodConfirmation(boolean requireCodConfirmation) { this.requireCodConfirmation = requireCodConfirmation; }
    public int getConfigVersion() { return configVersion; }
    public void setConfigVersion(int configVersion) { this.configVersion = configVersion; }
    public UUID getUpdatedByUserId() { return updatedByUserId; }
    public void setUpdatedByUserId(UUID updatedByUserId) { this.updatedByUserId = updatedByUserId; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(OffsetDateTime updatedAt) { this.updatedAt = updatedAt; }
}
