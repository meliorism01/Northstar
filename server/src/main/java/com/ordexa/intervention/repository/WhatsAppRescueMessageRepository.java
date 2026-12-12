package com.ordexa.intervention.repository;

import com.ordexa.intervention.entity.WhatsAppRescueMessage;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface WhatsAppRescueMessageRepository extends JpaRepository<WhatsAppRescueMessage, UUID> {

    Optional<WhatsAppRescueMessage> findByIdempotencyKey(String idempotencyKey);

    List<WhatsAppRescueMessage> findByMerchantIdAndOrderIdOrderBySentAtDesc(UUID merchantId, UUID orderId);
}
