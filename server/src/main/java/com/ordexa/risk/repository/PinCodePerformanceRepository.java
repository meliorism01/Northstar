package com.ordexa.risk.repository;

import com.ordexa.risk.entity.PinCodePerformance;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface PinCodePerformanceRepository extends JpaRepository<PinCodePerformance, UUID> {

    Optional<PinCodePerformance> findByMerchantIdAndPinCode(UUID merchantId, String pinCode);

    List<PinCodePerformance> findByMerchantIdOrderByTotalOrdersDesc(UUID merchantId);
}
