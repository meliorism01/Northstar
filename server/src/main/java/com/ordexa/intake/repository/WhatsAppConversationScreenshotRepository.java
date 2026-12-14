package com.ordexa.intake.repository;

import com.ordexa.intake.entity.WhatsAppConversationScreenshot;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface WhatsAppConversationScreenshotRepository extends JpaRepository<WhatsAppConversationScreenshot, UUID> {
    List<WhatsAppConversationScreenshot> findByConversationIdAndMerchantIdOrderBySequenceIndexAsc(
            UUID conversationId,
            UUID merchantId);

    Optional<WhatsAppConversationScreenshot> findByIdAndMerchantId(UUID id, UUID merchantId);

    boolean existsByMerchantIdAndConversationIdAndSha256Checksum(
            UUID merchantId,
            UUID conversationId,
            String sha256Checksum);

    int countByConversationIdAndMerchantId(UUID conversationId, UUID merchantId);

    List<WhatsAppConversationScreenshot> findByMerchantIdAndSha256Checksum(
            UUID merchantId,
            String sha256Checksum);
}
