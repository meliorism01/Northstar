package com.ordexa.intake.entity;

import com.ordexa.intake.model.IntakeEnums.DraftLifecycleStatus;
import com.ordexa.order.entity.OrderSource;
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
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "intake_order_drafts")
public class OrderDraft {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Enumerated(EnumType.STRING)
    @Column(name = "source_type", nullable = false, length = 32)
    private OrderSource sourceType;

    @Column(name = "conversation_id")
    private UUID conversationId;

    @Column(name = "import_job_id")
    private UUID importJobId;

    @Column(name = "store_connection_id")
    private UUID storeConnectionId;

    @Column(name = "external_order_id", length = 128)
    private String externalOrderId;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 32)
    private DraftLifecycleStatus status;

    @Column(name = "is_ai_extracted", nullable = false)
    private boolean aiExtracted = false;

    @Column(name = "is_stub_provider", nullable = false)
    private boolean stubProvider = false;

    @Column(name = "extraction_provider_info", length = 128)
    private String extractionProviderInfo;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "customer_data", nullable = false)
    private Map<String, Object> customerData = new LinkedHashMap<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "shipping_address_data", nullable = false)
    private Map<String, Object> shippingAddressData = new LinkedHashMap<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "billing_address_data")
    private Map<String, Object> billingAddressData;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "items_data", nullable = false)
    private List<Map<String, Object>> itemsData = new ArrayList<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "financial_data", nullable = false)
    private Map<String, Object> financialData = new LinkedHashMap<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "field_provenance", nullable = false)
    private Map<String, Object> fieldProvenance = new LinkedHashMap<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "missing_fields", nullable = false)
    private List<String> missingFields = new ArrayList<>();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "validation_issues", nullable = false)
    private List<Map<String, Object>> validationIssues = new ArrayList<>();

    @Column(name = "merchant_notes", length = 1024)
    private String merchantNotes;

    @Column(name = "customer_instructions", length = 1024)
    private String customerInstructions;

    @Column(name = "approved_order_id")
    private UUID approvedOrderId;

    @Column(name = "reviewed_by_user_id")
    private UUID reviewedByUserId;

    @Column(name = "review_note", length = 512)
    private String reviewNote;

    @Column(name = "reviewed_at")
    private OffsetDateTime reviewedAt;

    @Version
    @Column(name = "version", nullable = false)
    private long version;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    protected OrderDraft() {
    }

    public OrderDraft(
            UUID id,
            UUID merchantId,
            OrderSource sourceType,
            UUID conversationId,
            UUID importJobId,
            UUID storeConnectionId,
            String externalOrderId,
            DraftLifecycleStatus status,
            boolean aiExtracted,
            boolean stubProvider,
            String extractionProviderInfo) {
        this.id = id != null ? id : UUID.randomUUID();
        this.merchantId = merchantId;
        this.sourceType = sourceType;
        this.conversationId = conversationId;
        this.importJobId = importJobId;
        this.storeConnectionId = storeConnectionId;
        this.externalOrderId = externalOrderId;
        this.status = status;
        this.aiExtracted = aiExtracted;
        this.stubProvider = stubProvider;
        this.extractionProviderInfo = extractionProviderInfo;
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
    public OrderSource getSourceType() { return sourceType; }
    public UUID getConversationId() { return conversationId; }
    public UUID getImportJobId() { return importJobId; }
    public UUID getStoreConnectionId() { return storeConnectionId; }
    public String getExternalOrderId() { return externalOrderId; }
    public DraftLifecycleStatus getStatus() { return status; }
    public void setStatus(DraftLifecycleStatus status) { this.status = status; }
    public boolean isAiExtracted() { return aiExtracted; }
    public boolean isStubProvider() { return stubProvider; }
    public void setStubProvider(boolean stubProvider) { this.stubProvider = stubProvider; }
    public String getExtractionProviderInfo() { return extractionProviderInfo; }
    public void setExtractionProviderInfo(String extractionProviderInfo) { this.extractionProviderInfo = extractionProviderInfo; }
    public Map<String, Object> getCustomerData() { return customerData; }
    public void setCustomerData(Map<String, Object> customerData) {
        this.customerData = customerData != null ? new LinkedHashMap<>(customerData) : new LinkedHashMap<>();
    }
    public Map<String, Object> getShippingAddressData() { return shippingAddressData; }
    public void setShippingAddressData(Map<String, Object> shippingAddressData) {
        this.shippingAddressData = shippingAddressData != null ? new LinkedHashMap<>(shippingAddressData) : new LinkedHashMap<>();
    }
    public Map<String, Object> getBillingAddressData() { return billingAddressData; }
    public void setBillingAddressData(Map<String, Object> billingAddressData) { this.billingAddressData = billingAddressData; }
    public List<Map<String, Object>> getItemsData() { return itemsData; }
    public void setItemsData(List<Map<String, Object>> itemsData) {
        this.itemsData = itemsData != null ? new ArrayList<>(itemsData) : new ArrayList<>();
    }
    public Map<String, Object> getFinancialData() { return financialData; }
    public void setFinancialData(Map<String, Object> financialData) {
        this.financialData = financialData != null ? new LinkedHashMap<>(financialData) : new LinkedHashMap<>();
    }
    public Map<String, Object> getFieldProvenance() { return fieldProvenance; }
    public void setFieldProvenance(Map<String, Object> fieldProvenance) {
        this.fieldProvenance = fieldProvenance != null ? new LinkedHashMap<>(fieldProvenance) : new LinkedHashMap<>();
    }
    public List<String> getMissingFields() { return missingFields; }
    public void setMissingFields(List<String> missingFields) {
        this.missingFields = missingFields != null ? new ArrayList<>(missingFields) : new ArrayList<>();
    }
    public List<Map<String, Object>> getValidationIssues() { return validationIssues; }
    public void setValidationIssues(List<Map<String, Object>> validationIssues) {
        this.validationIssues = validationIssues != null ? new ArrayList<>(validationIssues) : new ArrayList<>();
    }
    public String getMerchantNotes() { return merchantNotes; }
    public void setMerchantNotes(String merchantNotes) { this.merchantNotes = merchantNotes; }
    public String getCustomerInstructions() { return customerInstructions; }
    public void setCustomerInstructions(String customerInstructions) { this.customerInstructions = customerInstructions; }
    public UUID getApprovedOrderId() { return approvedOrderId; }
    public void setApprovedOrderId(UUID approvedOrderId) { this.approvedOrderId = approvedOrderId; }
    public UUID getReviewedByUserId() { return reviewedByUserId; }
    public void setReviewedByUserId(UUID reviewedByUserId) { this.reviewedByUserId = reviewedByUserId; }
    public String getReviewNote() { return reviewNote; }
    public void setReviewNote(String reviewNote) { this.reviewNote = reviewNote; }
    public OffsetDateTime getReviewedAt() { return reviewedAt; }
    public void setReviewedAt(OffsetDateTime reviewedAt) { this.reviewedAt = reviewedAt; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public OffsetDateTime getUpdatedAt() { return updatedAt; }
}
