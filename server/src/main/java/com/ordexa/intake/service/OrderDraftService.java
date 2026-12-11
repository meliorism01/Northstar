package com.ordexa.intake.service;

import com.ordexa.auth.entity.AuditLog;
import com.ordexa.auth.token.AuditLogRepository;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.common.response.PagedResponse;
import com.ordexa.common.validation.PaginationValidator;
import com.ordexa.intake.adapter.OrderSourceAdapter.AdapterContext;
import com.ordexa.intake.adapter.OrderSourceAdapter.AdapterParseResult;
import com.ordexa.intake.adapter.WhatsAppScreenshotAdapter;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalAddressData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderItemData;
import com.ordexa.intake.dto.IntakeDtos.DraftApprovalResponseDto;
import com.ordexa.intake.dto.IntakeDtos.DraftDecisionRequest;
import com.ordexa.intake.dto.IntakeDtos.OrderDraftDetailDto;
import com.ordexa.intake.dto.IntakeDtos.OrderDraftSummaryDto;
import com.ordexa.intake.dto.IntakeDtos.UpdateOrderDraftRequest;
import com.ordexa.intake.dto.IntakeDtos.ValidationIssueDto;
import com.ordexa.intake.entity.OrderDraft;
import com.ordexa.intake.model.IntakeEnums.DraftLifecycleStatus;
import com.ordexa.intake.normalization.OrderNormalizationService;
import com.ordexa.intake.repository.OrderDraftRepository;
import com.ordexa.intake.repository.WhatsAppConversationRepository;
import com.ordexa.intake.service.CanonicalOrderIngestionService.IngestionOutcome;
import com.ordexa.intake.validation.OrderValidationEngine;
import com.ordexa.intake.validation.OrderValidationEngine.OrderValidationReport;
import com.ordexa.intake.validation.OrderValidationEngine.ValidationFieldIssue;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class OrderDraftService {

    private final OrderDraftRepository orderDraftRepository;
    private final WhatsAppConversationRepository conversationRepository;
    private final WhatsAppScreenshotAdapter draftAdapter;
    private final OrderNormalizationService normalizationService;
    private final OrderValidationEngine validationEngine;
    private final CanonicalOrderIngestionService canonicalIngestionService;
    private final AuditLogRepository auditLogRepository;
    private final Clock clock;

    public OrderDraftService(
            OrderDraftRepository orderDraftRepository,
            WhatsAppConversationRepository conversationRepository,
            WhatsAppScreenshotAdapter draftAdapter,
            OrderNormalizationService normalizationService,
            OrderValidationEngine validationEngine,
            CanonicalOrderIngestionService canonicalIngestionService,
            AuditLogRepository auditLogRepository,
            Clock clock) {
        this.orderDraftRepository = orderDraftRepository;
        this.conversationRepository = conversationRepository;
        this.draftAdapter = draftAdapter;
        this.normalizationService = normalizationService;
        this.validationEngine = validationEngine;
        this.canonicalIngestionService = canonicalIngestionService;
        this.auditLogRepository = auditLogRepository;
        this.clock = clock;
    }

    @Transactional
    public OrderDraft createDraftFromCandidate(
            UUID merchantId,
            OrderSource sourceType,
            UUID conversationId,
            UUID importJobId,
            CanonicalOrderCandidate candidate,
            boolean aiExtracted,
            boolean stubProvider,
            String extractionProviderInfo,
            Map<String, Object> initialProvenance) {

        OrderDraft draft = new OrderDraft(
                UUID.randomUUID(),
                merchantId,
                sourceType,
                conversationId,
                importJobId,
                candidate.sourceMetadata().storeConnectionId(),
                candidate.sourceMetadata().externalOrderId(),
                DraftLifecycleStatus.REVIEW_REQUIRED,
                aiExtracted,
                stubProvider,
                extractionProviderInfo);

        draft.setCustomerData(toCustomerMap(candidate));
        draft.setShippingAddressData(toAddressMap(candidate.shippingAddress()));
        if (candidate.billingAddress() != null) {
            draft.setBillingAddressData(toAddressMap(candidate.billingAddress()));
        }
        draft.setItemsData(toItemsList(candidate.items()));
        draft.setFinancialData(toFinancialMap(candidate));
        draft.setFieldProvenance(initialProvenance != null ? initialProvenance : Map.of());
        draft.setMerchantNotes(candidate.orderNotes());
        draft.setCustomerInstructions(candidate.customerInstructions());

        refreshDraftValidationState(draft, merchantId);
        return orderDraftRepository.save(draft);
    }

    @Transactional(readOnly = true)
    public PagedResponse<OrderDraftSummaryDto> listDrafts(DraftLifecycleStatus status, int page, int size) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        PaginationValidator.validate(page, size);
        PageRequest pageable = PageRequest.of(page, size);
        Page<OrderDraft> draftsPage = status != null
                ? orderDraftRepository.findByMerchantIdAndStatusOrderByCreatedAtDesc(ctx.merchantId(), status, pageable)
                : orderDraftRepository.findByMerchantIdOrderByCreatedAtDesc(ctx.merchantId(), pageable);
        List<OrderDraftSummaryDto> items = draftsPage.getContent().stream()
                .map(this::toSummaryDto)
                .toList();
        return new PagedResponse<>(
                items,
                draftsPage.getNumber(),
                draftsPage.getSize(),
                draftsPage.getTotalElements(),
                draftsPage.getTotalPages(),
                draftsPage.hasNext());
    }

    @Transactional(readOnly = true)
    public OrderDraftDetailDto getDraft(UUID draftId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OrderDraft draft = orderDraftRepository.findByIdAndMerchantId(draftId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Order draft not found"));
        return toDetailDto(draft);
    }

    @Transactional
    public OrderDraftDetailDto updateDraft(UUID draftId, UpdateOrderDraftRequest request, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OrderDraft draft = orderDraftRepository.findByIdAndMerchantId(draftId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Order draft not found"));

        if (draft.getStatus() == DraftLifecycleStatus.APPROVED || draft.getStatus() == DraftLifecycleStatus.REJECTED) {
            throw new OrdexaException(
                    "Cannot edit a draft in terminal state " + draft.getStatus(),
                    ErrorCode.DRAFT_APPROVAL_INVALID,
                    HttpStatus.CONFLICT);
        }

        Map<String, Object> provenance = new LinkedHashMap<>(draft.getFieldProvenance());

        if (request.customerData() != null) {
            Map<String, Object> merged = new LinkedHashMap<>(draft.getCustomerData());
            request.customerData().forEach((k, v) -> {
                merged.put(k, v);
                markMerchantConfirmed(provenance, "customer." + k, ctx.fullName());
            });
            draft.setCustomerData(merged);
        }
        if (request.shippingAddressData() != null) {
            Map<String, Object> merged = new LinkedHashMap<>(draft.getShippingAddressData());
            request.shippingAddressData().forEach((k, v) -> {
                merged.put(k, v);
                markMerchantConfirmed(provenance, "shippingAddress." + k, ctx.fullName());
            });
            draft.setShippingAddressData(merged);
        }
        if (request.billingAddressData() != null) {
            draft.setBillingAddressData(new LinkedHashMap<>(request.billingAddressData()));
        }
        if (request.itemsData() != null) {
            draft.setItemsData(new ArrayList<>(request.itemsData()));
            markMerchantConfirmed(provenance, "items", ctx.fullName());
        }
        if (request.financialData() != null) {
            Map<String, Object> merged = new LinkedHashMap<>(draft.getFinancialData());
            request.financialData().forEach((k, v) -> {
                merged.put(k, v);
                markMerchantConfirmed(provenance, "payment." + k, ctx.fullName());
            });
            draft.setFinancialData(merged);
        }
        if (request.merchantNotes() != null) {
            draft.setMerchantNotes(request.merchantNotes());
        }
        if (request.customerInstructions() != null) {
            draft.setCustomerInstructions(request.customerInstructions());
        }

        draft.setFieldProvenance(provenance);
        draft.setStatus(DraftLifecycleStatus.REVIEW_REQUIRED);
        refreshDraftValidationState(draft, ctx.merchantId());

        OrderDraft saved = orderDraftRepository.save(draft);
        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "ORDER_DRAFT_UPDATED",
                "ORDER_DRAFT",
                saved.getId().toString(),
                "Merchant updated draft fields for review",
                clientIp));

        return toDetailDto(saved);
    }

    @Transactional
    public DraftApprovalResponseDto approveDraft(UUID draftId, DraftDecisionRequest request, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OrderDraft draft = orderDraftRepository.findByIdAndMerchantId(draftId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Order draft not found"));

        if (!draft.getStatus().canApprove()) {
            throw new OrdexaException(
                    "Draft cannot be approved from current status " + draft.getStatus(),
                    ErrorCode.DRAFT_APPROVAL_INVALID,
                    HttpStatus.CONFLICT);
        }

        AdapterContext adapterCtx = new AdapterContext(
                ctx.merchantId(),
                draft.getStoreConnectionId(),
                draft.getImportJobId(),
                "DRAFT_APPROVE_" + draft.getId(),
                "draft:" + draft.getId());
        AdapterParseResult parsed = draftAdapter.parse(adapterCtx, draft);
        if (!parsed.parsed()) {
            throw new OrdexaException(
                    "Draft structure could not be normalized for approval",
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.BAD_REQUEST);
        }

        CanonicalOrderCandidate candidate = normalizationService.normalize(parsed.rawOrder());
        String dedupKey = "DRAFT:" + ctx.merchantId() + ":" + draft.getId();

        IngestionOutcome outcome = canonicalIngestionService.ingestValidatedOrder(
                candidate,
                ctx.merchantId(),
                ctx.userId(),
                ctx.fullName(),
                dedupKey,
                true,
                clientIp);

        OffsetDateTime now = OffsetDateTime.now(clock);
        draft.setStatus(DraftLifecycleStatus.APPROVED);
        draft.setApprovedOrderId(outcome.orderDetail().order().id());
        draft.setReviewedByUserId(ctx.userId());
        draft.setReviewNote(request != null ? request.reviewNote() : null);
        draft.setReviewedAt(now);
        draft.setMissingFields(List.of());
        draft.setValidationIssues(List.of());
        OrderDraft saved = orderDraftRepository.save(draft);

        if (saved.getConversationId() != null) {
            conversationRepository.findByIdAndMerchantId(saved.getConversationId(), ctx.merchantId())
                    .ifPresent(conv -> {
                        conv.setProcessingStatus(DraftLifecycleStatus.APPROVED);
                        conversationRepository.save(conv);
                    });
        }

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "ORDER_DRAFT_APPROVED",
                "ORDER_DRAFT",
                saved.getId().toString(),
                "Approved draft into canonical order " + outcome.orderDetail().order().orderNumber(),
                clientIp));

        return new DraftApprovalResponseDto(toDetailDto(saved), outcome.orderDetail(), outcome.rtoAssessment());
    }

    @Transactional
    public OrderDraftDetailDto rejectDraft(UUID draftId, DraftDecisionRequest request, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OrderDraft draft = orderDraftRepository.findByIdAndMerchantId(draftId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Order draft not found"));

        if (!draft.getStatus().canReject()) {
            throw new OrdexaException(
                    "Draft cannot be rejected from current status " + draft.getStatus(),
                    ErrorCode.DRAFT_APPROVAL_INVALID,
                    HttpStatus.CONFLICT);
        }

        OffsetDateTime now = OffsetDateTime.now(clock);
        draft.setStatus(DraftLifecycleStatus.REJECTED);
        draft.setReviewedByUserId(ctx.userId());
        draft.setReviewNote(request != null ? request.reviewNote() : "Rejected during merchant review");
        draft.setReviewedAt(now);
        OrderDraft saved = orderDraftRepository.save(draft);

        if (saved.getConversationId() != null) {
            conversationRepository.findByIdAndMerchantId(saved.getConversationId(), ctx.merchantId())
                    .ifPresent(conv -> {
                        conv.setProcessingStatus(DraftLifecycleStatus.REJECTED);
                        conversationRepository.save(conv);
                    });
        }

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "ORDER_DRAFT_REJECTED",
                "ORDER_DRAFT",
                saved.getId().toString(),
                "Rejected order draft without creating canonical order",
                clientIp));

        return toDetailDto(saved);
    }

    public OrderDraftSummaryDto toSummaryDto(OrderDraft d) {
        Map<String, Object> c = d.getCustomerData() != null ? d.getCustomerData() : Map.of();
        Map<String, Object> f = d.getFinancialData() != null ? d.getFinancialData() : Map.of();
        return new OrderDraftSummaryDto(
                d.getId(),
                d.getSourceType(),
                d.getConversationId(),
                d.getStatus(),
                d.isAiExtracted(),
                d.isStubProvider(),
                d.getExtractionProviderInfo(),
                strOrNull(c.get("fullName")),
                strOrNull(c.get("phone")),
                strOrNull(f.get("paymentMode")),
                strOrNull(f.get("totalAmount")),
                d.getItemsData() != null ? d.getItemsData().size() : 0,
                d.getMissingFields() != null ? d.getMissingFields().size() : 0,
                d.getApprovedOrderId(),
                d.getCreatedAt(),
                d.getUpdatedAt());
    }

    public OrderDraftDetailDto toDetailDto(OrderDraft d) {
        List<ValidationIssueDto> issues = new ArrayList<>();
        if (d.getValidationIssues() != null) {
            for (Map<String, Object> m : d.getValidationIssues()) {
                issues.add(new ValidationIssueDto(
                        strOrNull(m.get("validatorName")),
                        strOrNull(m.get("field")),
                        strOrNull(m.get("state")),
                        strOrNull(m.get("code")),
                        strOrNull(m.get("message"))));
            }
        }
        return new OrderDraftDetailDto(
                d.getId(),
                d.getSourceType(),
                d.getConversationId(),
                d.getImportJobId(),
                d.getStatus(),
                d.isAiExtracted(),
                d.isStubProvider(),
                d.getExtractionProviderInfo(),
                d.getCustomerData(),
                d.getShippingAddressData(),
                d.getBillingAddressData(),
                d.getItemsData(),
                d.getFinancialData(),
                d.getFieldProvenance(),
                d.getMissingFields(),
                issues,
                d.getMerchantNotes(),
                d.getCustomerInstructions(),
                d.getApprovedOrderId(),
                d.getReviewNote(),
                d.getReviewedAt(),
                d.getCreatedAt(),
                d.getUpdatedAt());
    }

    private void refreshDraftValidationState(OrderDraft draft, UUID merchantId) {
        AdapterParseResult parsed = draftAdapter.parse(
                new AdapterContext(merchantId, draft.getStoreConnectionId(), draft.getImportJobId(), null, "draft:" + draft.getId()),
                draft);
        if (!parsed.parsed()) return;
        CanonicalOrderCandidate candidate = normalizationService.normalize(parsed.rawOrder());
        // Sync recalculated total back into financialData if items updated
        Map<String, Object> fin = new LinkedHashMap<>(draft.getFinancialData());
        fin.put("subtotal", plain(candidate.financials().subtotal()));
        fin.put("totalAmount", plain(candidate.financials().totalAmount()));
        if (fin.get("currency") == null) {
            fin.put("currency", candidate.financials().currency());
        }
        draft.setFinancialData(fin);

        OrderValidationReport report = validationEngine.validate(candidate, merchantId);
        draft.setMissingFields(report.missingFields());
        List<Map<String, Object>> issueMaps = new ArrayList<>();
        for (ValidationFieldIssue r : report.nonValidIssues()) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("validatorName", r.validatorName());
            m.put("field", r.field());
            m.put("state", r.state().name());
            m.put("code", r.code());
            m.put("message", r.message());
            issueMaps.add(m);
        }
        draft.setValidationIssues(issueMaps);
    }

    private void markMerchantConfirmed(Map<String, Object> provenance, String fieldPath, String actorName) {
        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("origin", "MERCHANT_CONFIRMED");
        meta.put("confidence", 1.0);
        meta.put("confirmedBy", actorName != null ? actorName : "Merchant");
        meta.put("confirmedAt", OffsetDateTime.now(clock).toString());
        provenance.put(fieldPath, meta);
    }

    private Map<String, Object> toCustomerMap(CanonicalOrderCandidate c) {
        Map<String, Object> m = new LinkedHashMap<>();
        if (c.customer().existingCustomerId() != null) {
            m.put("existingCustomerId", c.customer().existingCustomerId().toString());
        }
        m.put("fullName", c.customer().fullName());
        m.put("phone", c.customer().normalizedPhone() != null ? c.customer().normalizedPhone() : c.customer().rawPhone());
        m.put("email", c.customer().email());
        return m;
    }

    private Map<String, Object> toAddressMap(CanonicalAddressData a) {
        Map<String, Object> m = new LinkedHashMap<>();
        if (a == null) return m;
        m.put("houseFlatNumber", a.houseFlatNumber());
        m.put("addressLine1", a.addressLine1());
        m.put("addressLine2", a.addressLine2());
        m.put("locality", a.locality());
        m.put("landmark", a.landmark());
        m.put("city", a.city());
        m.put("state", a.state());
        m.put("pincode", a.pincode());
        m.put("country", a.country());
        m.put("completenessStatus", a.completenessStatus() != null ? a.completenessStatus().name() : "INCOMPLETE");
        return m;
    }

    private List<Map<String, Object>> toItemsList(List<CanonicalOrderItemData> items) {
        List<Map<String, Object>> list = new ArrayList<>();
        if (items == null) return list;
        for (CanonicalOrderItemData item : items) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("externalProductId", item.externalProductId());
            m.put("productName", item.productName());
            m.put("sku", item.sku());
            m.put("quantity", item.quantity() != null ? item.quantity() : 1);
            m.put("unitPrice", item.unitPrice() != null ? item.unitPrice().toPlainString() : "0.00");
            m.put("discount", item.discount() != null ? item.discount().toPlainString() : "0.00");
            m.put("variant", item.variant());
            m.put("size", item.size());
            m.put("color", item.color());
            m.put("totalLineAmount", item.totalLineAmount() != null ? item.totalLineAmount().toPlainString() : "0.00");
            list.add(m);
        }
        return list;
    }

    private Map<String, Object> toFinancialMap(CanonicalOrderCandidate c) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("currency", c.financials().currency());
        m.put("paymentMode", c.financials().paymentMode().name());
        if (c.financials().paymentStatus() != null) {
            m.put("paymentStatus", c.financials().paymentStatus().name());
        }
        m.put("subtotal", plain(c.financials().subtotal()));
        m.put("discount", plain(c.financials().discount()));
        m.put("shippingCharges", plain(c.financials().shippingCharges()));
        m.put("taxAmount", plain(c.financials().taxAmount()));
        m.put("totalAmount", plain(c.financials().totalAmount()));
        if (c.sourceMetadata().requestedOrderNumber() != null) {
            m.put("requestedOrderNumber", c.sourceMetadata().requestedOrderNumber());
        }
        return m;
    }

    /** Missing amounts stay null (never coerced to 0). */
    private static String plain(java.math.BigDecimal v) {
        return v != null ? v.toPlainString() : null;
    }

    private String strOrNull(Object val) {
        if (val == null) return null;
        String s = val.toString().trim();
        return s.isEmpty() ? null : s;
    }
}
