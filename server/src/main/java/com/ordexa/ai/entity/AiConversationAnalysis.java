package com.ordexa.ai.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;
import java.math.BigDecimal;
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
@Table(name = "ai_conversation_analyses")
public class AiConversationAnalysis {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "conversation_id")
    private UUID conversationId;

    @Column(name = "source_type", nullable = false, length = 32)
    private String sourceType = "WHATSAPP_SCREENSHOT";

    @Column(name = "idempotency_key", nullable = false, updatable = false, unique = true, length = 160)
    private String idempotencyKey;

    @Enumerated(EnumType.STRING)
    @Column(name = "processing_status", nullable = false, length = 32)
    private AiAnalysisStatus processingStatus = AiAnalysisStatus.QUEUED;

    @Column(name = "model_id", length = 128)
    private String modelId;

    @Column(name = "quantization_mode", length = 32)
    private String quantizationMode;

    @Column(name = "device_used", length = 32)
    private String deviceUsed;

    @Column(name = "schema_version", nullable = false, length = 32)
    private String schemaVersion = "AI_ANALYSIS_V1";

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "reconstructed_messages", nullable = false)
    private List<Map<String, Object>> reconstructedMessages = new ArrayList<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "context_summary")
    private Map<String, Object> contextSummary = new LinkedHashMap<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "structured_extraction")
    private Map<String, Object> structuredExtraction;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "validation_result")
    private Map<String, Object> validationResult;

    @Column(name = "overall_confidence", precision = 5, scale = 4)
    private BigDecimal overallConfidence;

    @Column(name = "requires_merchant_review", nullable = false)
    private boolean requiresMerchantReview = true;

    @Enumerated(EnumType.STRING)
    @Column(name = "review_status", nullable = false, length = 32)
    private AiReviewStatus reviewStatus = AiReviewStatus.PENDING_REVIEW;

    @Column(name = "reviewed_by_user_id")
    private UUID reviewedByUserId;

    @Column(name = "review_note", length = 512)
    private String reviewNote;

    @Column(name = "attempt_count", nullable = false)
    private int attemptCount = 0;

    @Column(name = "latency_ms")
    private Long latencyMs;

    @Column(name = "error_code", length = 64)
    private String errorCode;

    @Column(name = "error_message", length = 512)
    private String errorMessage;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "completed_at")
    private OffsetDateTime completedAt;

    @Column(name = "reviewed_at")
    private OffsetDateTime reviewedAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected AiConversationAnalysis() {
    }

    public AiConversationAnalysis(
            UUID id,
            UUID merchantId,
            UUID conversationId,
            String sourceType,
            String idempotencyKey,
            AiAnalysisStatus processingStatus,
            List<Map<String, Object>> reconstructedMessages,
            Map<String, Object> contextSummary) {
        this.id = id != null ? id : UUID.randomUUID();
        this.merchantId = merchantId;
        this.conversationId = conversationId;
        this.sourceType = sourceType != null ? sourceType : "WHATSAPP_SCREENSHOT";
        this.idempotencyKey = idempotencyKey;
        this.processingStatus = processingStatus != null ? processingStatus : AiAnalysisStatus.QUEUED;
        this.reconstructedMessages = reconstructedMessages != null ? new ArrayList<>(reconstructedMessages) : new ArrayList<>();
        this.contextSummary = contextSummary != null ? new LinkedHashMap<>(contextSummary) : new LinkedHashMap<>();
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
    public UUID getConversationId() { return conversationId; }
    public String getSourceType() { return sourceType; }
    public String getIdempotencyKey() { return idempotencyKey; }
    public AiAnalysisStatus getProcessingStatus() { return processingStatus; }
    public void setProcessingStatus(AiAnalysisStatus processingStatus) { this.processingStatus = processingStatus; }
    public String getModelId() { return modelId; }
    public void setModelId(String modelId) { this.modelId = modelId; }
    public String getQuantizationMode() { return quantizationMode; }
    public void setQuantizationMode(String quantizationMode) { this.quantizationMode = quantizationMode; }
    public String getDeviceUsed() { return deviceUsed; }
    public void setDeviceUsed(String deviceUsed) { this.deviceUsed = deviceUsed; }
    public String getSchemaVersion() { return schemaVersion; }
    public List<Map<String, Object>> getReconstructedMessages() { return reconstructedMessages; }
    public void setReconstructedMessages(List<Map<String, Object>> reconstructedMessages) {
        this.reconstructedMessages = reconstructedMessages != null ? new ArrayList<>(reconstructedMessages) : new ArrayList<>();
    }
    public Map<String, Object> getContextSummary() { return contextSummary; }
    public void setContextSummary(Map<String, Object> contextSummary) {
        this.contextSummary = contextSummary != null ? new LinkedHashMap<>(contextSummary) : new LinkedHashMap<>();
    }
    public Map<String, Object> getStructuredExtraction() { return structuredExtraction; }
    public void setStructuredExtraction(Map<String, Object> structuredExtraction) { this.structuredExtraction = structuredExtraction; }
    public Map<String, Object> getValidationResult() { return validationResult; }
    public void setValidationResult(Map<String, Object> validationResult) { this.validationResult = validationResult; }
    public BigDecimal getOverallConfidence() { return overallConfidence; }
    public void setOverallConfidence(BigDecimal overallConfidence) { this.overallConfidence = overallConfidence; }
    public boolean isRequiresMerchantReview() { return requiresMerchantReview; }
    public void setRequiresMerchantReview(boolean requiresMerchantReview) { this.requiresMerchantReview = requiresMerchantReview; }
    public AiReviewStatus getReviewStatus() { return reviewStatus; }
    public void setReviewStatus(AiReviewStatus reviewStatus) { this.reviewStatus = reviewStatus; }
    public UUID getReviewedByUserId() { return reviewedByUserId; }
    public void setReviewedByUserId(UUID reviewedByUserId) { this.reviewedByUserId = reviewedByUserId; }
    public String getReviewNote() { return reviewNote; }
    public void setReviewNote(String reviewNote) { this.reviewNote = reviewNote; }
    public int getAttemptCount() { return attemptCount; }
    public void setAttemptCount(int attemptCount) { this.attemptCount = attemptCount; }
    public Long getLatencyMs() { return latencyMs; }
    public void setLatencyMs(Long latencyMs) { this.latencyMs = latencyMs; }
    public String getErrorCode() { return errorCode; }
    public void setErrorCode(String errorCode) { this.errorCode = errorCode; }
    public String getErrorMessage() { return errorMessage; }
    public void setErrorMessage(String errorMessage) { this.errorMessage = errorMessage; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getCompletedAt() { return completedAt; }
    public void setCompletedAt(OffsetDateTime completedAt) { this.completedAt = completedAt; }
    public OffsetDateTime getReviewedAt() { return reviewedAt; }
    public void setReviewedAt(OffsetDateTime reviewedAt) { this.reviewedAt = reviewedAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
}
