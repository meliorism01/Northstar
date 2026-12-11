package com.ordexa.intake.entity;

import com.ordexa.intake.model.IntakeEnums.ImportJobStatus;
import com.ordexa.order.entity.OrderSource;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "intake_import_jobs")
public class ImportJob {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Enumerated(EnumType.STRING)
    @Column(name = "source_type", nullable = false, length = 32)
    private OrderSource sourceType;

    @Column(name = "store_connection_id")
    private UUID storeConnectionId;

    @Column(name = "idempotency_key", nullable = false, updatable = false, unique = true, length = 160)
    private String idempotencyKey;

    @Column(name = "file_name", length = 255)
    private String fileName;

    @Column(name = "storage_object_key", length = 512)
    private String storageObjectKey;

    @Column(name = "content_sha256", length = 64)
    private String contentSha256;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "detected_headers")
    private List<String> detectedHeaders = new ArrayList<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "mapping_config")
    private Map<String, String> mappingConfig = new LinkedHashMap<>();

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 32)
    private ImportJobStatus status;

    @Column(name = "total_records", nullable = false)
    private int totalRecords = 0;

    @Column(name = "successful_records", nullable = false)
    private int successfulRecords = 0;

    @Column(name = "failed_records", nullable = false)
    private int failedRecords = 0;

    @Column(name = "duplicate_records", nullable = false)
    private int duplicateRecords = 0;

    @Column(name = "draft_records", nullable = false)
    private int draftRecords = 0;

    @Column(name = "attempt_count", nullable = false)
    private int attemptCount = 0;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "error_report")
    private List<Map<String, Object>> errorReport = new ArrayList<>();

    @Column(name = "created_by_user_id")
    private UUID createdByUserId;

    @Column(name = "started_at")
    private OffsetDateTime startedAt;

    @Column(name = "completed_at")
    private OffsetDateTime completedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected ImportJob() {
    }

    public ImportJob(
            UUID id,
            UUID merchantId,
            OrderSource sourceType,
            UUID storeConnectionId,
            String idempotencyKey,
            String fileName,
            String storageObjectKey,
            String contentSha256,
            ImportJobStatus status,
            UUID createdByUserId) {
        this.id = id != null ? id : UUID.randomUUID();
        this.merchantId = merchantId;
        this.sourceType = sourceType;
        this.storeConnectionId = storeConnectionId;
        this.idempotencyKey = idempotencyKey;
        this.fileName = fileName;
        this.storageObjectKey = storageObjectKey;
        this.contentSha256 = contentSha256;
        this.status = status;
        this.createdByUserId = createdByUserId;
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        this.createdAt = now;
        this.updatedAt = now;
    }

    @PrePersist
    void onCreate() {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        if (this.id == null) this.id = UUID.randomUUID();
        if (this.createdAt == null) this.createdAt = now;
        this.updatedAt = now;
    }

    @PreUpdate
    void onUpdate() {
        this.updatedAt = OffsetDateTime.now(ZoneOffset.UTC);
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public OrderSource getSourceType() { return sourceType; }
    public UUID getStoreConnectionId() { return storeConnectionId; }
    public String getIdempotencyKey() { return idempotencyKey; }
    public String getFileName() { return fileName; }
    public String getStorageObjectKey() { return storageObjectKey; }
    public String getContentSha256() { return contentSha256; }
    public List<String> getDetectedHeaders() { return detectedHeaders; }
    public void setDetectedHeaders(List<String> detectedHeaders) {
        this.detectedHeaders = detectedHeaders != null ? new ArrayList<>(detectedHeaders) : new ArrayList<>();
    }
    public Map<String, String> getMappingConfig() { return mappingConfig; }
    public void setMappingConfig(Map<String, String> mappingConfig) {
        this.mappingConfig = mappingConfig != null ? new LinkedHashMap<>(mappingConfig) : new LinkedHashMap<>();
    }
    public ImportJobStatus getStatus() { return status; }
    public void setStatus(ImportJobStatus status) { this.status = status; }
    public int getTotalRecords() { return totalRecords; }
    public void setTotalRecords(int totalRecords) { this.totalRecords = totalRecords; }
    public int getSuccessfulRecords() { return successfulRecords; }
    public void setSuccessfulRecords(int successfulRecords) { this.successfulRecords = successfulRecords; }
    public int getFailedRecords() { return failedRecords; }
    public void setFailedRecords(int failedRecords) { this.failedRecords = failedRecords; }
    public int getDuplicateRecords() { return duplicateRecords; }
    public void setDuplicateRecords(int duplicateRecords) { this.duplicateRecords = duplicateRecords; }
    public int getDraftRecords() { return draftRecords; }
    public void setDraftRecords(int draftRecords) { this.draftRecords = draftRecords; }
    public int getAttemptCount() { return attemptCount; }
    public void setAttemptCount(int attemptCount) { this.attemptCount = attemptCount; }
    public List<Map<String, Object>> getErrorReport() { return errorReport; }
    public void setErrorReport(List<Map<String, Object>> errorReport) {
        this.errorReport = errorReport != null ? new ArrayList<>(errorReport) : new ArrayList<>();
    }
    public UUID getCreatedByUserId() { return createdByUserId; }
    public OffsetDateTime getStartedAt() { return startedAt; }
    public void setStartedAt(OffsetDateTime startedAt) { this.startedAt = startedAt; }
    public OffsetDateTime getCompletedAt() { return completedAt; }
    public void setCompletedAt(OffsetDateTime completedAt) { this.completedAt = completedAt; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
}
