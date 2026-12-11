package com.ordexa.integration.controller;

import com.ordexa.auth.entity.AuditLog;
import com.ordexa.auth.token.AuditLogRepository;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.common.response.ApiResponse;
import com.ordexa.intake.dto.IntakeDtos.ImportJobDto;
import com.ordexa.intake.repository.ImportJobRepository;
import com.ordexa.intake.repository.WebhookEventRecordRepository;
import com.ordexa.intake.service.CsvIntakeService;
import com.ordexa.integration.config.IntegrationProperties;
import com.ordexa.integration.dto.IntegrationDtos.IntegrationsOverviewDto;
import com.ordexa.integration.dto.IntegrationDtos.ShopifyConnectInitiateResponseDto;
import com.ordexa.integration.dto.IntegrationDtos.ShopifyCustomTokenConnectRequest;
import com.ordexa.integration.dto.IntegrationDtos.StoreConnectionDto;
import com.ordexa.integration.dto.IntegrationDtos.StoreSyncRequest;
import com.ordexa.integration.dto.IntegrationDtos.StoreSyncResponseDto;
import com.ordexa.integration.dto.IntegrationDtos.WebhookAckResponseDto;
import com.ordexa.integration.dto.IntegrationDtos.WebhookEventSummaryDto;
import com.ordexa.integration.dto.IntegrationDtos.WooCommerceConnectRequest;
import com.ordexa.integration.shopify.ShopifyIntegrationService;
import com.ordexa.integration.woocommerce.WooCommerceIntegrationService;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.store.entity.StoreConnection;
import com.ordexa.store.entity.StoreConnectionStatus;
import com.ordexa.store.repository.StoreConnectionRepository;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.time.Clock;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/integrations")
@Tag(name = "Storefront Integrations", description = "Shopify & WooCommerce store connections, OAuth, HMAC-verified webhooks, and order synchronization")
public class StoreIntegrationsController {

    private final ShopifyIntegrationService shopifyService;
    private final WooCommerceIntegrationService wooCommerceService;
    private final StoreConnectionRepository storeConnectionRepository;
    private final WebhookEventRecordRepository webhookEventRepository;
    private final ImportJobRepository importJobRepository;
    private final CsvIntakeService csvIntakeService;
    private final IntegrationProperties integrationProperties;
    private final AuditLogRepository auditLogRepository;
    private final Clock clock;

    public StoreIntegrationsController(
            ShopifyIntegrationService shopifyService,
            WooCommerceIntegrationService wooCommerceService,
            StoreConnectionRepository storeConnectionRepository,
            WebhookEventRecordRepository webhookEventRepository,
            ImportJobRepository importJobRepository,
            CsvIntakeService csvIntakeService,
            IntegrationProperties integrationProperties,
            AuditLogRepository auditLogRepository,
            Clock clock) {
        this.shopifyService = shopifyService;
        this.wooCommerceService = wooCommerceService;
        this.storeConnectionRepository = storeConnectionRepository;
        this.webhookEventRepository = webhookEventRepository;
        this.importJobRepository = importJobRepository;
        this.csvIntakeService = csvIntakeService;
        this.integrationProperties = integrationProperties;
        this.auditLogRepository = auditLogRepository;
        this.clock = clock;
    }

    @GetMapping("/stores")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Transactional(readOnly = true)
    @Operation(summary = "Get merchant storefront connections, webhook health history, and synchronization jobs")
    public ResponseEntity<ApiResponse<IntegrationsOverviewDto>> getIntegrationsOverview(HttpServletRequest req) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        List<StoreConnectionDto> stores = storeConnectionRepository
                .findByMerchantIdOrderByCreatedAtDesc(ctx.merchantId())
                .stream()
                .map(shopifyService::toStoreDto)
                .toList();

