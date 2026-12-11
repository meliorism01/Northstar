package com.ordexa.intake.repository;

import com.ordexa.intake.entity.WhatsAppConversationMessage;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface WhatsAppConversationMessageRepository extends JpaRepository<WhatsAppConversationMessage, UUID> {
    List<WhatsAppConversationMessage> findByConversationIdAndMerchantIdOrderBySequenceIndexAsc(
            UUID conversationId,
            UUID merchantId);

    void deleteByConversationIdAndMerchantId(UUID conversationId, UUID merchantId);
}
