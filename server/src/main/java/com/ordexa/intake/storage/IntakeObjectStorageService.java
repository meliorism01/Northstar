package com.ordexa.intake.storage;

import java.io.InputStream;
import java.util.UUID;

/**
 * Private merchant-scoped object storage abstraction for CSV imports, webhook raw payloads,
 * and WhatsApp chat screenshots.
 *
 * Binary image/file content is NEVER stored directly in PostgreSQL tables and NEVER
 * exposed via public bucket URLs.
 */
public interface IntakeObjectStorageService {

    record StoredObject(
            String bucket,
            String objectKey,
            long sizeBytes,
            String sha256Hex
    ) {
    }

    StoredObject putMerchantObject(
            UUID merchantId,
            String category,
            String relativeObjectName,
            String contentType,
            byte[] bytes);

    InputStream openMerchantObjectStream(UUID merchantId, String objectKey);

    byte[] readMerchantObjectBytes(UUID merchantId, String objectKey);

    String createExpiringSignedAccessToken(UUID merchantId, UUID resourceId);

    boolean verifySignedAccessToken(UUID merchantId, UUID resourceId, long expiresEpochSeconds, String token);
}
