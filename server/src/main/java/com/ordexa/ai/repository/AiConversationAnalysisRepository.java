package com.ordexa.ai.repository;

import com.ordexa.ai.entity.AiConversationAnalysis;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface AiConversationAnalysisRepository extends JpaRepository<AiConversationAnalysis, UUID> {
    Optional<AiConversationAnalysis> findByIdAndMerchantId(UUID id, UUID merchantId);
    Optional<AiConversationAnalysis> findByIdempotencyKey(String idempotencyKey);
    Optional<AiConversationAnalysis> findFirstByMerchantIdAndConversationIdOrderByCreatedAtDesc(UUID merchantId, UUID conversationId);
    List<AiConversationAnalysis> findByMerchantIdAndConversationIdOrderByCreatedAtDesc(UUID merchantId, UUID conversationId);
}