        List<WebhookEventSummaryDto> webhooks = webhookEventRepository
                .findTop15ByMerchantIdOrderByReceivedAtDesc(ctx.merchantId())
                .stream()
                .map(w -> new WebhookEventSummaryDto(
                        w.getId(),
                        w.getPlatform(),
                        w.getStoreConnectionId(),
                        w.getWebhookEventId(),
                        w.getTopic(),
                        w.getExternalResourceId(),
                        w.isSignatureVerified(),
                        w.getProcessingStatus(),
                        w.getErrorMessage(),
                        w.getReceivedAt(),
                        w.getProcessedAt()))
                .toList();

        List<ImportJobDto> syncJobs = importJobRepository.findTop10ByMerchantIdOrderByCreatedAtDesc(ctx.merchantId())
                .stream()
                .filter(j -> j.getSourceType() == OrderSource.SHOPIFY || j.getSourceType() == OrderSource.WOOCOMMERCE)
                .map(csvIntakeService::toJobDto)
                .toList();

        boolean oauthConfigured = integrationProperties.getShopify().getClientId() != null
                && !integrationProperties.getShopify().getClientId().isBlank();

        IntegrationsOverviewDto dto = new IntegrationsOverviewDto(
                stores,
                webhooks,
                syncJobs,
                oauthConfigured,
                integrationProperties.getShopify().getApiVersion(),
                integrationProperties.getWoocommerce().getApiVersion());

