package com.ordexa.intake.repository;

import com.ordexa.intake.entity.WebhookEventRecord;
import com.ordexa.store.entity.StorePlatform;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface WebhookEventRecordRepository extends JpaRepository<WebhookEventRecord, UUID> {
    Optional<WebhookEventRecord> findByPlatformAndStoreConnectionIdAndWebhookEventId(
            StorePlatform platform,
            UUID storeConnectionId,
            String webhookEventId);

    List<WebhookEventRecord> findTop15ByMerchantIdOrderByReceivedAtDesc(UUID merchantId);

    Optional<WebhookEventRecord> findFirstByStoreConnectionIdAndExternalResourceIdAndExternalUpdatedAtIsNotNullOrderByExternalUpdatedAtDesc(
            UUID storeConnectionId,
            String externalResourceId);
}
