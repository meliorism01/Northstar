package com.ordexa.ocr.entity;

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
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "ocr_documents")
public class OcrDocument {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "source_type", nullable = false, length = 32)
    private String sourceType = "WHATSAPP_SCREENSHOT";

    @Column(name = "screenshot_id")
    private UUID screenshotId;

    @Column(name = "conversation_id")
    private UUID conversationId;

    @Column(name = "original_filename", nullable = false, length = 255)
    private String originalFilename;

    @Column(name = "mime_type", nullable = false, length = 32)
    private String mimeType;

    @Column(name = "file_size_bytes", nullable = false)
    private long fileSizeBytes;

    @Column(name = "sha256_checksum", nullable = false, length = 64)
    private String sha256Checksum;

    @Column(name = "storage_bucket", nullable = false, length = 64)
    private String storageBucket;

    @Column(name = "storage_object_key", nullable = false, length = 512)
    private String storageObjectKey;

    @Enumerated(EnumType.STRING)
    @Column(name = "processing_status", nullable = false, length = 32)
    private OcrProcessingStatus processingStatus = OcrProcessingStatus.UPLOADED;

    @Column(name = "model_version", length = 64)
    private String modelVersion;

    @Column(name = "detected_language", length = 32)
    private String detectedLanguage;

    @Column(name = "image_width")
    private Integer imageWidth;

    @Column(name = "image_height")
    private Integer imageHeight;

    @Column(name = "overall_confidence", precision = 5, scale = 4)
    private BigDecimal overallConfidence;

    @Column(name = "requires_review", nullable = false)
    private boolean requiresReview = true;

    @Column(name = "block_count", nullable = false)
    private int blockCount = 0;

    @Column(name = "attempt_count", nullable = false)
    private int attemptCount = 0;

    @Column(name = "error_code", length = 64)
    private String errorCode;

    @Column(name = "error_message", length = 512)
    private String errorMessage;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "ocr_result")
    private Map<String, Object> ocrResult;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "extraction_metadata")
    private Map<String, Object> extractionMetadata = new LinkedHashMap<>();

    @Column(name = "created_by_user_id")
    private UUID createdByUserId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "completed_at")
    private OffsetDateTime completedAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected OcrDocument() {
    }

    public OcrDocument(
            UUID id,
            UUID merchantId,
            String sourceType,
            UUID screenshotId,
            UUID conversationId,
            String originalFilename,
            String mimeType,
            long fileSizeBytes,
            String sha256Checksum,
            String storageBucket,
            String storageObjectKey,
            OcrProcessingStatus processingStatus,
            UUID createdByUserId) {
        this.id = id != null ? id : UUID.randomUUID();
        this.merchantId = merchantId;
        this.sourceType = sourceType != null ? sourceType : "WHATSAPP_SCREENSHOT";
        this.screenshotId = screenshotId;
        this.conversationId = conversationId;
        this.originalFilename = originalFilename;
        this.mimeType = mimeType;
        this.fileSizeBytes = fileSizeBytes;
        this.sha256Checksum = sha256Checksum;
        this.storageBucket = storageBucket;
        this.storageObjectKey = storageObjectKey;
        this.processingStatus = processingStatus != null ? processingStatus : OcrProcessingStatus.UPLOADED;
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
    public String getSourceType() { return sourceType; }
    public UUID getScreenshotId() { return screenshotId; }
    public void setScreenshotId(UUID screenshotId) { this.screenshotId = screenshotId; }
    public UUID getConversationId() { return conversationId; }
    public void setConversationId(UUID conversationId) { this.conversationId = conversationId; }
    public String getOriginalFilename() { return originalFilename; }
    public String getMimeType() { return mimeType; }
    public long getFileSizeBytes() { return fileSizeBytes; }
    public String getSha256Checksum() { return sha256Checksum; }
    public String getStorageBucket() { return storageBucket; }
    public String getStorageObjectKey() { return storageObjectKey; }
    public OcrProcessingStatus getProcessingStatus() { return processingStatus; }
    public void setProcessingStatus(OcrProcessingStatus processingStatus) { this.processingStatus = processingStatus; }
    public String getModelVersion() { return modelVersion; }
    public void setModelVersion(String modelVersion) { this.modelVersion = modelVersion; }
    public String getDetectedLanguage() { return detectedLanguage; }
    public void setDetectedLanguage(String detectedLanguage) { this.detectedLanguage = detectedLanguage; }
    public Integer getImageWidth() { return imageWidth; }
    public void setImageWidth(Integer imageWidth) { this.imageWidth = imageWidth; }
    public Integer getImageHeight() { return imageHeight; }
    public void setImageHeight(Integer imageHeight) { this.imageHeight = imageHeight; }
    public BigDecimal getOverallConfidence() { return overallConfidence; }
    public void setOverallConfidence(BigDecimal overallConfidence) { this.overallConfidence = overallConfidence; }
    public boolean isRequiresReview() { return requiresReview; }
    public void setRequiresReview(boolean requiresReview) { this.requiresReview = requiresReview; }
    public int getBlockCount() { return blockCount; }
    public void setBlockCount(int blockCount) { this.blockCount = blockCount; }
    public int getAttemptCount() { return attemptCount; }
    public void setAttemptCount(int attemptCount) { this.attemptCount = attemptCount; }
    public String getErrorCode() { return errorCode; }
    public void setErrorCode(String errorCode) { this.errorCode = errorCode; }
    public String getErrorMessage() { return errorMessage; }
    public void setErrorMessage(String errorMessage) { this.errorMessage = errorMessage; }
    public Map<String, Object> getOcrResult() { return ocrResult; }
    public void setOcrResult(Map<String, Object> ocrResult) { this.ocrResult = ocrResult; }
    public Map<String, Object> getExtractionMetadata() { return extractionMetadata; }
    public void setExtractionMetadata(Map<String, Object> extractionMetadata) {
        this.extractionMetadata = extractionMetadata != null ? new LinkedHashMap<>(extractionMetadata) : new LinkedHashMap<>();
    }
    public UUID getCreatedByUserId() { return createdByUserId; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getCompletedAt() { return completedAt; }
    public void setCompletedAt(OffsetDateTime completedAt) { this.completedAt = completedAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
}
