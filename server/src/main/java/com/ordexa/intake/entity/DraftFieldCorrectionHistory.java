package com.ordexa.intake.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "draft_field_correction_history")
public class DraftFieldCorrectionHistory {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "draft_id", nullable = false, updatable = false)
    private UUID draftId;

    @Column(name = "field_path", nullable = false, length = 128)
    private String fieldPath;

    @Column(name = "previous_value", columnDefinition = "TEXT")
    private String previousValue;

    @Column(name = "new_value", columnDefinition = "TEXT")
    private String newValue;

    @Column(name = "action_type", nullable = false, length = 32)
    private String actionType;

    @Column(name = "actor_user_id")
    private UUID actorUserId;

    @Column(name = "reason", length = 512)
    private String reason;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    protected DraftFieldCorrectionHistory() {
    }

    public DraftFieldCorrectionHistory(
            UUID id,
            UUID merchantId,
            UUID draftId,
            String fieldPath,
            String previousValue,
            String newValue,
            String actionType,
            UUID actorUserId,
            String reason,
            OffsetDateTime createdAt) {
        this.id = id;
        this.merchantId = merchantId;
        this.draftId = draftId;
        this.fieldPath = fieldPath;
        this.previousValue = previousValue;
        this.newValue = newValue;
        this.actionType = actionType;
        this.actorUserId = actorUserId;
        this.reason = reason;
        this.createdAt = createdAt;
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public UUID getDraftId() { return draftId; }
    public String getFieldPath() { return fieldPath; }
    public String getPreviousValue() { return previousValue; }
    public String getNewValue() { return newValue; }
    public String getActionType() { return actionType; }
    public UUID getActorUserId() { return actorUserId; }
    public String getReason() { return reason; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
}
