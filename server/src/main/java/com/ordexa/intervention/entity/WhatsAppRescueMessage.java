package com.ordexa.intervention.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "whatsapp_rescue_messages")
public class WhatsAppRescueMessage {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "order_id", nullable = false, updatable = false)
    private UUID orderId;

    @Column(name = "customer_id", nullable = false, updatable = false)
    private UUID customerId;

    @Column(name = "recommendation_id")
    private UUID recommendationId;

    @Column(name = "workflow_type", nullable = false, length = 48)
    private String workflowType;

    @Column(name = "language_code", nullable = false, length = 16)
    private String languageCode;

    @Column(name = "template_name", nullable = false, length = 64)
    private String templateName;

    @Column(name = "message_body", nullable = false, length = 1024)
    private String messageBody;

    @Column(name = "delivery_status", nullable = false, length = 32)
    private String deliveryStatus;

    @Column(name = "customer_response", length = 512)
    private String customerResponse;

    @Column(name = "sandbox_mode", nullable = false)
    private boolean sandboxMode = true;

    @Column(name = "idempotency_key", nullable = false, length = 160)
    private String idempotencyKey;

    @Column(name = "sent_at", nullable = false)
    private OffsetDateTime sentAt;

    @Column(name = "responded_at")
    private OffsetDateTime respondedAt;

    protected WhatsAppRescueMessage() {
    }

    public WhatsAppRescueMessage(
            UUID id,
            UUID merchantId,
            UUID orderId,
            UUID customerId,
            UUID recommendationId,
            String workflowType,
            String languageCode,
            String templateName,
            String messageBody,
            String deliveryStatus,
            boolean sandboxMode,
            String idempotencyKey,
            OffsetDateTime sentAt) {
        this.id = id;
        this.merchantId = merchantId;
        this.orderId = orderId;
        this.customerId = customerId;
        this.recommendationId = recommendationId;
        this.workflowType = workflowType;
        this.languageCode = languageCode;
        this.templateName = templateName;
        this.messageBody = messageBody;
        this.deliveryStatus = deliveryStatus;
        this.sandboxMode = sandboxMode;
        this.idempotencyKey = idempotencyKey;
        this.sentAt = sentAt;
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public UUID getOrderId() { return orderId; }
    public UUID getCustomerId() { return customerId; }
    public UUID getRecommendationId() { return recommendationId; }
    public String getWorkflowType() { return workflowType; }
    public String getLanguageCode() { return languageCode; }
    public String getTemplateName() { return templateName; }
    public String getMessageBody() { return messageBody; }
    public String getDeliveryStatus() { return deliveryStatus; }
    public void setDeliveryStatus(String deliveryStatus) { this.deliveryStatus = deliveryStatus; }
    public String getCustomerResponse() { return customerResponse; }
    public void setCustomerResponse(String customerResponse) { this.customerResponse = customerResponse; }
    public boolean isSandboxMode() { return sandboxMode; }
    public String getIdempotencyKey() { return idempotencyKey; }
    public OffsetDateTime getSentAt() { return sentAt; }
    public OffsetDateTime getRespondedAt() { return respondedAt; }
    public void setRespondedAt(OffsetDateTime respondedAt) { this.respondedAt = respondedAt; }
}
