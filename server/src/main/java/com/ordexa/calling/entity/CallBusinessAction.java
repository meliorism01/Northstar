package com.ordexa.calling.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "call_business_actions")
public class CallBusinessAction {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "order_id", nullable = false, updatable = false)
    private UUID orderId;

    @Column(name = "customer_id", nullable = false, updatable = false)
    private UUID customerId;

    @Column(name = "call_session_id", nullable = false, updatable = false)
    private UUID callSessionId;

    @Column(name = "call_attempt_id", updatable = false)
    private UUID callAttemptId;

    @Column(name = "idempotency_key", nullable = false, updatable = false, length = 160)
    private String idempotencyKey;

    @Column(name = "webhook_event_id", updatable = false, length = 128)
    private String webhookEventId;

    @Enumerated(EnumType.STRING)
    @Column(name = "action_type", nullable = false, updatable = false, length = 40)
    private CallBusinessActionType actionType;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 32)
    private CallBusinessActionStatus status;

    @Column(name = "decision_category", nullable = false, length = 32)
    private String decisionCategory;

    @Column(name = "decision_reason", nullable = false, length = 48)
    private String decisionReason;

    @Column(name = "recognition_source", nullable = false, length = 24)
    private String recognitionSource;

    @Column(name = "source_state", length = 48)
    private String sourceState;

    @Column(name = "callback_preference", length = 24)
    private String callbackPreference;

    @Column(name = "scheduled_callback_at")
    private OffsetDateTime scheduledCallbackAt;

    @Column(name = "opt_out_requested", nullable = false)
    private boolean optOutRequested;

    @Column(name = "provisional_opt_out_active", nullable = false)
    private boolean provisionalOptOutActive = false;

    @Enumerated(EnumType.STRING)
    @Column(name = "opt_out_scope", length = 24)
    private OptOutScope optOutScope;

    @Column(name = "captured_order_version", nullable = false, updatable = false)
    private long capturedOrderVersion;

    @Column(name = "verified_shipping_address", length = 1024)
    private String verifiedShippingAddress;

    @Column(name = "assigned_to_user_id")
    private UUID assignedToUserId;

    @Column(name = "assigned_to_name", length = 160)
    private String assignedToName;

    @Column(name = "sla_due_at")
    private OffsetDateTime slaDueAt;

    @Column(name = "resolved_by_user_id")
    private UUID resolvedByUserId;

    @Column(name = "resolved_by_name", length = 160)
    private String resolvedByName;

    @Column(name = "resolution_code", length = 48)
    private String resolutionCode;

    @Column(name = "resolution_note", length = 512)
    private String resolutionNote;

    @Column(name = "rto_assessment_id")
    private UUID rtoAssessmentId;

    @Column(name = "nbie_recommendation_id")
    private UUID nbieRecommendationId;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "sanitized_metadata", nullable = false)
    private Map<String, Object> sanitizedMetadata = new LinkedHashMap<>();

    @Column(name = "resolved_at")
    private OffsetDateTime resolvedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    @Version
    @Column(name = "version", nullable = false)
    private long version;

    protected CallBusinessAction() {
    }

    public CallBusinessAction(
            UUID id,
            UUID merchantId,
            UUID orderId,
            UUID customerId,
            UUID callSessionId,
            UUID callAttemptId,
            String idempotencyKey,
            String webhookEventId,
            CallBusinessActionType actionType,
            CallBusinessActionStatus status,
            String decisionCategory,
            String decisionReason,
            String recognitionSource,
            String sourceState,
            String callbackPreference,
            boolean optOutRequested,
            long capturedOrderVersion,
            OffsetDateTime slaDueAt,
            Map<String, Object> sanitizedMetadata,
            OffsetDateTime createdAt) {
        this.id = id;
        this.merchantId = merchantId;
        this.orderId = orderId;
        this.customerId = customerId;
        this.callSessionId = callSessionId;
        this.callAttemptId = callAttemptId;
        this.idempotencyKey = idempotencyKey;
        this.webhookEventId = webhookEventId;
        this.actionType = actionType;
        this.status = status;
        this.decisionCategory = decisionCategory;
        this.decisionReason = decisionReason;
        this.recognitionSource = recognitionSource;
        this.sourceState = sourceState;
        this.callbackPreference = callbackPreference;
        this.optOutRequested = optOutRequested;
        this.capturedOrderVersion = capturedOrderVersion;
        this.slaDueAt = slaDueAt;
        this.sanitizedMetadata = sanitizedMetadata != null
                ? new LinkedHashMap<>(sanitizedMetadata)
                : new LinkedHashMap<>();
        this.createdAt = createdAt;
        this.updatedAt = createdAt;
        if (status == CallBusinessActionStatus.APPLIED_AUTOMATICALLY) {
            this.resolvedAt = createdAt;
            this.resolutionCode = decisionReason;
        }
    }

    @PreUpdate
    void touchUpdatedAt() {
        if (this.updatedAt == null) {
            this.updatedAt = OffsetDateTime.now();
        }
    }

    public void assignTo(UUID userId, String userName, OffsetDateTime slaDueAt, OffsetDateTime when) {
        this.assignedToUserId = userId;
        this.assignedToName = userName;
        if (slaDueAt != null) {
            this.slaDueAt = slaDueAt;
        }
        this.updatedAt = when;
    }

    public void markScheduled(
            String preference,
            OffsetDateTime scheduledAt,
            UUID actorUserId,
            String actorName,
            String note,
            OffsetDateTime when) {
        this.status = CallBusinessActionStatus.SCHEDULED;
        if (preference != null && !preference.isBlank()) {
            this.callbackPreference = preference;
        }
        this.scheduledCallbackAt = scheduledAt;
        this.resolvedByUserId = actorUserId;
        this.resolvedByName = actorName;
        this.resolutionCode = "CALLBACK_SCHEDULED";
        this.resolutionNote = sanitizeNote(note);
        this.resolvedAt = when;
        this.updatedAt = when;
    }

    public void markResolved(
            CallBusinessActionStatus terminalStatus,
            String resolutionCode,
            String note,
            UUID actorUserId,
            String actorName,
            String verifiedAddress,
            OffsetDateTime when) {
        this.status = terminalStatus;
        this.resolutionCode = resolutionCode;
        this.resolutionNote = sanitizeNote(note);
        this.resolvedByUserId = actorUserId;
        this.resolvedByName = actorName;
        if (verifiedAddress != null && !verifiedAddress.isBlank()) {
            this.verifiedShippingAddress = verifiedAddress.trim();
        }
        this.resolvedAt = when;
        this.updatedAt = when;
    }

    public void linkIntelligence(UUID rtoAssessmentId, UUID nbieRecommendationId, OffsetDateTime when) {
        if (rtoAssessmentId != null) {
            this.rtoAssessmentId = rtoAssessmentId;
        }
        if (nbieRecommendationId != null) {
            this.nbieRecommendationId = nbieRecommendationId;
        }
        this.updatedAt = when;
    }

    public void activateProvisionalOptOut(OptOutScope scope, OffsetDateTime when) {
        this.provisionalOptOutActive = true;
        this.optOutScope = scope != null ? scope : OptOutScope.VOICE_ONLY;
        this.sanitizedMetadata.put("provisionalOptOutActive", true);
        this.sanitizedMetadata.put("optOutScope", this.optOutScope.name());
        this.updatedAt = when;
    }

    public void clearProvisionalOptOut(OffsetDateTime when) {
        this.provisionalOptOutActive = false;
        this.sanitizedMetadata.put("provisionalOptOutActive", false);
        this.updatedAt = when;
    }

    public void setOptOutScope(OptOutScope scope) {
        this.optOutScope = scope;
        if (scope != null) {
            this.sanitizedMetadata.put("optOutScope", scope.name());
        }
    }

    private static String sanitizeNote(String note) {
        if (note == null) return null;
        String trimmed = note.trim();
        if (trimmed.isEmpty()) return null;
        return trimmed.length() <= 512 ? trimmed : trimmed.substring(0, 512);
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public UUID getOrderId() { return orderId; }
    public UUID getCustomerId() { return customerId; }
    public UUID getCallSessionId() { return callSessionId; }
    public UUID getCallAttemptId() { return callAttemptId; }
    public String getIdempotencyKey() { return idempotencyKey; }
    public String getWebhookEventId() { return webhookEventId; }
    public CallBusinessActionType getActionType() { return actionType; }
    public CallBusinessActionStatus getStatus() { return status; }
    public String getDecisionCategory() { return decisionCategory; }
    public String getDecisionReason() { return decisionReason; }
    public String getRecognitionSource() { return recognitionSource; }
    public String getSourceState() { return sourceState; }
    public String getCallbackPreference() { return callbackPreference; }
    public OffsetDateTime getScheduledCallbackAt() { return scheduledCallbackAt; }
    public boolean isOptOutRequested() { return optOutRequested; }
    public boolean isProvisionalOptOutActive() { return provisionalOptOutActive; }
    public OptOutScope getOptOutScope() { return optOutScope; }
    public long getCapturedOrderVersion() { return capturedOrderVersion; }
    public String getVerifiedShippingAddress() { return verifiedShippingAddress; }
    public UUID getAssignedToUserId() { return assignedToUserId; }
    public String getAssignedToName() { return assignedToName; }
    public OffsetDateTime getSlaDueAt() { return slaDueAt; }
    public UUID getResolvedByUserId() { return resolvedByUserId; }
    public String getResolvedByName() { return resolvedByName; }
    public String getResolutionCode() { return resolutionCode; }
    public String getResolutionNote() { return resolutionNote; }
    public UUID getRtoAssessmentId() { return rtoAssessmentId; }
    public UUID getNbieRecommendationId() { return nbieRecommendationId; }
    public Map<String, Object> getSanitizedMetadata() { return sanitizedMetadata; }
    public OffsetDateTime getResolvedAt() { return resolvedAt; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
    public long getVersion() { return version; }
}
