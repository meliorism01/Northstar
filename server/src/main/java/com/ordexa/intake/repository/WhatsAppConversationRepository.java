package com.ordexa.intake.repository;

import com.ordexa.intake.entity.WhatsAppConversation;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;

public interface WhatsAppConversationRepository extends JpaRepository<WhatsAppConversation, UUID> {
    Page<WhatsAppConversation> findByMerchantIdOrderByCreatedAtDesc(UUID merchantId, Pageable pageable);
    List<WhatsAppConversation> findByMerchantIdOrderByCreatedAtDesc(UUID merchantId);
    Optional<WhatsAppConversation> findByIdAndMerchantId(UUID id, UUID merchantId);
}
