package com.ordexa.intake.entity;

import com.ordexa.intake.model.IntakeEnums.ConversationIntent;
import com.ordexa.intake.model.IntakeEnums.MessageSenderRole;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.UUID;

@Entity
@Table(name = "whatsapp_conversation_messages")
public class WhatsAppConversationMessage {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "merchant_id", nullable = false, updatable = false)
    private UUID merchantId;

    @Column(name = "conversation_id", nullable = false, updatable = false)
    private UUID conversationId;

    @Column(name = "screenshot_id")
    private UUID screenshotId;

    @Column(name = "sequence_index", nullable = false)
    private int sequenceIndex;

    @Enumerated(EnumType.STRING)
    @Column(name = "sender_role", nullable = false, length = 24)
    private MessageSenderRole senderRole;

    @Column(name = "message_text", nullable = false, length = 2048)
    private String messageText;

    @Enumerated(EnumType.STRING)
    @Column(name = "detected_intent", length = 48)
    private ConversationIntent detectedIntent;

    @Column(name = "confidence", precision = 5, scale = 4)
    private BigDecimal confidence;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    protected WhatsAppConversationMessage() {
    }

    public WhatsAppConversationMessage(
            UUID merchantId,
            UUID conversationId,
            UUID screenshotId,
            int sequenceIndex,
            MessageSenderRole senderRole,
            String messageText,
            ConversationIntent detectedIntent,
            BigDecimal confidence) {
        this.id = UUID.randomUUID();
        this.merchantId = merchantId;
        this.conversationId = conversationId;
        this.screenshotId = screenshotId;
        this.sequenceIndex = sequenceIndex;
        this.senderRole = senderRole != null ? senderRole : MessageSenderRole.UNKNOWN;
        this.messageText = messageText;
        this.detectedIntent = detectedIntent;
        this.confidence = confidence;
        this.createdAt = OffsetDateTime.now(ZoneOffset.UTC);
    }

    @PrePersist
    void onCreate() {
        if (this.id == null) this.id = UUID.randomUUID();
        if (this.createdAt == null) this.createdAt = OffsetDateTime.now(ZoneOffset.UTC);
    }

    public UUID getId() { return id; }
    public UUID getMerchantId() { return merchantId; }
    public UUID getConversationId() { return conversationId; }
    public UUID getScreenshotId() { return screenshotId; }
    public int getSequenceIndex() { return sequenceIndex; }
    public MessageSenderRole getSenderRole() { return senderRole; }
    public String getMessageText() { return messageText; }
    public ConversationIntent getDetectedIntent() { return detectedIntent; }
    public BigDecimal getConfidence() { return confidence; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
}
