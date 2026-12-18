package com.ordexa.calling.repository;

import com.ordexa.calling.entity.CallingConfiguration;
import jakarta.persistence.LockModeType;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface CallingConfigurationRepository extends JpaRepository<CallingConfiguration, UUID> {
    @Lock(LockModeType.PESSIMISTIC_READ)
    @Query("select c from CallingConfiguration c where c.merchantId = :merchant")
    Optional<CallingConfiguration> lockForOutcome(@Param("merchant") UUID merchant);

    Optional<CallingConfiguration> findByMerchantId(UUID merchantId);
}
