package com.ordexa.risk.repository;

import com.ordexa.risk.entity.CourierEvent;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface CourierEventRepository extends JpaRepository<CourierEvent, UUID> {

    Optional<CourierEvent> findByMerchantIdAndCourierProviderAndExternalEventId(
            UUID merchantId, String courierProvider, String externalEventId);

    List<CourierEvent> findByMerchantIdAndOrderIdOrderByEventTimestampDesc(UUID merchantId, UUID orderId);

    List<CourierEvent> findByMerchantIdAndOrderIdIn(UUID merchantId, Collection<UUID> orderIds);

    List<CourierEvent> findByMerchantIdOrderByEventTimestampDesc(UUID merchantId);
}
