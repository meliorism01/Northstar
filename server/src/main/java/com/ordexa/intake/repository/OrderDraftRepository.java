package com.ordexa.intake.repository;

import com.ordexa.intake.entity.OrderDraft;
import com.ordexa.intake.model.IntakeEnums.DraftLifecycleStatus;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;

public interface OrderDraftRepository extends JpaRepository<OrderDraft, UUID> {
    Page<OrderDraft> findByMerchantIdOrderByCreatedAtDesc(UUID merchantId, Pageable pageable);
    Page<OrderDraft> findByMerchantIdAndStatusOrderByCreatedAtDesc(
            UUID merchantId,
            DraftLifecycleStatus status,
            Pageable pageable);
    Optional<OrderDraft> findByIdAndMerchantId(UUID id, UUID merchantId);
    Optional<OrderDraft> findByConversationIdAndMerchantId(UUID conversationId, UUID merchantId);
    Optional<OrderDraft> findByApprovedOrderIdAndMerchantId(UUID approvedOrderId, UUID merchantId);
    List<OrderDraft> findTop10ByMerchantIdOrderByCreatedAtDesc(UUID merchantId);
    long countByMerchantIdAndStatus(UUID merchantId, DraftLifecycleStatus status);
}
