package com.ordexa.intake.entity;

import com.ordexa.order.entity.OrderSource;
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
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "intake_import_mapping_profiles")
public class ImportMappingProfile {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "profile_name", nullable = false, length = 120)
    private String profileName;

    @Enumerated(EnumType.STRING)
    @Column(name = "source_type", nullable = false, length = 32)
    private OrderSource sourceType = OrderSource.CSV;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "column_mappings", nullable = false)
    private Map<String, String> columnMappings = new LinkedHashMap<>();

    @Column(name = "is_default", nullable = false)
    private boolean defaultProfile = false;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected ImportMappingProfile() {
    }

    public ImportMappingProfile(
            UUID merchantId,
            String profileName,
            Map<String, String> columnMappings,
            boolean defaultProfile) {
        this.id = UUID.randomUUID();
        this.merchantId = merchantId;
        this.profileName = profileName;
        this.sourceType = OrderSource.CSV;
        this.columnMappings = columnMappings != null ? new LinkedHashMap<>(columnMappings) : new LinkedHashMap<>();
        this.defaultProfile = defaultProfile;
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
    public String getProfileName() { return profileName; }
    public void setProfileName(String profileName) { this.profileName = profileName; }
    public OrderSource getSourceType() { return sourceType; }
    public Map<String, String> getColumnMappings() { return columnMappings; }
    public void setColumnMappings(Map<String, String> columnMappings) {
        this.columnMappings = columnMappings != null ? new LinkedHashMap<>(columnMappings) : new LinkedHashMap<>();
    }
    public boolean isDefaultProfile() { return defaultProfile; }
    public void setDefaultProfile(boolean defaultProfile) { this.defaultProfile = defaultProfile; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
}
