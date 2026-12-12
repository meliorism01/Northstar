package com.ordexa.intake.repository;

import com.ordexa.intake.entity.CanonicalValidationRecord;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface CanonicalValidationRecordRepository extends JpaRepository<CanonicalValidationRecord, UUID> {

    Optional<CanonicalValidationRecord> findTopByMerchantIdAndEntityTypeAndEntityIdOrderByValidatedAtDesc(
            UUID merchantId, String entityType, UUID entityId);
}
