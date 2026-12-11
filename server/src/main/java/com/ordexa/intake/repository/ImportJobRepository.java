package com.ordexa.intake.repository;

import com.ordexa.intake.entity.ImportJob;
import com.ordexa.intake.model.IntakeEnums.ImportJobStatus;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ImportJobRepository extends JpaRepository<ImportJob, UUID> {
    Page<ImportJob> findByMerchantIdOrderByCreatedAtDesc(UUID merchantId, Pageable pageable);
    List<ImportJob> findTop10ByMerchantIdOrderByCreatedAtDesc(UUID merchantId);
    Optional<ImportJob> findByIdAndMerchantId(UUID id, UUID merchantId);
    Optional<ImportJob> findByIdempotencyKey(String idempotencyKey);
    long countByMerchantIdAndStatusIn(UUID merchantId, Collection<ImportJobStatus> statuses);
}
