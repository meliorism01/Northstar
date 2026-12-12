package com.ordexa.intervention.repository;

import com.ordexa.intervention.entity.RescueEffectivenessRecord;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface RescueEffectivenessRecordRepository extends JpaRepository<RescueEffectivenessRecord, UUID> {

    List<RescueEffectivenessRecord> findByMerchantIdOrderByCreatedAtDesc(UUID merchantId);

    Optional<RescueEffectivenessRecord> findTopByMerchantIdAndOrderIdOrderByCreatedAtDesc(UUID merchantId, UUID orderId);
}