        return ResponseEntity.ok(ApiResponse.success(dto, clock));
    }

    @PostMapping("/stores/{storeId}/disconnect")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Transactional
    @Operation(summary = "Disconnect a connected Shopify or WooCommerce store and scrub stored tokens")
    public ResponseEntity<ApiResponse<StoreConnectionDto>> disconnectStore(
            @PathVariable UUID storeId,
            HttpServletRequest req) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        StoreConnection store = storeConnectionRepository.findByIdAndMerchantId(storeId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Store connection not found"));

        store.setConnectionStatus(StoreConnectionStatus.DISCONNECTED);
        store.setEncryptedAccessToken(null);
        store.setEncryptedApiKey(null);
        store.setEncryptedApiSecret(null);
        store.setOauthStateNonce(null);
        store.setOauthStateExpiresAt(null);
        StoreConnection saved = storeConnectionRepository.save(store);

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "STORE_DISCONNECTED",
                "STORE_CONNECTION",
                saved.getId().toString(),
                "Disconnected store " + saved.getStoreDomain(),
                req.getRemoteAddr()));

        return ResponseEntity.ok(ApiResponse.success(shopifyService.toStoreDto(saved), clock));
    }

    // ── Shopify Endpoints ────────────────────────────────────────────────────

    @GetMapping("/shopify/connect")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Initiate Shopify OAuth 2.0 installation flow with cryptographic state nonce")
    public ResponseEntity<ApiResponse<ShopifyConnectInitiateResponseDto>> initiateShopifyConnect(
            @RequestParam String shopDomain,
            @RequestParam(required = false) String storeName,
            HttpServletRequest req) {
        ShopifyConnectInitiateResponseDto res = shopifyService.initiateOAuth(shopDomain, storeName, req.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success(res, clock));
    }

    @PostMapping("/shopify/connect-custom")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Connect a Shopify Custom App store with encrypted Admin token and Webhook HMAC secret")
    public ResponseEntity<ApiResponse<StoreConnectionDto>> connectShopifyCustomApp(
            @Valid @RequestBody ShopifyCustomTokenConnectRequest request,
            HttpServletRequest req) {
        StoreConnectionDto dto = shopifyService.connectCustomApp(request, req.getRemoteAddr());
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success(dto, clock));
    }

    @GetMapping("/shopify/callback")
    @Operation(summary = "Handle Shopify OAuth callback, verify state nonce & HMAC, and store encrypted access token")
    public ResponseEntity<ApiResponse<StoreConnectionDto>> handleShopifyCallback(
            @RequestParam Map<String, String> queryParams,
            HttpServletRequest req) {
        StoreConnectionDto dto = shopifyService.handleOAuthCallback(queryParams);
        return ResponseEntity.ok(ApiResponse.success(dto, clock));
    }

    @PostMapping("/shopify/webhooks/orders")
    @Operation(summary = "Receive HMAC-verified Shopify order & fulfillment webhooks")
    public ResponseEntity<ApiResponse<WebhookAckResponseDto>> handleShopifyOrdersWebhook(
            @RequestBody byte[] rawBody,
            @RequestHeader(value = "X-Shopify-Hmac-Sha256", required = false) String hmacHeader,
            @RequestHeader(value = "X-Shopify-Shop-Domain", required = false) String shopDomainHeader,
            @RequestHeader(value = "X-Shopify-Topic", required = false) String topicHeader,
            @RequestHeader(value = "X-Shopify-Webhook-Id", required = false) String webhookIdHeader,
            HttpServletRequest req) {
        WebhookAckResponseDto ack = shopifyService.processOrderWebhook(
                rawBody, hmacHeader, shopDomainHeader, topicHeader, webhookIdHeader);
        return ResponseEntity.ok(ApiResponse.success(ack, clock));
    }

    @GetMapping("/shopify/stores")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List merchant-scoped Shopify store connections")
    public ResponseEntity<ApiResponse<List<StoreConnectionDto>>> listShopifyStores(HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(shopifyService.listMerchantShopifyStores(), clock));
    }

    @PostMapping("/shopify/sync")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Trigger paginated Shopify Admin GraphQL order synchronization")
    public ResponseEntity<ApiResponse<StoreSyncResponseDto>> syncShopifyStore(
            @RequestBody StoreSyncRequest request,
            HttpServletRequest req) {
        StoreSyncResponseDto res = shopifyService.synchronizeOrders(
                request.storeConnectionId(), request.maxOrders(), req.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success(res, clock));
    }

    // ── WooCommerce Endpoints ────────────────────────────────────────────────

    @PostMapping("/woocommerce/connect")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Connect a WooCommerce store with encrypted REST v3 consumer key, consumer secret, and webhook secret")
    public ResponseEntity<ApiResponse<StoreConnectionDto>> connectWooCommerce(
            @Valid @RequestBody WooCommerceConnectRequest request,
            HttpServletRequest req) {
        StoreConnectionDto dto = wooCommerceService.connectStore(request, req.getRemoteAddr());
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success(dto, clock));
    }

    @PostMapping("/woocommerce/webhooks/orders")
    @Operation(summary = "Receive X-WC-Webhook-Signature verified WooCommerce order webhooks")
    public ResponseEntity<ApiResponse<WebhookAckResponseDto>> handleWooCommerceOrdersWebhook(
            @RequestParam(required = false) UUID storeId,
            @RequestBody byte[] rawBody,
            @RequestHeader(value = "X-WC-Webhook-Signature", required = false) String signatureHeader,
            @RequestHeader(value = "X-WC-Webhook-Source", required = false) String sourceHeader,
            @RequestHeader(value = "X-WC-Webhook-Topic", required = false) String topicHeader,
            @RequestHeader(value = "X-WC-Webhook-Delivery-ID", required = false) String deliveryIdHeader,
            HttpServletRequest req) {
        WebhookAckResponseDto ack = wooCommerceService.processOrderWebhook(
                storeId, sourceHeader, rawBody, signatureHeader, topicHeader, deliveryIdHeader);
        return ResponseEntity.ok(ApiResponse.success(ack, clock));
    }

    @GetMapping("/woocommerce/stores")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List merchant-scoped WooCommerce store connections")
    public ResponseEntity<ApiResponse<List<StoreConnectionDto>>> listWooCommerceStores(HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(wooCommerceService.listMerchantWooStores(), clock));
    }

    @PostMapping("/woocommerce/sync")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Trigger paginated WooCommerce REST v3 order synchronization")
    public ResponseEntity<ApiResponse<StoreSyncResponseDto>> syncWooCommerceStore(
            @RequestBody StoreSyncRequest request,
            HttpServletRequest req) {
        StoreSyncResponseDto res = wooCommerceService.synchronizeOrders(
                request.storeConnectionId(), request.maxOrders(), req.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success(res, clock));
    }
}
