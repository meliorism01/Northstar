package com.ordexa.intake.service;

import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.common.response.PagedResponse;
import com.ordexa.common.validation.PaginationValidator;
import com.ordexa.intake.dto.IntakeDtos.ImportJobDto;
import com.ordexa.intake.dto.IntakeDtos.IntakeOverviewDto;
import com.ordexa.intake.dto.IntakeDtos.IntakeSourceCatalogItemDto;
import com.ordexa.intake.dto.IntakeDtos.OrderDraftSummaryDto;
import com.ordexa.intake.entity.ImportJob;
import com.ordexa.intake.model.IntakeEnums.DraftLifecycleStatus;
import com.ordexa.intake.model.IntakeEnums.ImportJobStatus;
import com.ordexa.intake.repository.ImportJobRepository;
import com.ordexa.intake.repository.OrderDraftRepository;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.order.repository.OrderRepository;
import com.ordexa.store.entity.StoreConnectionStatus;
import com.ordexa.store.repository.StoreConnectionRepository;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class IntakeOverviewService {

    private final OrderRepository orderRepository;
    private final ImportJobRepository importJobRepository;
    private final OrderDraftRepository orderDraftRepository;
    private final StoreConnectionRepository storeConnectionRepository;
    private final CsvIntakeService csvIntakeService;
    private final OrderDraftService orderDraftService;

    public IntakeOverviewService(
            OrderRepository orderRepository,
            ImportJobRepository importJobRepository,
            OrderDraftRepository orderDraftRepository,
            StoreConnectionRepository storeConnectionRepository,
            CsvIntakeService csvIntakeService,
            OrderDraftService orderDraftService) {
        this.orderRepository = orderRepository;
        this.importJobRepository = importJobRepository;
        this.orderDraftRepository = orderDraftRepository;
        this.storeConnectionRepository = storeConnectionRepository;
        this.csvIntakeService = csvIntakeService;
        this.orderDraftService = orderDraftService;
    }

    @Transactional(readOnly = true)
    public IntakeOverviewDto getOverview() {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        UUID merchantId = ctx.merchantId();

        long totalOrders = orderRepository.countByMerchantId(merchantId);
        Map<String, Long> bySource = new LinkedHashMap<>();
        for (OrderSource src : List.of(
                OrderSource.SHOPIFY,
                OrderSource.WOOCOMMERCE,
                OrderSource.CSV,
                OrderSource.MANUAL,
                OrderSource.WHATSAPP_SCREENSHOT)) {
            bySource.put(src.name(), orderRepository.countByMerchantIdAndSource(merchantId, src));
        }

        long pendingImports = importJobRepository.countByMerchantIdAndStatusIn(
                merchantId,
                Set.of(
                        ImportJobStatus.UPLOADED,
                        ImportJobStatus.MAPPING_REQUIRED,
                        ImportJobStatus.READY_TO_PROCESS,
                        ImportJobStatus.QUEUED,
                        ImportJobStatus.PROCESSING));

        long failedImports = importJobRepository.countByMerchantIdAndStatusIn(
                merchantId,
                Set.of(ImportJobStatus.FAILED, ImportJobStatus.COMPLETED_WITH_ERRORS));

        long draftsAwaitingReview = orderDraftRepository.countByMerchantIdAndStatus(
                merchantId, DraftLifecycleStatus.REVIEW_REQUIRED);

        long connectedStores = storeConnectionRepository.countByMerchantIdAndConnectionStatus(
                merchantId, StoreConnectionStatus.CONNECTED);

        List<ImportJobDto> recentJobs = importJobRepository.findTop10ByMerchantIdOrderByCreatedAtDesc(merchantId)
                .stream()
                .map(csvIntakeService::toJobDto)
                .toList();

        List<OrderDraftSummaryDto> recentDrafts = orderDraftRepository.findTop10ByMerchantIdOrderByCreatedAtDesc(merchantId)
                .stream()
                .map(orderDraftService::toSummaryDto)
                .toList();

        return new IntakeOverviewDto(
                totalOrders,
                bySource,
                pendingImports,
                failedImports,
                draftsAwaitingReview,
                connectedStores,
                recentJobs,
                recentDrafts);
    }

    public List<IntakeSourceCatalogItemDto> getSourceCatalog() {
        TenantContextHolder.requireActiveWorkspace();
        return List.of(
                new IntakeSourceCatalogItemDto(
                        OrderSource.SHOPIFY.name(),
                        "Shopify Storefront",
                        "STOREFRONT",
                        "ACTIVE",
                        "OAuth 2.0 connection, encrypted token vault, HMAC-verified webhooks, and GraphQL 2025-01 order sync.",
                        true,
                        false),
                new IntakeSourceCatalogItemDto(
                        OrderSource.CSV.name(),
                        "CSV Batch Upload",
                        "FILE_IMPORT",
                        "ACTIVE",
                        "Header auto-detection, reusable Indian e-commerce column mapping profiles, row validation, and duplicate prevention.",
                        true,
                        false),
                new IntakeSourceCatalogItemDto(
                        OrderSource.MANUAL.name(),
                        "Manual Order Entry",
                        "DIRECT",
                        "ACTIVE",
                        "Create orders for phone/DM buyers with existing customer lookup, structured PIN/landmark address, or Save as Draft.",
                        true,
                        true),
                new IntakeSourceCatalogItemDto(
                        OrderSource.WHATSAPP_SCREENSHOT.name(),
                        "WhatsApp Chat Screenshots",
                        "CONVERSATIONAL",
                        "FOUNDATION_READY",
                        "Multi-screenshot conversation upload, private encrypted storage, model-ready AI contracts (OCR/LLM stub active), and editable Order Draft approval.",
                        false,
                        true),
                new IntakeSourceCatalogItemDto(
                        OrderSource.WOOCOMMERCE.name(),
                        "WooCommerce Storefront",
                        "STOREFRONT",
                        "ACTIVE",
                        "Encrypted REST v3 consumer credentials, X-WC-Webhook-Signature verification, and paginated order sync.",
                        true,
                        false),
                new IntakeSourceCatalogItemDto(
                        OrderSource.INSTAGRAM.name(),
                        "Instagram DM Commerce",
                        "SOCIAL",
                        "COMING_SOON",
                        "Adapter registered in canonical intake pipeline; Meta Graph DM webhook connector planned.",
                        false,
                        true),
                new IntakeSourceCatalogItemDto(
                        OrderSource.WHATSAPP_BUSINESS.name(),
                        "WhatsApp Business Cloud API",
                        "SOCIAL",
                        "COMING_SOON",
                        "Adapter registered in canonical intake pipeline; live Cloud API message intake planned.",
                        false,
                        true),
                new IntakeSourceCatalogItemDto(
                        OrderSource.AMAZON.name(),
                        "Amazon India (SP-API)",
                        "MARKETPLACE",
                        "COMING_SOON",
                        "Adapter registered in canonical intake pipeline; SP-API restricted PII role integration planned.",
                        false,
                        false),
                new IntakeSourceCatalogItemDto(
                        OrderSource.FLIPKART.name(),
                        "Flipkart Seller Hub",
                        "MARKETPLACE",
                        "COMING_SOON",
                        "Adapter registered in canonical intake pipeline; Seller API order feed planned.",
                        false,
                        false)
        );
    }

    @Transactional(readOnly = true)
    public PagedResponse<ImportJobDto> listJobs(int page, int size) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        PaginationValidator.validate(page, size);
        Page<ImportJob> jobsPage = importJobRepository.findByMerchantIdOrderByCreatedAtDesc(
                ctx.merchantId(), PageRequest.of(page, size));
        List<ImportJobDto> items = jobsPage.getContent().stream()
                .map(csvIntakeService::toJobDto)
                .toList();
        return new PagedResponse<>(
                items,
                jobsPage.getNumber(),
                jobsPage.getSize(),
                jobsPage.getTotalElements(),
                jobsPage.getTotalPages(),
                jobsPage.hasNext());
    }

    @Transactional(readOnly = true)
    public ImportJobDto getJob(UUID jobId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        ImportJob job = importJobRepository.findByIdAndMerchantId(jobId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Import job not found"));
        return csvIntakeService.toJobDto(job);
    }
}
