package com.ordexa.integration.shopify;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.auth.entity.AuditLog;
import com.ordexa.auth.token.AuditLogRepository;
import com.ordexa.calling.service.CallingEnrollmentService;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.intake.adapter.OrderSourceAdapter.AdapterContext;
import com.ordexa.intake.adapter.OrderSourceAdapter.AdapterParseResult;
import com.ordexa.intake.adapter.ShopifyOrderAdapter;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.entity.ImportJob;
import com.ordexa.intake.entity.WebhookEventRecord;
import com.ordexa.intake.job.IntakeBackgroundJobExecutor;
import com.ordexa.intake.model.IntakeEnums.ImportJobStatus;
import com.ordexa.intake.model.IntakeEnums.WebhookProcessingStatus;
import com.ordexa.intake.normalization.OrderNormalizationService;
import com.ordexa.intake.repository.ImportJobRepository;
import com.ordexa.intake.repository.WebhookEventRecordRepository;
import com.ordexa.intake.service.CanonicalOrderIngestionService;
import com.ordexa.intake.service.CanonicalOrderIngestionService.IngestionOutcome;
import com.ordexa.intake.service.CsvIntakeService;
import com.ordexa.intake.storage.IntakeObjectStorageService;
import com.ordexa.intake.storage.IntakeObjectStorageService.StoredObject;
import com.ordexa.integration.config.IntegrationProperties;
import com.ordexa.integration.dto.IntegrationDtos.ShopifyConnectInitiateResponseDto;
import com.ordexa.integration.dto.IntegrationDtos.ShopifyCustomTokenConnectRequest;
import com.ordexa.integration.dto.IntegrationDtos.StoreConnectionDto;
import com.ordexa.integration.dto.IntegrationDtos.StoreSyncResponseDto;
import com.ordexa.integration.dto.IntegrationDtos.WebhookAckResponseDto;
import com.ordexa.integration.shopify.ShopifyGraphQlClient.OAuthTokenExchangeResult;
import com.ordexa.order.entity.FulfillmentStatus;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.OrderStatusHistory;
import com.ordexa.order.repository.OrderRepository;
import com.ordexa.store.entity.StoreConnection;
import com.ordexa.store.entity.StoreConnectionStatus;
import com.ordexa.store.entity.StorePlatform;
import com.ordexa.store.entity.WebhookHealthStatus;
import com.ordexa.store.repository.StoreConnectionRepository;
import com.ordexa.store.security.CredentialEncryptionService;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.UUID;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class ShopifyIntegrationService {

    private static final Logger log = LoggerFactory.getLogger(ShopifyIntegrationService.class);
    private static final Pattern MYSHOPIFY_DOMAIN_PATTERN =
            Pattern.compile("^[a-zA-Z0-9][a-zA-Z0-9\\-]*\\.myshopify\\.com$");

    private final IntegrationProperties integrationProperties;
    private final StoreConnectionRepository storeConnectionRepository;
    private final CredentialEncryptionService encryptionService;
    private final WebhookEventRecordRepository webhookEventRepository;
    private final ImportJobRepository importJobRepository;
    private final IntakeObjectStorageService storageService;
    private final ShopifyGraphQlClient graphQlClient;
    private final ShopifyOrderAdapter shopifyOrderAdapter;
    private final OrderNormalizationService normalizationService;
    private final CanonicalOrderIngestionService canonicalIngestionService;
    private final OrderRepository orderRepository;
    private final IntakeBackgroundJobExecutor jobExecutor;
    private final CsvIntakeService csvIntakeService;
    private final CallingEnrollmentService callingEnrollmentService;
    private final AuditLogRepository auditLogRepository;
    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final SecureRandom secureRandom = new SecureRandom();

    public ShopifyIntegrationService(
            IntegrationProperties integrationProperties,
            StoreConnectionRepository storeConnectionRepository,
            CredentialEncryptionService encryptionService,
            WebhookEventRecordRepository webhookEventRepository,
            ImportJobRepository importJobRepository,
            IntakeObjectStorageService storageService,
            ShopifyGraphQlClient graphQlClient,
            ShopifyOrderAdapter shopifyOrderAdapter,
            OrderNormalizationService normalizationService,
            CanonicalOrderIngestionService canonicalIngestionService,
            OrderRepository orderRepository,
            IntakeBackgroundJobExecutor jobExecutor,
            CsvIntakeService csvIntakeService,
            CallingEnrollmentService callingEnrollmentService,
            AuditLogRepository auditLogRepository,
            ObjectMapper objectMapper,
            Clock clock) {
        this.integrationProperties = integrationProperties;
        this.storeConnectionRepository = storeConnectionRepository;
        this.encryptionService = encryptionService;
        this.webhookEventRepository = webhookEventRepository;
        this.importJobRepository = importJobRepository;
        this.storageService = storageService;
        this.graphQlClient = graphQlClient;
        this.shopifyOrderAdapter = shopifyOrderAdapter;
        this.normalizationService = normalizationService;
        this.canonicalIngestionService = canonicalIngestionService;
        this.orderRepository = orderRepository;
        this.jobExecutor = jobExecutor;
        this.csvIntakeService = csvIntakeService;
        this.callingEnrollmentService = callingEnrollmentService;
        this.auditLogRepository = auditLogRepository;
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    @Transactional
    public ShopifyConnectInitiateResponseDto initiateOAuth(String shopDomainRaw, String storeNameRaw, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        String shopDomain = normalizeShopDomain(shopDomainRaw);
        String storeName = (storeNameRaw != null && !storeNameRaw.isBlank())
                ? storeNameRaw.trim()
                : shopDomain.replace(".myshopify.com", "");

        byte[] nonceBytes = new byte[24];
        secureRandom.nextBytes(nonceBytes);
        String stateNonce = HexFormat.of().formatHex(nonceBytes);
        OffsetDateTime expiresAt = OffsetDateTime.now(clock).plusMinutes(15);

        StoreConnection conn = storeConnectionRepository
                .findByMerchantIdAndPlatformAndStoreDomainIgnoreCase(ctx.merchantId(), StorePlatform.SHOPIFY, shopDomain)
                .orElseGet(() -> new StoreConnection(
                        UUID.randomUUID(),
                        ctx.merchantId(),
                        StorePlatform.SHOPIFY,
                        storeName,
                        shopDomain,
                        StoreConnectionStatus.OAUTH_PENDING));

        conn.setStoreName(storeName);
        if (conn.getConnectionStatus() != StoreConnectionStatus.CONNECTED) {
            conn.setConnectionStatus(StoreConnectionStatus.OAUTH_PENDING);
        }
        conn.setApiVersion(integrationProperties.getShopify().getApiVersion());
        conn.setGrantedScopes(integrationProperties.getShopify().getScopes());
        conn.setOauthStateNonce(stateNonce);
        conn.setOauthStateExpiresAt(expiresAt);
        conn = storeConnectionRepository.save(conn);

        String clientId = integrationProperties.getShopify().getClientId();
        boolean oauthConfigured = clientId != null && !clientId.isBlank();
        String authUrl = null;
        String instructions;
        if (oauthConfigured) {
            authUrl = "https://" + shopDomain + "/admin/oauth/authorize"
                    + "?client_id=" + urlEncode(clientId)
                    + "&scope=" + urlEncode(integrationProperties.getShopify().getScopes())
                    + "&redirect_uri=" + urlEncode(integrationProperties.getShopify().getRedirectUri())
                    + "&state=" + urlEncode(stateNonce);
            instructions = "Redirect merchant administrator to authorizationUrl to complete Shopify OAuth installation.";
        } else {
            instructions = "SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET are not configured in runtime environment. "
                    + "Configure Partner App OAuth variables or connect via Shopify Custom App credentials (Admin API token + Webhook HMAC secret).";
        }

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "SHOPIFY_OAUTH_INITIATED",
                "STORE_CONNECTION",
                conn.getId().toString(),
                "Initiated Shopify store connection for " + shopDomain,
                clientIp));

        return new ShopifyConnectInitiateResponseDto(
                toStoreDto(conn),
                oauthConfigured,
                authUrl,
                stateNonce,
                instructions);
    }

    @Transactional
    public StoreConnectionDto connectCustomApp(ShopifyCustomTokenConnectRequest request, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        String shopDomain = normalizeShopDomain(request.shopDomain());
        String storeName = (request.storeName() != null && !request.storeName().isBlank())
                ? request.storeName().trim()
                : shopDomain.replace(".myshopify.com", "");

        StoreConnection conn = storeConnectionRepository
                .findByMerchantIdAndPlatformAndStoreDomainIgnoreCase(ctx.merchantId(), StorePlatform.SHOPIFY, shopDomain)
                .orElseGet(() -> new StoreConnection(
                        UUID.randomUUID(),
                        ctx.merchantId(),
                        StorePlatform.SHOPIFY,
                        storeName,
                        shopDomain,
                        StoreConnectionStatus.CONNECTED));

        conn.setStoreName(storeName);
        conn.setConnectionStatus(StoreConnectionStatus.CONNECTED);
        conn.setApiVersion(integrationProperties.getShopify().getApiVersion());
        conn.setGrantedScopes(integrationProperties.getShopify().getScopes());
        if (request.adminAccessToken() != null && !request.adminAccessToken().isBlank()) {
            conn.setEncryptedAccessToken(encryptionService.encrypt(request.adminAccessToken().trim()));
        }
        conn.setEncryptedWebhookSecret(encryptionService.encrypt(request.webhookSecret().trim()));
        conn.setLastErrorMessage(null);
        conn = storeConnectionRepository.save(conn);

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "SHOPIFY_CUSTOM_APP_CONNECTED",
                "STORE_CONNECTION",
                conn.getId().toString(),
                "Connected Shopify store " + shopDomain + " with AES-256-GCM encrypted credentials",
                clientIp));

        return toStoreDto(conn);
    }

    @Transactional
    public StoreConnectionDto handleOAuthCallback(Map<String, String> queryParams) {
        String state = queryParams.get("state");
        String shop = queryParams.get("shop");
        String code = queryParams.get("code");
        String hmac = queryParams.get("hmac");

        if (state == null || state.isBlank() || shop == null || code == null || hmac == null) {
            throw new OrdexaException(
                    "Missing required Shopify OAuth callback parameters (shop, code, state, hmac)",
                    ErrorCode.OAUTH_STATE_INVALID,
                    HttpStatus.BAD_REQUEST);
        }

        StoreConnection conn = storeConnectionRepository
                .findByPlatformAndOauthStateNonce(StorePlatform.SHOPIFY, state)
                .orElseThrow(() -> new OrdexaException(
                        "Invalid or unrecognized Shopify OAuth state nonce",
                        ErrorCode.OAUTH_STATE_INVALID,
                        HttpStatus.FORBIDDEN));

        OffsetDateTime now = OffsetDateTime.now(clock);
        if (conn.getOauthStateExpiresAt() == null || now.isAfter(conn.getOauthStateExpiresAt())) {
            throw new OrdexaException(
                    "Shopify OAuth state nonce has expired; please re-initiate connection",
                    ErrorCode.OAUTH_STATE_INVALID,
                    HttpStatus.FORBIDDEN);
        }

        String normalizedShop = normalizeShopDomain(shop);
        if (!conn.getStoreDomain().equalsIgnoreCase(normalizedShop)) {
            throw new OrdexaException(
                    "Shopify OAuth callback shop domain mismatch",
                    ErrorCode.OAUTH_STATE_INVALID,
                    HttpStatus.FORBIDDEN);
        }

        String clientSecret = integrationProperties.getShopify().getClientSecret();
        String clientId = integrationProperties.getShopify().getClientId();
        if (clientSecret == null || clientSecret.isBlank() || clientId == null || clientId.isBlank()) {
            throw new OrdexaException(
                    "Shopify OAuth client credentials are not configured on the server",
                    ErrorCode.STORE_CONNECTION_ERROR,
                    HttpStatus.PRECONDITION_REQUIRED);
        }

        if (!verifyOAuthQueryHmac(queryParams, hmac, clientSecret)) {
            throw new OrdexaException(
                    "Shopify OAuth callback HMAC signature verification failed",
                    ErrorCode.WEBHOOK_SIGNATURE_INVALID,
                    HttpStatus.UNAUTHORIZED);
        }

        OAuthTokenExchangeResult tokenResult = graphQlClient.exchangeAuthorizationCode(
                normalizedShop, clientId, clientSecret, code);

        conn.setEncryptedAccessToken(encryptionService.encrypt(tokenResult.accessToken()));
        conn.setEncryptedWebhookSecret(encryptionService.encrypt(clientSecret));
        conn.setGrantedScopes(tokenResult.grantedScopes());
        conn.setConnectionStatus(StoreConnectionStatus.CONNECTED);
        conn.setOauthStateNonce(null);
        conn.setOauthStateExpiresAt(null);
        conn.setLastErrorMessage(null);
        StoreConnection saved = storeConnectionRepository.save(conn);

        return toStoreDto(saved);
    }

    @Transactional
    public WebhookAckResponseDto processOrderWebhook(
            byte[] rawPayloadBytes,
            String hmacHeader,
            String shopDomainHeader,
            String topicHeader,
            String webhookIdHeader) {

        if (shopDomainHeader == null || shopDomainHeader.isBlank()) {
            throw new OrdexaException(
                    "Missing X-Shopify-Shop-Domain header",
                    ErrorCode.WEBHOOK_SIGNATURE_INVALID,
                    HttpStatus.UNAUTHORIZED);
        }
        String shopDomain = shopDomainHeader.trim().toLowerCase(Locale.ROOT);
        List<StoreConnection> activeConns = storeConnectionRepository
                .findByPlatformAndStoreDomainIgnoreCaseAndConnectionStatus(
                        StorePlatform.SHOPIFY, shopDomain, StoreConnectionStatus.CONNECTED);
        if (activeConns.isEmpty()) {
            throw new OrdexaException(
                    "No connected Shopify store registered for domain " + shopDomain,
                    ErrorCode.WEBHOOK_SIGNATURE_INVALID,
                    HttpStatus.UNAUTHORIZED);
        }
        StoreConnection store = activeConns.get(0);

        String secret = encryptionService.decrypt(store.getEncryptedWebhookSecret());
        if ((secret == null || secret.isBlank())
                && integrationProperties.getShopify().getClientSecret() != null
                && !integrationProperties.getShopify().getClientSecret().isBlank()) {
            secret = integrationProperties.getShopify().getClientSecret();
        }
        if (!verifyShopifyWebhookHmac(rawPayloadBytes, hmacHeader, secret)) {
            store.setWebhookHealthStatus(WebhookHealthStatus.DEGRADED);
            store.setLastErrorMessage("Rejected webhook with invalid X-Shopify-Hmac-Sha256 signature");
            storeConnectionRepository.save(store);
            log.warn("[shopify-webhook] Rejected invalid HMAC signature for shop {}", shopDomain);
            throw new OrdexaException(
                    "Invalid Shopify webhook HMAC signature",
                    ErrorCode.WEBHOOK_SIGNATURE_INVALID,
                    HttpStatus.UNAUTHORIZED);
        }

        String topic = topicHeader != null && !topicHeader.isBlank() ? topicHeader.trim().toLowerCase(Locale.ROOT) : "orders/create";
        String payloadSha = sha256Hex(rawPayloadBytes);
        String eventId = (webhookIdHeader != null && !webhookIdHeader.isBlank())
                ? webhookIdHeader.trim()
                : ("SHA256:" + payloadSha);

        // Idempotent duplicate webhook detection
        Optional<WebhookEventRecord> existingEvent = webhookEventRepository
                .findByPlatformAndStoreConnectionIdAndWebhookEventId(StorePlatform.SHOPIFY, store.getId(), eventId);
        if (existingEvent.isPresent()) {
            log.info("[shopify-webhook] Duplicate webhook {} ignored idempotently for shop {}", eventId, shopDomain);
            return new WebhookAckResponseDto(
                    eventId,
                    topic,
                    WebhookProcessingStatus.DUPLICATE_IGNORED,
                    null,
                    "Duplicate Shopify webhook event already processed; ignored safely");
        }

        JsonNode root;
        try {
            root = objectMapper.readTree(rawPayloadBytes);
        } catch (Exception ex) {
            throw new OrdexaException("Malformed Shopify webhook JSON body", ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }

        String externalResourceId = topic.startsWith("fulfillments/")
                ? firstNonBlank(text(root, "order_id"), text(root, "id"))
                : text(root, "id");
        OffsetDateTime externalUpdatedAt = parseOffsetTimestampOrNull(
                firstNonBlank(text(root, "updated_at"), text(root, "created_at")));

        StoredObject storedPayload = storageService.putMerchantObject(
                store.getMerchantId(),
                "webhooks/shopify",
                store.getId() + "/" + eventId.replaceAll("[^a-zA-Z0-9._-]", "_") + ".json",
                "application/json",
                rawPayloadBytes);

        WebhookEventRecord eventRecord = new WebhookEventRecord(
                store.getMerchantId(),
                store.getId(),
                StorePlatform.SHOPIFY,
                eventId,
                topic,
                externalResourceId,
                externalUpdatedAt,
                true,
                payloadSha,
                storedPayload.objectKey(),
                WebhookProcessingStatus.RECEIVED,
                OffsetDateTime.now(clock));

        // Out-of-order guard for order state mutations
        if (externalResourceId != null && externalUpdatedAt != null) {
            Optional<WebhookEventRecord> latestPrior = webhookEventRepository
                    .findFirstByStoreConnectionIdAndExternalResourceIdAndExternalUpdatedAtIsNotNullOrderByExternalUpdatedAtDesc(
                            store.getId(), externalResourceId);
            if (latestPrior.isPresent() && latestPrior.get().getExternalUpdatedAt().isAfter(externalUpdatedAt)) {
                eventRecord.setProcessingStatus(WebhookProcessingStatus.OUT_OF_ORDER_IGNORED);
                eventRecord.setProcessedAt(OffsetDateTime.now(clock));
                webhookEventRepository.save(eventRecord);
                return new WebhookAckResponseDto(
                        eventId,
                        topic,
                        WebhookProcessingStatus.OUT_OF_ORDER_IGNORED,
                        null,
                        "Out-of-order older Shopify webhook ignored safely");
            }
        }

        OffsetDateTime now = OffsetDateTime.now(clock);
        UUID affectedOrderId = null;

        try {
            if (topic.startsWith("fulfillments/")) {
                affectedOrderId = applyFulfillmentWebhook(store, root, topic);
            } else {
                affectedOrderId = applyOrderWebhook(store, root, topic, eventId, storedPayload.objectKey());
            }

            eventRecord.setProcessingStatus(WebhookProcessingStatus.PROCESSED);
            eventRecord.setProcessedAt(now);
            webhookEventRepository.save(eventRecord);

            store.setLastWebhookAt(now);
            store.setWebhookHealthStatus(WebhookHealthStatus.HEALTHY);
            store.setLastErrorMessage(null);
            if ("orders/create".equals(topic) && affectedOrderId != null) {
                store.incrementSyncedOrders(1L, now);
            }
            storeConnectionRepository.save(store);

            return new WebhookAckResponseDto(
                    eventId,
                    topic,
                    WebhookProcessingStatus.PROCESSED,
                    affectedOrderId,
                    "Shopify webhook processed into canonical order store");
        } catch (Exception ex) {
            eventRecord.setProcessingStatus(WebhookProcessingStatus.RETRY_PENDING);
            eventRecord.setAttemptCount(eventRecord.getAttemptCount() + 1);
            eventRecord.setErrorMessage(ex.getMessage());
            webhookEventRepository.save(eventRecord);
            throw ex;
        }
    }

    public StoreSyncResponseDto synchronizeOrders(UUID storeConnectionId, Integer maxOrders, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        StoreConnection store = storeConnectionRepository.findByIdAndMerchantId(storeConnectionId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Shopify store connection not found"));

        if (store.getPlatform() != StorePlatform.SHOPIFY) {
            throw new OrdexaException("Store connection is not a Shopify store", ErrorCode.STORE_CONNECTION_ERROR, HttpStatus.BAD_REQUEST);
        }
        String accessToken = encryptionService.decrypt(store.getEncryptedAccessToken());
        if (accessToken == null || accessToken.isBlank()) {
            throw new OrdexaException(
                    "Shopify store has no encrypted Admin API access token configured. Complete OAuth or connect Custom App token first.",
                    ErrorCode.STORE_CONNECTION_ERROR,
                    HttpStatus.PRECONDITION_REQUIRED);
        }

        int limit = maxOrders != null ? Math.max(1, Math.min(maxOrders, 250)) : 50;
        ImportJob syncJob = new ImportJob(
                UUID.randomUUID(),
                ctx.merchantId(),
                OrderSource.SHOPIFY,
                store.getId(),
                "SHOPIFY_SYNC:" + store.getId() + ":" + UUID.randomUUID(),
                "Shopify GraphQL Sync (" + store.getStoreDomain() + ")",
                null,
                null,
                ImportJobStatus.QUEUED,
                ctx.userId());
        syncJob = importJobRepository.save(syncJob);

        final int[] counters = new int[4]; // fetched, ingested, duplicate, failed
        ImportJob finishedJob = jobExecutor.executeTrackedJob(ctx.merchantId(), syncJob.getId(), job -> {
            List<JsonNode> orderNodes = graphQlClient.fetchPaginatedOrders(
                    store.getStoreDomain(),
                    store.getApiVersion() != null ? store.getApiVersion() : integrationProperties.getShopify().getApiVersion(),
                    accessToken,
                    limit);
            counters[0] = orderNodes.size();
            job.setTotalRecords(orderNodes.size());

            for (JsonNode node : orderNodes) {
                try {
                    AdapterParseResult parsed = shopifyOrderAdapter.parse(
                            new AdapterContext(ctx.merchantId(), store.getId(), job.getId(), "GQL_SYNC", "shopify-graphql"),
                            node);
                    if (!parsed.parsed()) {
                        counters[3]++;
                        continue;
                    }
                    CanonicalOrderCandidate candidate = normalizationService.normalize(parsed.rawOrder());
                    IngestionOutcome outcome = canonicalIngestionService.ingestValidatedOrder(
                            candidate,
                            ctx.merchantId(),
                            ctx.userId(),
                            ctx.fullName(),
                            null,
                            true,
                            clientIp);
                    if (outcome.createdNew()) {
                        counters[1]++;
                    } else {
                        counters[2]++;
                    }
                } catch (Exception ex) {
                    counters[3]++;
                }
            }
            job.setSuccessfulRecords(counters[1]);
            job.setDuplicateRecords(counters[2]);
            job.setFailedRecords(counters[3]);
        });

        OffsetDateTime now = OffsetDateTime.now(clock);
        if (finishedJob.getStatus() == ImportJobStatus.FAILED) {
            store.setLastErrorMessage("Last GraphQL sync failed — verify Shopify Admin API token & network reachability");
            storeConnectionRepository.save(store);
            throw new OrdexaException(
                    finishedJob.getErrorReport().isEmpty()
                            ? "Shopify GraphQL synchronization failed"
                            : String.valueOf(finishedJob.getErrorReport().get(0).get("message")),
                    ErrorCode.STORE_CONNECTION_ERROR,
                    HttpStatus.BAD_GATEWAY);
        }

        store.incrementSyncedOrders(counters[1], now);
        store.setLastErrorMessage(null);
        StoreConnection updatedStore = storeConnectionRepository.save(store);

        return new StoreSyncResponseDto(
                toStoreDto(updatedStore),
                csvIntakeService.toJobDto(finishedJob),
                counters[0],
                counters[1],
                counters[2],
                counters[3],
                "Synchronized " + counters[1] + " new order(s) via Shopify GraphQL " + updatedStore.getApiVersion());
    }

    @Transactional(readOnly = true)
    public List<StoreConnectionDto> listMerchantShopifyStores() {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return storeConnectionRepository
                .findByMerchantIdAndPlatformOrderByCreatedAtDesc(ctx.merchantId(), StorePlatform.SHOPIFY)
                .stream()
                .map(this::toStoreDto)
                .toList();
    }

    public StoreConnectionDto toStoreDto(StoreConnection c) {
        String webhookPath = c.getPlatform() == StorePlatform.SHOPIFY
                ? "/api/v1/integrations/shopify/webhooks/orders"
                : "/api/v1/integrations/woocommerce/webhooks/orders?storeId=" + c.getId();
        return new StoreConnectionDto(
                c.getId(),
                c.getPlatform(),
                c.getStoreName(),
                c.getStoreDomain(),
                c.getConnectionStatus(),
                c.getWebhookHealthStatus(),
                c.getGrantedScopes(),
                c.getApiVersion(),
                c.getEncryptedAccessToken() != null && !c.getEncryptedAccessToken().isBlank(),
                c.getEncryptedApiKey() != null && !c.getEncryptedApiKey().isBlank(),
                c.getEncryptedWebhookSecret() != null && !c.getEncryptedWebhookSecret().isBlank(),
                c.getOrdersSyncedCount(),
                c.getLastSyncAt(),
                c.getLastWebhookAt(),
                c.getLastErrorMessage(),
                webhookPath,
                c.getCreatedAt(),
                c.getUpdatedAt());
    }

    private UUID applyOrderWebhook(
            StoreConnection store,
            JsonNode root,
            String topic,
            String eventId,
            String payloadRef) {

        String externalId = text(root, "id");
        Optional<Order> existingOpt = externalId != null
                ? orderRepository.findByMerchantAndStoreExternalOrderId(
                        store.getMerchantId(), OrderSource.SHOPIFY, store.getId(), externalId)
                : Optional.empty();

        if (existingOpt.isPresent() && ("orders/updated".equals(topic) || "orders/cancelled".equals(topic))) {
            Order existing = existingOpt.get();
            boolean cancelled = "orders/cancelled".equals(topic) || text(root, "cancelled_at") != null;
            if (cancelled && existing.getOrderStatus().canTransitionTo(OrderStatus.CANCELLED)) {
                OrderStatus prev = existing.getOrderStatus();
                existing.setOrderStatus(OrderStatus.CANCELLED);
                existing.addStatusHistory(new OrderStatusHistory(
                        UUID.randomUUID(),
                        store.getMerchantId(),
                        existing,
                        prev,
                        OrderStatus.CANCELLED,
                        "SHOPIFY_WEBHOOK",
                        "Order cancelled via Shopify webhook (" + eventId + ")"));
            }
            String ff = text(root, "fulfillment_status");
            if ("fulfilled".equalsIgnoreCase(ff)) {
                existing.setFulfillmentStatus(FulfillmentStatus.FULFILLED);
            } else if ("partial".equalsIgnoreCase(ff)) {
                existing.setFulfillmentStatus(FulfillmentStatus.PARTIALLY_FULFILLED);
            }
            Order savedExisting = orderRepository.save(existing);
            callingEnrollmentService.reconcileOrderLifecycle(
                    savedExisting, "SHOPIFY_WEBHOOK", "Shopify webhook " + topic + " (" + eventId + ")");
            return savedExisting.getId();
        }

        AdapterParseResult parsed = shopifyOrderAdapter.parse(
                new AdapterContext(store.getMerchantId(), store.getId(), null, eventId, payloadRef),
                root);
        if (!parsed.parsed()) {
            throw new OrdexaException("Failed to parse Shopify order payload", ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }
        CanonicalOrderCandidate candidate = normalizationService.normalize(parsed.rawOrder());
        IngestionOutcome outcome = canonicalIngestionService.ingestValidatedOrder(
                candidate,
                store.getMerchantId(),
                null,
                "SHOPIFY_WEBHOOK",
                null,
                true,
                "shopify-webhook");
        return outcome.orderDetail().order().id();
    }

    private UUID applyFulfillmentWebhook(StoreConnection store, JsonNode root, String topic) {
        String externalOrderId = text(root, "order_id");
        if (externalOrderId == null) {
            return null;
        }
        Optional<Order> existingOpt = orderRepository.findByMerchantAndStoreExternalOrderId(
                store.getMerchantId(), OrderSource.SHOPIFY, store.getId(), externalOrderId);
        if (existingOpt.isEmpty()) {
            return null;
        }
        Order order = existingOpt.get();
        String status = text(root, "status");
        if ("cancelled".equalsIgnoreCase(status)) {
            order.setFulfillmentStatus(FulfillmentStatus.RESTOCKED);
        } else {
            order.setFulfillmentStatus(FulfillmentStatus.FULFILLED);
        }
        Order savedOrder = orderRepository.save(order);
        callingEnrollmentService.reconcileOrderLifecycle(
                savedOrder, "SHOPIFY_WEBHOOK", "Shopify fulfillment webhook " + topic);
        return savedOrder.getId();
    }

    public static boolean verifyShopifyWebhookHmac(byte[] rawBody, String hmacBase64Header, String secret) {
        if (rawBody == null || hmacBase64Header == null || hmacBase64Header.isBlank()
                || secret == null || secret.isBlank()) {
            return false;
        }
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            String expectedBase64 = Base64.getEncoder().encodeToString(mac.doFinal(rawBody));
            return MessageDigest.isEqual(
                    expectedBase64.getBytes(StandardCharsets.UTF_8),
                    hmacBase64Header.trim().getBytes(StandardCharsets.UTF_8));
        } catch (Exception ex) {
            return false;
        }
    }

    private boolean verifyOAuthQueryHmac(Map<String, String> params, String providedHmacHex, String secret) {
        try {
            Map<String, String> sorted = new TreeMap<>();
            params.forEach((k, v) -> {
                if (!"hmac".equals(k) && !"signature".equals(k)) {
                    sorted.put(k, v);
                }
            });
            StringBuilder msg = new StringBuilder();
            sorted.forEach((k, v) -> {
                if (msg.length() > 0) msg.append('&');
                msg.append(k).append('=').append(v);
            });
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            String expectedHex = HexFormat.of().formatHex(mac.doFinal(msg.toString().getBytes(StandardCharsets.UTF_8)));
            return MessageDigest.isEqual(
                    expectedHex.toLowerCase(Locale.ROOT).getBytes(StandardCharsets.UTF_8),
                    providedHmacHex.trim().toLowerCase(Locale.ROOT).getBytes(StandardCharsets.UTF_8));
        } catch (Exception ex) {
            return false;
        }
    }

    private String normalizeShopDomain(String raw) {
        if (raw == null || raw.isBlank()) {
            throw new OrdexaException("Shopify shop domain is required", ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }
        String d = raw.trim().toLowerCase(Locale.ROOT)
                .replace("https://", "")
                .replace("http://", "");
        int slash = d.indexOf('/');
        if (slash > 0) {
            d = d.substring(0, slash);
        }
        if (!d.endsWith(".myshopify.com") && !d.contains(".")) {
            d = d + ".myshopify.com";
        }
        if (!MYSHOPIFY_DOMAIN_PATTERN.matcher(d).matches()) {
            throw new OrdexaException(
                    "Invalid Shopify domain '" + raw + "'. Expected format: your-store.myshopify.com",
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.BAD_REQUEST);
        }
        return d;
    }

    private String sha256Hex(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (Exception ex) {
            throw new IllegalStateException(ex);
        }
    }

    private OffsetDateTime parseOffsetTimestampOrNull(String val) {
        if (val == null || val.isBlank()) return null;
        try {
            return OffsetDateTime.parse(val.trim());
        } catch (Exception ex) {
            return null;
        }
    }

    private String text(JsonNode node, String field) {
        if (node == null || node.isMissingNode() || node.isNull()) return null;
        JsonNode c = node.get(field);
        if (c == null || c.isNull()) return null;
        String s = c.asText();
        return s != null && !s.isBlank() ? s.trim() : null;
    }

    private String firstNonBlank(String a, String b) {
        if (a != null && !a.isBlank()) return a;
        if (b != null && !b.isBlank()) return b;
        return null;
    }

    private String urlEncode(String s) {
        return URLEncoder.encode(s, StandardCharsets.UTF_8);
    }
}
