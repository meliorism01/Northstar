package com.ordexa.store.repository;

import com.ordexa.store.entity.StoreConnection;
import com.ordexa.store.entity.StoreConnectionStatus;
import com.ordexa.store.entity.StorePlatform;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface StoreConnectionRepository extends JpaRepository<StoreConnection, UUID> {

    List<StoreConnection> findByMerchantIdOrderByCreatedAtDesc(UUID merchantId);

    List<StoreConnection> findByMerchantIdAndPlatformOrderByCreatedAtDesc(UUID merchantId, StorePlatform platform);

    Optional<StoreConnection> findByIdAndMerchantId(UUID id, UUID merchantId);

    Optional<StoreConnection> findByMerchantIdAndPlatformAndStoreDomainIgnoreCase(
            UUID merchantId,
            StorePlatform platform,
            String storeDomain);

    Optional<StoreConnection> findByPlatformAndOauthStateNonce(StorePlatform platform, String oauthStateNonce);

    List<StoreConnection> findByPlatformAndStoreDomainIgnoreCaseAndConnectionStatus(
            StorePlatform platform,
            String storeDomain,
            StoreConnectionStatus connectionStatus);

    long countByMerchantIdAndConnectionStatus(UUID merchantId, StoreConnectionStatus status);
}
