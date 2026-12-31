package com.ordexa.integration.woocommerce;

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
import com.ordexa.intake.adapter.WooCommerceOrderAdapter;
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
import com.ordexa.integration.dto.IntegrationDtos.StoreConnectionDto;
import com.ordexa.integration.dto.IntegrationDtos.StoreSyncResponseDto;
import com.ordexa.integration.dto.IntegrationDtos.WebhookAckResponseDto;
import com.ordexa.integration.dto.IntegrationDtos.WooCommerceConnectRequest;
import com.ordexa.integration.shopify.ShopifyIntegrationService;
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
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class WooCommerceIntegrationService {

    private static final Logger log = LoggerFactory.getLogger(WooCommerceIntegrationService.class);

    private final IntegrationProperties integrationProperties;
    private final StoreConnectionRepository storeConnectionRepository;
    private final CredentialEncryptionService encryptionService;
    private final WebhookEventRecordRepository webhookEventRepository;
    private final ImportJobRepository importJobRepository;
    private final IntakeObjectStorageService storageService;
    private final WooCommerceRestClient wooRestClient;
    private final WooCommerceOrderAdapter wooOrderAdapter;
    private final OrderNormalizationService normalizationService;
    private final CanonicalOrderIngestionService canonicalIngestionService;
    private final OrderRepository orderRepository;
    private final IntakeBackgroundJobExecutor jobExecutor;
    private final CsvIntakeService csvIntakeService;
    private final ShopifyIntegrationService shopifyIntegrationService;
    private final CallingEnrollmentService callingEnrollmentService;
    private final AuditLogRepository auditLogRepository;
    private final ObjectMapper objectMapper;
    private final Clock clock;

    public WooCommerceIntegrationService(
            IntegrationProperties integrationProperties,
            StoreConnectionRepository storeConnectionRepository,
            CredentialEncryptionService encryptionService,
            WebhookEventRecordRepository webhookEventRepository,
            ImportJobRepository importJobRepository,
            IntakeObjectStorageService storageService,
            WooCommerceRestClient wooRestClient,
            WooCommerceOrderAdapter wooOrderAdapter,
            OrderNormalizationService normalizationService,
            CanonicalOrderIngestionService canonicalIngestionService,
            OrderRepository orderRepository,
            IntakeBackgroundJobExecutor jobExecutor,
            CsvIntakeService csvIntakeService,
            ShopifyIntegrationService shopifyIntegrationService,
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
        this.wooRestClient = wooRestClient;
        this.wooOrderAdapter = wooOrderAdapter;
        this.normalizationService = normalizationService;
        this.canonicalIngestionService = canonicalIngestionService;
        this.orderRepository = orderRepository;
        this.jobExecutor = jobExecutor;
        this.csvIntakeService = csvIntakeService;
        this.shopifyIntegrationService = shopifyIntegrationService;
        this.callingEnrollmentService = callingEnrollmentService;
        this.auditLogRepository = auditLogRepository;
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    @Transactional
    public StoreConnectionDto connectStore(WooCommerceConnectRequest request, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        String normalizedDomain = normalizeWooDomain(request.storeUrl());
        String webhookSecret = (request.webhookSecret() != null && !request.webhookSecret().isBlank())
                ? request.webhookSecret().trim()
                : UUID.randomUUID().toString();

        StoreConnection conn = storeConnectionRepository
                .findByMerchantIdAndPlatformAndStoreDomainIgnoreCase(
                        ctx.merchantId(), StorePlatform.WOOCOMMERCE, normalizedDomain)
                .orElseGet(() -> new StoreConnection(
                        UUID.randomUUID(),
                        ctx.merchantId(),
                        StorePlatform.WOOCOMMERCE,
                        request.storeName().trim(),
                        normalizedDomain,
                        StoreConnectionStatus.CONNECTED));

        conn.setStoreName(request.storeName().trim());
        conn.setConnectionStatus(StoreConnectionStatus.CONNECTED);
        conn.setApiVersion(integrationProperties.getWoocommerce().getApiVersion());
        conn.setGrantedScopes("read_orders,webhooks");
        conn.setEncryptedApiKey(encryptionService.encrypt(request.consumerKey().trim()));
        conn.setEncryptedApiSecret(encryptionService.encrypt(request.consumerSecret().trim()));
        conn.setEncryptedWebhookSecret(encryptionService.encrypt(webhookSecret));
        conn.setLastErrorMessage(null);
        StoreConnection saved = storeConnectionRepository.save(conn);

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "WOOCOMMERCE_STORE_CONNECTED",
                "STORE_CONNECTION",
                saved.getId().toString(),
                "Connected WooCommerce store " + normalizedDomain + " with encrypted REST v3 credentials",
                clientIp));

        return shopifyIntegrationService.toStoreDto(saved);
    }

    @Transactional
    public WebhookAckResponseDto processOrderWebhook(
            UUID storeIdQueryParam,
            String sourceDomainHeader,
            byte[] rawPayloadBytes,
            String signatureHeader,
            String topicHeader,
            String deliveryIdHeader) {

        StoreConnection store = resolveConnectedWooStore(storeIdQueryParam, sourceDomainHeader);
        String webhookSecret = encryptionService.decrypt(store.getEncryptedWebhookSecret());

        if (!verifyWooWebhookSignature(rawPayloadBytes, signatureHeader, webhookSecret)) {
            store.setWebhookHealthStatus(WebhookHealthStatus.DEGRADED);
            store.setLastErrorMessage("Rejected webhook with invalid X-WC-Webhook-Signature");
            storeConnectionRepository.save(store);
            log.warn("[woocommerce-webhook] Rejected invalid signature for store {}", store.getStoreDomain());
            throw new OrdexaException(
                    "Invalid WooCommerce webhook signature",
                    ErrorCode.WEBHOOK_SIGNATURE_INVALID,
                    HttpStatus.UNAUTHORIZED);
        }

        String topic = topicHeader != null && !topicHeader.isBlank()
                ? topicHeader.trim().toLowerCase(Locale.ROOT)
                : "order.created";
        String payloadSha = sha256Hex(rawPayloadBytes);
        String eventId = (deliveryIdHeader != null && !deliveryIdHeader.isBlank())
                ? deliveryIdHeader.trim()
                : ("SHA256:" + payloadSha);

        Optional<WebhookEventRecord> existingEvent = webhookEventRepository
                .findByPlatformAndStoreConnectionIdAndWebhookEventId(StorePlatform.WOOCOMMERCE, store.getId(), eventId);
        if (existingEvent.isPresent()) {
            return new WebhookAckResponseDto(
                    eventId,
                    topic,
                    WebhookProcessingStatus.DUPLICATE_IGNORED,
                    null,
                    "Duplicate WooCommerce webhook delivery ignored safely");
        }

        JsonNode root;
        try {
            root = objectMapper.readTree(rawPayloadBytes);
        } catch (Exception ex) {
            throw new OrdexaException("Malformed WooCommerce webhook JSON body", ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }

        String externalId = text(root, "id");
        OffsetDateTime externalUpdatedAt = parseWooTimestampOrNull(
                firstNonBlank(text(root, "date_modified_gmt"), text(root, "date_created_gmt")));

        StoredObject storedPayload = storageService.putMerchantObject(
                store.getMerchantId(),
                "webhooks/woocommerce",
                store.getId() + "/" + eventId.replaceAll("[^a-zA-Z0-9._-]", "_") + ".json",
                "application/json",
                rawPayloadBytes);

        WebhookEventRecord eventRecord = new WebhookEventRecord(
                store.getMerchantId(),
                store.getId(),
                StorePlatform.WOOCOMMERCE,
                eventId,
                topic,
                externalId,
                externalUpdatedAt,
                true,
                payloadSha,
                storedPayload.objectKey(),
                WebhookProcessingStatus.RECEIVED,
                OffsetDateTime.now(clock));

        if (externalId != null && externalUpdatedAt != null) {
            Optional<WebhookEventRecord> latestPrior = webhookEventRepository
                    .findFirstByStoreConnectionIdAndExternalResourceIdAndExternalUpdatedAtIsNotNullOrderByExternalUpdatedAtDesc(
                            store.getId(), externalId);
            if (latestPrior.isPresent() && latestPrior.get().getExternalUpdatedAt().isAfter(externalUpdatedAt)) {
                eventRecord.setProcessingStatus(WebhookProcessingStatus.OUT_OF_ORDER_IGNORED);
                eventRecord.setProcessedAt(OffsetDateTime.now(clock));
                webhookEventRepository.save(eventRecord);
                return new WebhookAckResponseDto(
                        eventId,
                        topic,
                        WebhookProcessingStatus.OUT_OF_ORDER_IGNORED,
                        null,
                        "Out-of-order older WooCommerce webhook ignored safely");
            }
        }

        OffsetDateTime now = OffsetDateTime.now(clock);
        Optional<Order> existingOrderOpt = externalId != null
                ? orderRepository.findByMerchantAndStoreExternalOrderId(
                        store.getMerchantId(), OrderSource.WOOCOMMERCE, store.getId(), externalId)
                : Optional.empty();

        UUID orderId;
        if (existingOrderOpt.isPresent() && ("order.updated".equals(topic) || "order.deleted".equals(topic))) {
            Order existing = existingOrderOpt.get();
            String wcStatus = text(root, "status");
            if (("cancelled".equalsIgnoreCase(wcStatus) || "order.deleted".equals(topic))
                    && existing.getOrderStatus().canTransitionTo(OrderStatus.CANCELLED)) {
                OrderStatus prev = existing.getOrderStatus();
                existing.setOrderStatus(OrderStatus.CANCELLED);
                existing.addStatusHistory(new OrderStatusHistory(
                        UUID.randomUUID(),
                        store.getMerchantId(),
                        existing,
                        prev,
                        OrderStatus.CANCELLED,
                        "WOOCOMMERCE_WEBHOOK",
                        "Order cancelled via WooCommerce webhook (" + eventId + ")"));
            } else if ("completed".equalsIgnoreCase(wcStatus)) {
                existing.setFulfillmentStatus(FulfillmentStatus.FULFILLED);
            }
            Order savedExisting = orderRepository.save(existing);
            callingEnrollmentService.reconcileOrderLifecycle(
                    savedExisting, "WOOCOMMERCE_WEBHOOK", "WooCommerce webhook " + topic + " (" + eventId + ")");
            orderId = savedExisting.getId();
        } else {
            AdapterParseResult parsed = wooOrderAdapter.parse(
                    new AdapterContext(store.getMerchantId(), store.getId(), null, eventId, storedPayload.objectKey()),
                    root);
            if (!parsed.parsed()) {
                throw new OrdexaException("Failed to parse WooCommerce order payload", ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
            }
            CanonicalOrderCandidate candidate = normalizationService.normalize(parsed.rawOrder());
            IngestionOutcome outcome = canonicalIngestionService.ingestValidatedOrder(
                    candidate,
                    store.getMerchantId(),
                    null,
                    "WOOCOMMERCE_WEBHOOK",
                    null,
                    true,
                    "woocommerce-webhook");
            orderId = outcome.orderDetail().order().id();
            if (outcome.createdNew()) {
                store.incrementSyncedOrders(1L, now);
            }
        }

        eventRecord.setProcessingStatus(WebhookProcessingStatus.PROCESSED);
        eventRecord.setProcessedAt(now);
        webhookEventRepository.save(eventRecord);

        store.setLastWebhookAt(now);
        store.setWebhookHealthStatus(WebhookHealthStatus.HEALTHY);
        store.setLastErrorMessage(null);
        storeConnectionRepository.save(store);

        return new WebhookAckResponseDto(
                eventId,
                topic,
                WebhookProcessingStatus.PROCESSED,
                orderId,
                "WooCommerce webhook processed into canonical order store");
    }

    public StoreSyncResponseDto synchronizeOrders(UUID storeConnectionId, Integer maxOrders, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        StoreConnection store = storeConnectionRepository.findByIdAndMerchantId(storeConnectionId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("WooCommerce store connection not found"));

        if (store.getPlatform() != StorePlatform.WOOCOMMERCE) {
            throw new OrdexaException("Store connection is not a WooCommerce store", ErrorCode.STORE_CONNECTION_ERROR, HttpStatus.BAD_REQUEST);
        }

        String ck = encryptionService.decrypt(store.getEncryptedApiKey());
        String cs = encryptionService.decrypt(store.getEncryptedApiSecret());
        if (ck == null || ck.isBlank() || cs == null || cs.isBlank()) {
            throw new OrdexaException(
                    "WooCommerce consumer key/secret are missing on store connection",
                    ErrorCode.STORE_CONNECTION_ERROR,
                    HttpStatus.PRECONDITION_REQUIRED);
        }

        int limit = maxOrders != null ? Math.max(1, Math.min(maxOrders, 200)) : 50;
        ImportJob syncJob = new ImportJob(
                UUID.randomUUID(),
                ctx.merchantId(),
                OrderSource.WOOCOMMERCE,
                store.getId(),
                "WOO_SYNC:" + store.getId() + ":" + UUID.randomUUID(),
                "WooCommerce REST Sync (" + store.getStoreDomain() + ")",
                null,
                null,
                ImportJobStatus.QUEUED,
                ctx.userId());
        syncJob = importJobRepository.save(syncJob);

        final int[] counters = new int[4];
        ImportJob finishedJob = jobExecutor.executeTrackedJob(ctx.merchantId(), syncJob.getId(), job -> {
            List<JsonNode> nodes = wooRestClient.fetchPaginatedOrders(
                    store.getStoreDomain(),
                    store.getApiVersion() != null ? store.getApiVersion() : integrationProperties.getWoocommerce().getApiVersion(),
                    ck,
                    cs,
                    limit);
            counters[0] = nodes.size();
            job.setTotalRecords(nodes.size());

            for (JsonNode node : nodes) {
                try {
                    AdapterParseResult parsed = wooOrderAdapter.parse(
                            new AdapterContext(ctx.merchantId(), store.getId(), job.getId(), "WOO_REST_SYNC", "wc-rest-v3"),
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
            store.setLastErrorMessage("Last WooCommerce REST sync failed — verify store URL & consumer credentials");
            storeConnectionRepository.save(store);
            throw new OrdexaException(
                    finishedJob.getErrorReport().isEmpty()
                            ? "WooCommerce REST synchronization failed"
                            : String.valueOf(finishedJob.getErrorReport().get(0).get("message")),
                    ErrorCode.STORE_CONNECTION_ERROR,
                    HttpStatus.BAD_GATEWAY);
        }

        store.incrementSyncedOrders(counters[1], now);
        store.setLastErrorMessage(null);
        StoreConnection updated = storeConnectionRepository.save(store);

        return new StoreSyncResponseDto(
                shopifyIntegrationService.toStoreDto(updated),
                csvIntakeService.toJobDto(finishedJob),
                counters[0],
                counters[1],
                counters[2],
                counters[3],
                "Synchronized " + counters[1] + " new order(s) via WooCommerce REST " + updated.getApiVersion());
    }

    @Transactional(readOnly = true)
    public List<StoreConnectionDto> listMerchantWooStores() {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return storeConnectionRepository
                .findByMerchantIdAndPlatformOrderByCreatedAtDesc(ctx.merchantId(), StorePlatform.WOOCOMMERCE)
                .stream()
                .map(shopifyIntegrationService::toStoreDto)
                .toList();
    }

    public static boolean verifyWooWebhookSignature(byte[] rawBody, String signatureBase64Header, String secret) {
        if (rawBody == null || signatureBase64Header == null || signatureBase64Header.isBlank()
                || secret == null || secret.isBlank()) {
            return false;
        }
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            String expectedBase64 = Base64.getEncoder().encodeToString(mac.doFinal(rawBody));
            return MessageDigest.isEqual(
                    expectedBase64.getBytes(StandardCharsets.UTF_8),
                    signatureBase64Header.trim().getBytes(StandardCharsets.UTF_8));
        } catch (Exception ex) {
            return false;
        }
    }

    private StoreConnection resolveConnectedWooStore(UUID storeIdParam, String sourceHeader) {
        if (storeIdParam != null) {
            StoreConnection byId = storeConnectionRepository.findById(storeIdParam)
                    .filter(s -> s.getPlatform() == StorePlatform.WOOCOMMERCE
                            && s.getConnectionStatus() == StoreConnectionStatus.CONNECTED)
                    .orElse(null);
            if (byId != null) {
                return byId;
            }
        }
        if (sourceHeader != null && !sourceHeader.isBlank()) {
            String domain = normalizeWooDomain(sourceHeader);
            List<StoreConnection> matches = storeConnectionRepository
                    .findByPlatformAndStoreDomainIgnoreCaseAndConnectionStatus(
                            StorePlatform.WOOCOMMERCE, domain, StoreConnectionStatus.CONNECTED);
            if (!matches.isEmpty()) {
                return matches.get(0);
            }
        }
        throw new OrdexaException(
                "No connected WooCommerce store matched webhook request",
                ErrorCode.WEBHOOK_SIGNATURE_INVALID,
                HttpStatus.UNAUTHORIZED);
    }

    private String normalizeWooDomain(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            throw new OrdexaException("WooCommerce store URL is required", ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }
        String d = rawUrl.trim().toLowerCase(Locale.ROOT)
                .replace("https://", "")
                .replace("http://", "");
        while (d.endsWith("/")) {
            d = d.substring(0, d.length() - 1);
        }
        if (d.isEmpty() || !d.contains(".")) {
            throw new OrdexaException("Invalid WooCommerce store domain: " + rawUrl, ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }
        return d;
    }

    private OffsetDateTime parseWooTimestampOrNull(String val) {
        if (val == null || val.isBlank()) return null;
        try {
            return OffsetDateTime.parse(val.trim());
        } catch (Exception ignored) {
        }
        try {
            return LocalDateTime.parse(val.trim()).atOffset(ZoneOffset.UTC);
        } catch (Exception ignored) {
            return null;
        }
    }

    private String sha256Hex(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (Exception ex) {
            throw new IllegalStateException(ex);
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
}
