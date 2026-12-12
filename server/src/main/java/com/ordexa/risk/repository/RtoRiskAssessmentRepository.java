package com.ordexa.risk.repository;

import com.ordexa.risk.entity.RtoRiskAssessmentRecord;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface RtoRiskAssessmentRepository extends JpaRepository<RtoRiskAssessmentRecord, UUID> {

    List<RtoRiskAssessmentRecord> findByMerchantIdAndOrderIdOrderByAssessedAtDesc(UUID merchantId, UUID orderId);

    Optional<RtoRiskAssessmentRecord> findTopByMerchantIdAndOrderIdOrderByAssessedAtDesc(UUID merchantId, UUID orderId);

    List<RtoRiskAssessmentRecord> findByMerchantIdOrderByAssessedAtDesc(UUID merchantId);
}
