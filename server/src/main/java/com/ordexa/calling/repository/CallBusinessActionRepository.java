package com.ordexa.calling.repository;

import com.ordexa.calling.entity.CallBusinessAction;
import com.ordexa.calling.entity.CallBusinessActionStatus;
import jakarta.persistence.LockModeType;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface CallBusinessActionRepository
        extends JpaRepository<CallBusinessAction, UUID>, JpaSpecificationExecutor<CallBusinessAction> {

    Optional<CallBusinessAction> findByIdempotencyKey(String idempotencyKey);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT a FROM CallBusinessAction a WHERE a.id = :id AND a.merchantId = :merchantId")
    Optional<CallBusinessAction> lockByIdAndMerchantId(
            @Param("id") UUID id,
            @Param("merchantId") UUID merchantId);

    List<CallBusinessAction> findByCallSessionIdAndMerchantIdOrderByCreatedAtDesc(
            UUID callSessionId,
            UUID merchantId);

    List<CallBusinessAction> findByMerchantIdAndOrderIdOrderByCreatedAtDesc(
            UUID merchantId,
            UUID orderId);

    List<CallBusinessAction> findByMerchantIdOrderByCreatedAtDesc(UUID merchantId);

    List<CallBusinessAction> findByMerchantIdAndOrderIdAndStatusIn(
            UUID merchantId,
            UUID orderId,
            Collection<CallBusinessActionStatus> statuses);

    List<CallBusinessAction> findByMerchantIdAndCustomerIdAndStatusIn(
            UUID merchantId,
            UUID customerId,
            Collection<CallBusinessActionStatus> statuses);

    boolean existsByMerchantIdAndOrderIdAndStatus(
            UUID merchantId,
            UUID orderId,
            CallBusinessActionStatus status);

    boolean existsByMerchantIdAndCustomerIdAndProvisionalOptOutActiveTrue(
            UUID merchantId,
            UUID customerId);

    List<CallBusinessAction> findByMerchantIdAndCustomerIdAndProvisionalOptOutActiveTrue(
            UUID merchantId,
            UUID customerId);

    Optional<CallBusinessAction> findFirstByMerchantIdAndOrderIdAndStatusInOrderByCreatedAtDesc(
            UUID merchantId,
            UUID orderId,
            Collection<CallBusinessActionStatus> statuses);
}
