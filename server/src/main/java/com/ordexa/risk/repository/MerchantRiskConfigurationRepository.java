package com.ordexa.risk.repository;

import com.ordexa.risk.entity.MerchantRiskConfiguration;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface MerchantRiskConfigurationRepository extends JpaRepository<MerchantRiskConfiguration, UUID> {

    Optional<MerchantRiskConfiguration> findByMerchantId(UUID merchantId);
}
