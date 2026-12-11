package com.ordexa.intake.entity;

import com.ordexa.intake.model.IntakeEnums.WebhookProcessingStatus;
import com.ordexa.store.entity.StorePlatform;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.UUID;

@Entity
@Table(name = "intake_webhook_events")
public class WebhookEventRecord {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "store_connection_id", nullable = false, updatable = false)
    private UUID storeConnectionId;

    @Enumerated(EnumType.STRING)
    @Column(name = "platform", nullable = false, length = 32)
    private StorePlatform platform;

    @Column(name = "webhook_event_id", nullable = false, length = 160)
    private String webhookEventId;

    @Column(name = "topic", nullable = false, length = 96)
    private String topic;

    @Column(name = "external_resource_id", length = 128)
    private String externalResourceId;

    @Column(name = "external_updated_at")
    private OffsetDateTime externalUpdatedAt;

    @Column(name = "signature_verified", nullable = false)
    private boolean signatureVerified;

    @Column(name = "payload_sha256", nullable = false, length = 64)
    private String payloadSha256;

    @Column(name = "payload_storage_key", length = 512)
    private String payloadStorageKey;

    @Enumerated(EnumType.STRING)
    @Column(name = "processing_status", nullable = false, length = 32)
    private WebhookProcessingStatus processingStatus;

    @Column(name = "attempt_count", nullable = false)
    private int attemptCount = 1;

    @Column(name = "error_message", length = 512)
    private String errorMessage;

    @Column(name = "received_at", nullable = false, updatable = false)
    private OffsetDateTime receivedAt;

    @Column(name = "processed_at")
    private OffsetDateTime processedAt;

    protected WebhookEventRecord() {
    }

    public WebhookEventRecord(
            UUID merchantId,
            UUID storeConnectionId,
            StorePlatform platform,
            String webhookEventId,
            String topic,
            String externalResourceId,
            OffsetDateTime externalUpdatedAt,
            boolean signatureVerified,
            String payloadSha256,
            String payloadStorageKey,
            WebhookProcessingStatus processingStatus,
            OffsetDateTime receivedAt) {
        this.id = UUID.randomUUID();
        this.merchantId = merchantId;
        this.storeConnectionId = storeConnectionId;
        this.platform = platform;
        this.webhookEventId = webhookEventId;
        this.topic = topic;
        this.externalResourceId = externalResourceId;
        this.externalUpdatedAt = externalUpdatedAt;
        this.signatureVerified = signatureVerified;
        this.payloadSha256 = payloadSha256;
        this.payloadStorageKey = payloadStorageKey;
        this.processingStatus = processingStatus;
        this.receivedAt = receivedAt != null ? receivedAt : OffsetDateTime.now(ZoneOffset.UTC);
    }

    @PrePersist
    void onCreate() {
        if (this.id == null) this.id = UUID.randomUUID();
        if (this.receivedAt == null) this.receivedAt = OffsetDateTime.now(ZoneOffset.UTC);
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public UUID getStoreConnectionId() { return storeConnectionId; }
    public StorePlatform getPlatform() { return platform; }
    public String getWebhookEventId() { return webhookEventId; }
    public String getTopic() { return topic; }
    public String getExternalResourceId() { return externalResourceId; }
    public OffsetDateTime getExternalUpdatedAt() { return externalUpdatedAt; }
    public boolean isSignatureVerified() { return signatureVerified; }
    public String getPayloadSha256() { return payloadSha256; }
    public String getPayloadStorageKey() { return payloadStorageKey; }
    public WebhookProcessingStatus getProcessingStatus() { return processingStatus; }
    public void setProcessingStatus(WebhookProcessingStatus processingStatus) { this.processingStatus = processingStatus; }
    public int getAttemptCount() { return attemptCount; }
    public void setAttemptCount(int attemptCount) { this.attemptCount = attemptCount; }
    public String getErrorMessage() { return errorMessage; }
    public void setErrorMessage(String errorMessage) { this.errorMessage = errorMessage; }
    public OffsetDateTime getReceivedAt() { return receivedAt; }
    public OffsetDateTime getProcessedAt() { return processedAt; }
    public void setProcessedAt(OffsetDateTime processedAt) { this.processedAt = processedAt; }
}
