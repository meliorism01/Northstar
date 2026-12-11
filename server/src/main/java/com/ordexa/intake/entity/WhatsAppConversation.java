package com.ordexa.intake.entity;

import com.ordexa.intake.model.IntakeEnums.ConversationIntent;
import com.ordexa.intake.model.IntakeEnums.DraftLifecycleStatus;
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
import java.util.UUID;

@Entity
@Table(name = "whatsapp_conversations")
public class WhatsAppConversation {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "import_job_id")
    private UUID importJobId;

    @Column(name = "conversation_label", nullable = false, length = 160)
    private String conversationLabel;

    @Column(name = "customer_hint_name", length = 160)
    private String customerHintName;

    @Column(name = "customer_hint_phone", length = 32)
    private String customerHintPhone;

    @Enumerated(EnumType.STRING)
    @Column(name = "detected_intent", length = 48)
    private ConversationIntent detectedIntent;

    @Column(name = "intent_confidence", precision = 5, scale = 4)
    private BigDecimal intentConfidence;

    @Enumerated(EnumType.STRING)
    @Column(name = "processing_status", nullable = false, length = 32)
    private DraftLifecycleStatus processingStatus;

    @Column(name = "screenshot_count", nullable = false)
    private int screenshotCount = 0;

    @Column(name = "extraction_schema_version", nullable = false, length = 32)
    private String extractionSchemaVersion = "EXTRACTION_SCHEMA_V1";

    @Column(name = "extraction_provider_id", length = 64)
    private String extractionProviderId;

    @Column(name = "is_stub_extraction", nullable = false)
    private boolean stubExtraction = true;

    @Column(name = "created_by_user_id")
    private UUID createdByUserId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected WhatsAppConversation() {
    }

    public WhatsAppConversation(
            UUID id,
            UUID merchantId,
            UUID importJobId,
            String conversationLabel,
            String customerHintName,
            String customerHintPhone,
            DraftLifecycleStatus processingStatus,
            UUID createdByUserId) {
        this.id = id != null ? id : UUID.randomUUID();
        this.merchantId = merchantId;
        this.importJobId = importJobId;
        this.conversationLabel = conversationLabel;
        this.customerHintName = customerHintName;
        this.customerHintPhone = customerHintPhone;
        this.processingStatus = processingStatus;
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
    public UUID getImportJobId() { return importJobId; }
    public String getConversationLabel() { return conversationLabel; }
    public String getCustomerHintName() { return customerHintName; }
    public String getCustomerHintPhone() { return customerHintPhone; }
    public ConversationIntent getDetectedIntent() { return detectedIntent; }
    public void setDetectedIntent(ConversationIntent detectedIntent) { this.detectedIntent = detectedIntent; }
    public BigDecimal getIntentConfidence() { return intentConfidence; }
    public void setIntentConfidence(BigDecimal intentConfidence) { this.intentConfidence = intentConfidence; }
    public DraftLifecycleStatus getProcessingStatus() { return processingStatus; }
    public void setProcessingStatus(DraftLifecycleStatus processingStatus) { this.processingStatus = processingStatus; }
    public int getScreenshotCount() { return screenshotCount; }
    public void setScreenshotCount(int screenshotCount) { this.screenshotCount = screenshotCount; }
    public String getExtractionSchemaVersion() { return extractionSchemaVersion; }
    public void setExtractionSchemaVersion(String extractionSchemaVersion) { this.extractionSchemaVersion = extractionSchemaVersion; }
    public String getExtractionProviderId() { return extractionProviderId; }
    public void setExtractionProviderId(String extractionProviderId) { this.extractionProviderId = extractionProviderId; }
    public boolean isStubExtraction() { return stubExtraction; }
    public void setStubExtraction(boolean stubExtraction) { this.stubExtraction = stubExtraction; }
    public UUID getCreatedByUserId() { return createdByUserId; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
}
