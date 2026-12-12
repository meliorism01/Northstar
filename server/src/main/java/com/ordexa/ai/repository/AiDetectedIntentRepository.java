package com.ordexa.ai.repository;

import com.ordexa.ai.entity.AiDetectedIntent;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface AiDetectedIntentRepository extends JpaRepository<AiDetectedIntent, UUID> {
    Optional<AiDetectedIntent> findByIdAndMerchantId(UUID id, UUID merchantId);
    List<AiDetectedIntent> findByAnalysisIdAndMerchantIdOrderByCreatedAtAsc(UUID analysisId, UUID merchantId);
    List<AiDetectedIntent> findByMerchantIdAndConversationIdOrderByCreatedAtDesc(UUID merchantId, UUID conversationId);
}
