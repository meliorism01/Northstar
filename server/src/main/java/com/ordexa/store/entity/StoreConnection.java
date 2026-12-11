package com.ordexa.store.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.UUID;

@Entity
@Table(name = "store_connections")
public class StoreConnection {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Enumerated(EnumType.STRING)
    @Column(name = "platform", nullable = false, length = 32)
    private StorePlatform platform;

    @Column(name = "store_name", nullable = false, length = 160)
    private String storeName;

    @Column(name = "store_domain", nullable = false, length = 255)
    private String storeDomain;

    @Enumerated(EnumType.STRING)
    @Column(name = "connection_status", nullable = false, length = 32)
    private StoreConnectionStatus connectionStatus = StoreConnectionStatus.DISCONNECTED;

    @Column(name = "encrypted_access_token", length = 1024)
    private String encryptedAccessToken;

    @Column(name = "encrypted_api_key", length = 1024)
    private String encryptedApiKey;

    @Column(name = "encrypted_api_secret", length = 1024)
    private String encryptedApiSecret;

    @Column(name = "encrypted_webhook_secret", length = 1024)
    private String encryptedWebhookSecret;

    @Column(name = "granted_scopes", length = 512)
    private String grantedScopes;

    @Column(name = "api_version", length = 32)
    private String apiVersion;

    @Column(name = "oauth_state_nonce", length = 128)
    private String oauthStateNonce;

    @Column(name = "oauth_state_expires_at")
    private OffsetDateTime oauthStateExpiresAt;

    @Enumerated(EnumType.STRING)
    @Column(name = "webhook_health_status", nullable = false, length = 32)
    private WebhookHealthStatus webhookHealthStatus = WebhookHealthStatus.UNVERIFIED;

    @Column(name = "orders_synced_count", nullable = false)
    private long ordersSyncedCount = 0L;

    @Column(name = "last_sync_at")
    private OffsetDateTime lastSyncAt;

    @Column(name = "last_webhook_at")
    private OffsetDateTime lastWebhookAt;

    @Column(name = "last_error_message", length = 512)
    private String lastErrorMessage;

    @Version
    @Column(name = "version", nullable = false)
    private long version;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected StoreConnection() {
    }

    public StoreConnection(
            UUID id,
            UUID merchantId,
            StorePlatform platform,
            String storeName,
            String storeDomain,
            StoreConnectionStatus connectionStatus) {
        this.id = id != null ? id : UUID.randomUUID();
        this.merchantId = merchantId;
        this.platform = platform;
        this.storeName = storeName;
        this.storeDomain = storeDomain;
        this.connectionStatus = connectionStatus != null ? connectionStatus : StoreConnectionStatus.DISCONNECTED;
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
        if (this.createdAt == null) {
            this.createdAt = now;
        }
        this.updatedAt = now;
    }

    @PreUpdate
    void onUpdate() {
        this.updatedAt = OffsetDateTime.now(ZoneOffset.UTC);
    }

    public void incrementSyncedOrders(long delta, OffsetDateTime when) {
        this.ordersSyncedCount += Math.max(0L, delta);
        this.lastSyncAt = when;
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public StorePlatform getPlatform() { return platform; }
    public String getStoreName() { return storeName; }
    public void setStoreName(String storeName) { this.storeName = storeName; }
    public String getStoreDomain() { return storeDomain; }
    public void setStoreDomain(String storeDomain) { this.storeDomain = storeDomain; }
    public StoreConnectionStatus getConnectionStatus() { return connectionStatus; }
    public void setConnectionStatus(StoreConnectionStatus connectionStatus) { this.connectionStatus = connectionStatus; }
    public String getEncryptedAccessToken() { return encryptedAccessToken; }
    public void setEncryptedAccessToken(String encryptedAccessToken) { this.encryptedAccessToken = encryptedAccessToken; }
    public String getEncryptedApiKey() { return encryptedApiKey; }
    public void setEncryptedApiKey(String encryptedApiKey) { this.encryptedApiKey = encryptedApiKey; }
    public String getEncryptedApiSecret() { return encryptedApiSecret; }
    public void setEncryptedApiSecret(String encryptedApiSecret) { this.encryptedApiSecret = encryptedApiSecret; }
    public String getEncryptedWebhookSecret() { return encryptedWebhookSecret; }
    public void setEncryptedWebhookSecret(String encryptedWebhookSecret) { this.encryptedWebhookSecret = encryptedWebhookSecret; }
    public String getGrantedScopes() { return grantedScopes; }
    public void setGrantedScopes(String grantedScopes) { this.grantedScopes = grantedScopes; }
    public String getApiVersion() { return apiVersion; }
    public void setApiVersion(String apiVersion) { this.apiVersion = apiVersion; }
    public String getOauthStateNonce() { return oauthStateNonce; }
    public void setOauthStateNonce(String oauthStateNonce) { this.oauthStateNonce = oauthStateNonce; }
    public OffsetDateTime getOauthStateExpiresAt() { return oauthStateExpiresAt; }
    public void setOauthStateExpiresAt(OffsetDateTime oauthStateExpiresAt) { this.oauthStateExpiresAt = oauthStateExpiresAt; }
    public WebhookHealthStatus getWebhookHealthStatus() { return webhookHealthStatus; }
    public void setWebhookHealthStatus(WebhookHealthStatus webhookHealthStatus) { this.webhookHealthStatus = webhookHealthStatus; }
    public long getOrdersSyncedCount() { return ordersSyncedCount; }
    public OffsetDateTime getLastSyncAt() { return lastSyncAt; }
    public void setLastSyncAt(OffsetDateTime lastSyncAt) { this.lastSyncAt = lastSyncAt; }
    public OffsetDateTime getLastWebhookAt() { return lastWebhookAt; }
    public void setLastWebhookAt(OffsetDateTime lastWebhookAt) { this.lastWebhookAt = lastWebhookAt; }
    public String getLastErrorMessage() { return lastErrorMessage; }
    public void setLastErrorMessage(String lastErrorMessage) { this.lastErrorMessage = lastErrorMessage; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
}
