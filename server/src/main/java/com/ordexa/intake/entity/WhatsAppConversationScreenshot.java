package com.ordexa.intake.entity;

import com.ordexa.intake.model.IntakeEnums.DraftLifecycleStatus;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "whatsapp_conversation_screenshots")
public class WhatsAppConversationScreenshot {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "conversation_id", nullable = false, updatable = false)
    private UUID conversationId;

    @Column(name = "sequence_index", nullable = false)
    private int sequenceIndex;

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

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "ocr_result")
    private Map<String, Object> ocrResult = new LinkedHashMap<>();

    @Enumerated(EnumType.STRING)
    @Column(name = "processing_status", nullable = false, length = 32)
    private DraftLifecycleStatus processingStatus;

    @Column(name = "uploaded_at", nullable = false, updatable = false)
    private OffsetDateTime uploadedAt;

    protected WhatsAppConversationScreenshot() {
    }

    public WhatsAppConversationScreenshot(
            UUID id,
            UUID merchantId,
            UUID conversationId,
            int sequenceIndex,
            String originalFilename,
            String mimeType,
            long fileSizeBytes,
            String sha256Checksum,
            String storageBucket,
            String storageObjectKey,
            DraftLifecycleStatus processingStatus) {
        this.id = id != null ? id : UUID.randomUUID();
        this.merchantId = merchantId;
        this.conversationId = conversationId;
        this.sequenceIndex = sequenceIndex;
        this.originalFilename = originalFilename;
        this.mimeType = mimeType;
        this.fileSizeBytes = fileSizeBytes;
        this.sha256Checksum = sha256Checksum;
        this.storageBucket = storageBucket;
        this.storageObjectKey = storageObjectKey;
        this.processingStatus = processingStatus;
        this.uploadedAt = OffsetDateTime.now(ZoneOffset.UTC);
    }

    @PrePersist
    void onCreate() {
        if (this.id == null) this.id = UUID.randomUUID();
        if (this.uploadedAt == null) this.uploadedAt = OffsetDateTime.now(ZoneOffset.UTC);
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public UUID getConversationId() { return conversationId; }
    public int getSequenceIndex() { return sequenceIndex; }
    public String getOriginalFilename() { return originalFilename; }
    public String getMimeType() { return mimeType; }
    public long getFileSizeBytes() { return fileSizeBytes; }
    public String getSha256Checksum() { return sha256Checksum; }
    public String getStorageBucket() { return storageBucket; }
    public String getStorageObjectKey() { return storageObjectKey; }
    public Map<String, Object> getOcrResult() { return ocrResult; }
    public void setOcrResult(Map<String, Object> ocrResult) {
        this.ocrResult = ocrResult != null ? new LinkedHashMap<>(ocrResult) : new LinkedHashMap<>();
    }
    public DraftLifecycleStatus getProcessingStatus() { return processingStatus; }
    public void setProcessingStatus(DraftLifecycleStatus processingStatus) { this.processingStatus = processingStatus; }
    public OffsetDateTime getUploadedAt() { return uploadedAt; }
}
