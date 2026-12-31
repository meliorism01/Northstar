package com.ordexa.calling.entity;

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
import java.util.UUID;

@Entity
@Table(name = "customer_calling_preferences")
public class CustomerCallingPreference {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "customer_id", nullable = false, updatable = false)
    private UUID customerId;

    @Column(name = "opted_out", nullable = false)
    private boolean optedOut = false;

    @Enumerated(EnumType.STRING)
    @Column(name = "opt_out_scope", nullable = false, length = 24)
    private OptOutScope optOutScope = OptOutScope.ALL_CHANNELS;

    @Column(name = "opted_out_reason", length = 255)
    private String optedOutReason;

    @Column(name = "opted_out_at")
    private OffsetDateTime optedOutAt;

    @Column(name = "restored_by_user_id")
    private UUID restoredByUserId;

    @Column(name = "restored_reason", length = 512)
    private String restoredReason;

    @Column(name = "restored_at")
    private OffsetDateTime restoredAt;

    @Column(name = "preferred_language", length = 16)
    private String preferredLanguage;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected CustomerCallingPreference() {
    }

    public CustomerCallingPreference(UUID merchantId, UUID customerId) {
        this.id = UUID.randomUUID();
        this.merchantId = merchantId;
        this.customerId = customerId;
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        this.createdAt = now;
        this.updatedAt = now;
    }

    @PrePersist
    void onCreate() {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        if (this.id == null) {
            this.id = UUID.randomUUID();
        }
        if (this.optOutScope == null) {
            this.optOutScope = OptOutScope.ALL_CHANNELS;
        }
        if (this.createdAt == null) {
            this.createdAt = now;
        }
        this.updatedAt = now;
    }

    @PreUpdate
    void onUpdate() {
        if (this.optOutScope == null) {
            this.optOutScope = OptOutScope.ALL_CHANNELS;
        }
        this.updatedAt = OffsetDateTime.now(ZoneOffset.UTC);
    }

    public void markOptedOut(String reason, OffsetDateTime when) {
        markOptedOut(reason, OptOutScope.ALL_CHANNELS, when);
    }

    public void markOptedOut(String reason, OptOutScope scope, OffsetDateTime when) {
        this.optedOut = true;
        this.optOutScope = scope != null ? scope : OptOutScope.ALL_CHANNELS;
        this.optedOutReason = reason != null && reason.length() > 255 ? reason.substring(0, 255) : reason;
        this.optedOutAt = when;
        this.restoredByUserId = null;
        this.restoredReason = null;
        this.restoredAt = null;
    }

    public void clearOptOut() {
        this.optedOut = false;
        this.optedOutReason = null;
        this.optedOutAt = null;
    }

    public void restoreContactEligibility(UUID authorizedAdminUserId, String reason, OffsetDateTime when) {
        this.optedOut = false;
        this.optedOutReason = null;
        this.optedOutAt = null;
        this.restoredByUserId = authorizedAdminUserId;
        this.restoredReason = reason != null && reason.length() > 512 ? reason.substring(0, 512) : reason;
        this.restoredAt = when;
    }

    public boolean blocksNonVoiceOutreach() {
        return optedOut && (optOutScope == null || optOutScope.blocksNonVoiceOutreach());
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public UUID getCustomerId() { return customerId; }
    public boolean isOptedOut() { return optedOut; }
    public OptOutScope getOptOutScope() { return optOutScope != null ? optOutScope : OptOutScope.ALL_CHANNELS; }
    public String getOptedOutReason() { return optedOutReason; }
    public OffsetDateTime getOptedOutAt() { return optedOutAt; }
    public UUID getRestoredByUserId() { return restoredByUserId; }
    public String getRestoredReason() { return restoredReason; }
    public OffsetDateTime getRestoredAt() { return restoredAt; }
    public String getPreferredLanguage() { return preferredLanguage; }
    public void setPreferredLanguage(String preferredLanguage) { this.preferredLanguage = preferredLanguage; }
}
