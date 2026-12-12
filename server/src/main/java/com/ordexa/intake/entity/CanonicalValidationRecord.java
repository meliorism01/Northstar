package com.ordexa.intake.entity;

import com.ordexa.intake.model.IntakeEnums.CanonicalValidationStatus;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "canonical_validation_records")
public class CanonicalValidationRecord {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "entity_type", nullable = false, length = 32)
    private String entityType;

    @Column(name = "entity_id", nullable = false)
    private UUID entityId;

    @Column(name = "source_type", nullable = false, length = 32)
    private String sourceType;

    @Enumerated(EnumType.STRING)
    @Column(name = "overall_status", nullable = false, length = 32)
    private CanonicalValidationStatus overallStatus;

    @Column(name = "completeness_score", nullable = false)
    private int completenessScore;

    @Column(name = "requires_merchant_review", nullable = false)
    private boolean requiresMerchantReview;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "errors_json", nullable = false)
    private List<Map<String, Object>> errorsJson;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "warnings_json", nullable = false)
    private List<Map<String, Object>> warningsJson;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "field_results_json", nullable = false)
    private List<Map<String, Object>> fieldResultsJson;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "duplicate_warnings_json", nullable = false)
    private List<Map<String, Object>> duplicateWarningsJson;

    @Column(name = "validated_at", nullable = false)
    private OffsetDateTime validatedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    protected CanonicalValidationRecord() {
    }

    public CanonicalValidationRecord(
            UUID id,
            UUID merchantId,
            String entityType,
            UUID entityId,
            String sourceType,
            CanonicalValidationStatus overallStatus,
            int completenessScore,
            boolean requiresMerchantReview,
            List<Map<String, Object>> errorsJson,
            List<Map<String, Object>> warningsJson,
            List<Map<String, Object>> fieldResultsJson,
            List<Map<String, Object>> duplicateWarningsJson,
            OffsetDateTime validatedAt,
            OffsetDateTime createdAt) {
        this.id = id;
        this.merchantId = merchantId;
        this.entityType = entityType;
        this.entityId = entityId;
        this.sourceType = sourceType;
        this.overallStatus = overallStatus;
        this.completenessScore = completenessScore;
        this.requiresMerchantReview = requiresMerchantReview;
        this.errorsJson = errorsJson;
        this.warningsJson = warningsJson;
        this.fieldResultsJson = fieldResultsJson;
        this.duplicateWarningsJson = duplicateWarningsJson;
        this.validatedAt = validatedAt;
        this.createdAt = createdAt;
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public String getEntityType() { return entityType; }
    public UUID getEntityId() { return entityId; }
    public String getSourceType() { return sourceType; }
    public CanonicalValidationStatus getOverallStatus() { return overallStatus; }
    public int getCompletenessScore() { return completenessScore; }
    public boolean isRequiresMerchantReview() { return requiresMerchantReview; }
    public List<Map<String, Object>> getErrorsJson() { return errorsJson; }
    public List<Map<String, Object>> getWarningsJson() { return warningsJson; }
    public List<Map<String, Object>> getFieldResultsJson() { return fieldResultsJson; }
    public List<Map<String, Object>> getDuplicateWarningsJson() { return duplicateWarningsJson; }
    public OffsetDateTime getValidatedAt() { return validatedAt; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
}
