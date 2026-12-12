package com.ordexa.ai.entity;

import com.ordexa.intake.model.IntakeEnums.ConversationIntent;
import com.ordexa.intake.model.IntakeEnums.IntentLifecycleStatus;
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
import java.util.List;
import java.util.UUID;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "ai_detected_intents")
public class AiDetectedIntent {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "analysis_id", nullable = false, updatable = false)
    private UUID analysisId;

    @Column(name = "conversation_id")
    private UUID conversationId;

    @Enumerated(EnumType.STRING)
    @Column(name = "intent_type", nullable = false, length = 48)
    private ConversationIntent intentType;

    @Enumerated(EnumType.STRING)
    @Column(name = "lifecycle_status", nullable = false, length = 32)
    private IntentLifecycleStatus lifecycleStatus;

    @Column(name = "confidence", nullable = false, precision = 5, scale = 4)
    private BigDecimal confidence;

    @Column(name = "requires_verification", nullable = false)
    private boolean requiresVerification = true;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "evidence", nullable = false)
    private List<String> evidence = new ArrayList<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "message_references", nullable = false)
    private List<String> messageReferences = new ArrayList<>();

    @Column(name = "supersedes_intent_id")
    private UUID supersedesIntentId;

    @Column(name = "resolution_note", length = 512)
    private String resolutionNote;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected AiDetectedIntent() {
    }

    public AiDetectedIntent(
            UUID merchantId,
            UUID analysisId,
            UUID conversationId,
            ConversationIntent intentType,
            IntentLifecycleStatus lifecycleStatus,
            BigDecimal confidence,
            boolean requiresVerification,
            List<String> evidence,
            List<String> messageReferences) {
        this.id = UUID.randomUUID();
        this.merchantId = merchantId;
        this.analysisId = analysisId;
        this.conversationId = conversationId;
        this.intentType = intentType;
        this.lifecycleStatus = lifecycleStatus;
        this.confidence = confidence;
        this.requiresVerification = requiresVerification;
        this.evidence = evidence != null ? new ArrayList<>(evidence) : new ArrayList<>();
        this.messageReferences = messageReferences != null ? new ArrayList<>(messageReferences) : new ArrayList<>();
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
    public UUID getAnalysisId() { return analysisId; }
    public UUID getConversationId() { return conversationId; }
    public ConversationIntent getIntentType() { return intentType; }
    public IntentLifecycleStatus getLifecycleStatus() { return lifecycleStatus; }
    public void setLifecycleStatus(IntentLifecycleStatus lifecycleStatus) { this.lifecycleStatus = lifecycleStatus; }
    public BigDecimal getConfidence() { return confidence; }
    public boolean isRequiresVerification() { return requiresVerification; }
    public List<String> getEvidence() { return evidence; }
    public List<String> getMessageReferences() { return messageReferences; }
    public UUID getSupersedesIntentId() { return supersedesIntentId; }
    public void setSupersedesIntentId(UUID supersedesIntentId) { this.supersedesIntentId = supersedesIntentId; }
    public String getResolutionNote() { return resolutionNote; }
    public void setResolutionNote(String resolutionNote) { this.resolutionNote = resolutionNote; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
}
