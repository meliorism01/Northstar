package com.ordexa.risk.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "rto_risk_assessments")
public class RtoRiskAssessmentRecord {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "order_id", nullable = false, updatable = false)
    private UUID orderId;

    @Column(name = "customer_id", nullable = false, updatable = false)
    private UUID customerId;

    @Column(name = "risk_score", nullable = false)
    private int riskScore;

    @Column(name = "risk_band", nullable = false, length = 24)
    private String riskBand;

    @Column(name = "behavioural_score", nullable = false)
    private int behaviouralScore;

    @Column(name = "order_score", nullable = false)
    private int orderScore;

    @Column(name = "calling_score", nullable = false)
    private int callingScore;

    @Column(name = "historical_score", nullable = false)
    private int historicalScore;

    @Column(name = "data_coverage", nullable = false, length = 32)
    private String dataCoverage;

    @Column(name = "engine_version", nullable = false, length = 32)
    private String engineVersion;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "reason_codes_json", nullable = false)
    private List<Map<String, Object>> reasonCodesJson;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "input_snapshot_json", nullable = false)
    private Map<String, Object> inputSnapshotJson;

    @Column(name = "assessed_at", nullable = false)
    private OffsetDateTime assessedAt;

    protected RtoRiskAssessmentRecord() {
    }

    public RtoRiskAssessmentRecord(
            UUID id,
            UUID merchantId,
            UUID orderId,
            UUID customerId,
            int riskScore,
            String riskBand,
            int behaviouralScore,
            int orderScore,
            int callingScore,
            int historicalScore,
            String dataCoverage,
            String engineVersion,
            List<Map<String, Object>> reasonCodesJson,
            Map<String, Object> inputSnapshotJson,
            OffsetDateTime assessedAt) {
        this.id = id;
        this.merchantId = merchantId;
        this.orderId = orderId;
        this.customerId = customerId;
        this.riskScore = riskScore;
        this.riskBand = riskBand;
        this.behaviouralScore = behaviouralScore;
        this.orderScore = orderScore;
        this.callingScore = callingScore;
        this.historicalScore = historicalScore;
        this.dataCoverage = dataCoverage;
        this.engineVersion = engineVersion;
        this.reasonCodesJson = reasonCodesJson;
        this.inputSnapshotJson = inputSnapshotJson;
        this.assessedAt = assessedAt;
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public UUID getOrderId() { return orderId; }
    public UUID getCustomerId() { return customerId; }
    public int getRiskScore() { return riskScore; }
    public String getRiskBand() { return riskBand; }
    public int getBehaviouralScore() { return behaviouralScore; }
    public int getOrderScore() { return orderScore; }
    public int getCallingScore() { return callingScore; }
    public int getHistoricalScore() { return historicalScore; }
    public String getDataCoverage() { return dataCoverage; }
    public String getEngineVersion() { return engineVersion; }
    public List<Map<String, Object>> getReasonCodesJson() { return reasonCodesJson; }
    public Map<String, Object> getInputSnapshotJson() { return inputSnapshotJson; }
    public OffsetDateTime getAssessedAt() { return assessedAt; }
}
