package com.ordexa.order.repository;

import com.ordexa.order.entity.OrderAddress;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface OrderAddressRepository extends JpaRepository<OrderAddress, UUID> {
    List<OrderAddress> findByOrder_IdAndMerchantId(UUID orderId, UUID merchantId);
}
