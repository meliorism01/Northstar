package com.ordexa.integration.dto;

import com.ordexa.intake.dto.IntakeDtos.ImportJobDto;
import com.ordexa.intake.model.IntakeEnums.WebhookProcessingStatus;
import com.ordexa.store.entity.StoreConnectionStatus;
import com.ordexa.store.entity.StorePlatform;
import com.ordexa.store.entity.WebhookHealthStatus;
import jakarta.validation.constraints.NotBlank;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

public final class IntegrationDtos {

    private IntegrationDtos() {
    }

    /**
     * Sanitized StoreConnection DTO.
     * NEVER exposes encrypted or plaintext access tokens, consumer keys, or webhook secrets.
     */
    public record StoreConnectionDto(
            UUID id,
            StorePlatform platform,
            String storeName,
            String storeDomain,
            StoreConnectionStatus connectionStatus,
            WebhookHealthStatus webhookHealthStatus,
            String grantedScopes,
            String apiVersion,
            boolean hasAccessToken,
            boolean hasApiCredentials,
            boolean hasWebhookSecret,
            long ordersSyncedCount,
            OffsetDateTime lastSyncAt,
            OffsetDateTime lastWebhookAt,
            String lastErrorMessage,
            String webhookEndpointUrl,
            OffsetDateTime createdAt,
            OffsetDateTime updatedAt
    ) {
    }

    public record ShopifyConnectInitiateResponseDto(
            StoreConnectionDto store,
            boolean oauthClientConfigured,
            String authorizationUrl,
            String stateNonce,
            String setupInstructions
    ) {
    }

    public record ShopifyCustomTokenConnectRequest(
            @NotBlank String shopDomain,
            String storeName,
            String adminAccessToken,
            @NotBlank String webhookSecret
    ) {
    }

    public record WooCommerceConnectRequest(
            @NotBlank String storeName,
            @NotBlank String storeUrl,
            @NotBlank String consumerKey,
            @NotBlank String consumerSecret,
            String webhookSecret
    ) {
    }

    public record StoreSyncRequest(
            UUID storeConnectionId,
            Integer maxOrders
    ) {
    }

    public record StoreSyncResponseDto(
            StoreConnectionDto store,
            ImportJobDto syncJob,
            int fetchedCount,
            int ingestedCount,
            int duplicateCount,
            int failedCount,
            String message
    ) {
    }

    public record WebhookEventSummaryDto(
            UUID id,
            StorePlatform platform,
            UUID storeConnectionId,
            String webhookEventId,
            String topic,
            String externalResourceId,
            boolean signatureVerified,
            WebhookProcessingStatus processingStatus,
            String errorMessage,
            OffsetDateTime receivedAt,
            OffsetDateTime processedAt
    ) {
    }

    public record IntegrationsOverviewDto(
            List<StoreConnectionDto> stores,
            List<WebhookEventSummaryDto> recentWebhookEvents,
            List<ImportJobDto> recentSyncJobs,
            boolean shopifyOauthConfigured,
            String shopifyApiVersion,
            String wooCommerceApiVersion
    ) {
    }

    public record WebhookAckResponseDto(
            String webhookEventId,
            String topic,
            WebhookProcessingStatus processingStatus,
            UUID orderId,
            String message
    ) {
    }
}
