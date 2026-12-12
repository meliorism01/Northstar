package com.ordexa.intake.repository;

import com.ordexa.intake.entity.DraftFieldCorrectionHistory;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface DraftFieldCorrectionHistoryRepository extends JpaRepository<DraftFieldCorrectionHistory, UUID> {

    List<DraftFieldCorrectionHistory> findByMerchantIdAndDraftIdOrderByCreatedAtDesc(UUID merchantId, UUID draftId);
}
