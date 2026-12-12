package com.ordexa.intake.validation;

import com.ordexa.auth.entity.AuditLog;
import com.ordexa.auth.token.AuditLogRepository;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.intake.adapter.OrderSourceAdapter.AdapterContext;
import com.ordexa.intake.adapter.OrderSourceAdapter.AdapterParseResult;
import com.ordexa.intake.adapter.WhatsAppScreenshotAdapter;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.dto.IntakeDtos.DraftApprovalResponseDto;
import com.ordexa.intake.dto.IntakeDtos.DraftDecisionRequest;
import com.ordexa.intake.dto.IntakeDtos.OrderDraftDetailDto;
import com.ordexa.intake.dto.IntakeDtos.UpdateOrderDraftRequest;
import com.ordexa.intake.entity.DraftFieldCorrectionHistory;
import com.ordexa.intake.entity.OrderDraft;
import com.ordexa.intake.normalization.OrderNormalizationService;
import com.ordexa.intake.repository.DraftFieldCorrectionHistoryRepository;
import com.ordexa.intake.repository.OrderDraftRepository;
import com.ordexa.intake.service.OrderDraftService;
import com.ordexa.intake.validation.CanonicalValidationDtos.CanonicalValidationResultDto;
import com.ordexa.intake.validation.CanonicalValidationDtos.ClarificationRequest;
import com.ordexa.intake.validation.CanonicalValidationDtos.DraftCorrectionHistoryDto;
import com.ordexa.intake.validation.CanonicalValidationDtos.FieldCorrectionRequest;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class DraftCanonicalValidationService {

    private final OrderDraftRepository orderDraftRepository;
    private final OrderDraftService orderDraftService;
    private final WhatsAppScreenshotAdapter draftAdapter;
    private final OrderNormalizationService normalizationService;
    private final CanonicalValidationOrchestrator orchestrator;
    private final DraftFieldCorrectionHistoryRepository historyRepository;
    private final AuditLogRepository auditLogRepository;
    private final Clock clock;

    public DraftCanonicalValidationService(
            OrderDraftRepository orderDraftRepository,
            OrderDraftService orderDraftService,
            WhatsAppScreenshotAdapter draftAdapter,
            OrderNormalizationService normalizationService,
            CanonicalValidationOrchestrator orchestrator,
            DraftFieldCorrectionHistoryRepository historyRepository,
            AuditLogRepository auditLogRepository,
            Clock clock) {
        this.orderDraftRepository = orderDraftRepository;
        this.orderDraftService = orderDraftService;
        this.draftAdapter = draftAdapter;
        this.normalizationService = normalizationService;
        this.orchestrator = orchestrator;
        this.historyRepository = historyRepository;
        this.auditLogRepository = auditLogRepository;
        this.clock = clock;
    }

    @Transactional
    public CanonicalValidationResultDto validateDraft(UUID draftId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OrderDraft draft = orderDraftRepository.findByIdAndMerchantId(draftId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Order draft not found"));

        AdapterContext adapterCtx = new AdapterContext(
                ctx.merchantId(),
                draft.getStoreConnectionId(),
                draft.getImportJobId(),
                "DRAFT_VALIDATE_" + draft.getId(),
                "draft:" + draft.getId());
        AdapterParseResult parsed = draftAdapter.parse(adapterCtx, draft);
        CanonicalOrderCandidate candidate = normalizationService.normalize(parsed.rawOrder());

        Double aiConf = extractAiConfidence(draft);
        CanonicalValidationResultDto result = orchestrator.validateAndPersist(
                "ORDER_DRAFT",
                draft.getId(),
                candidate,
                ctx.merchantId(),
                draft.isAiExtracted(),
                aiConf);

        historyRepository.save(new DraftFieldCorrectionHistory(
                UUID.randomUUID(),
                ctx.merchantId(),
                draft.getId(),
                "*",
                null,
                result.status().name() + " (completeness=" + result.completenessScore() + "%)",
                "VALIDATION",
                ctx.userId(),
                "Canonical Data Validation executed",
                OffsetDateTime.now(clock)));

        return result;
    }

    @Transactional
    public CanonicalValidationResultDto getLatestValidation(UUID draftId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        orderDraftRepository.findByIdAndMerchantId(draftId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Order draft not found"));
        return orchestrator.getLatestValidation(ctx.merchantId(), "ORDER_DRAFT", draftId)
                .orElseGet(() -> validateDraft(draftId));
    }

    @Transactional
    public OrderDraftDetailDto correctFields(UUID draftId, FieldCorrectionRequest req, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OrderDraft draft = orderDraftRepository.findByIdAndMerchantId(draftId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Order draft not found"));

        OffsetDateTime now = OffsetDateTime.now(clock);
        String reason = req.reason() != null ? req.reason() : "Merchant field correction";

        recordMapDiffs(ctx, draftId, "customer", draft.getCustomerData(), req.customer(), reason, now);
        recordMapDiffs(ctx, draftId, "shippingAddress", draft.getShippingAddressData(), req.shippingAddress(), reason, now);
        recordMapDiffs(ctx, draftId, "financial", draft.getFinancialData(), req.financial(), reason, now);
        if (req.items() != null) {
            historyRepository.save(new DraftFieldCorrectionHistory(
                    UUID.randomUUID(), ctx.merchantId(), draftId, "items",
                    String.valueOf(draft.getItemsData()), String.valueOf(req.items()),
                    "CORRECTION", ctx.userId(), reason, now));
        }

        UpdateOrderDraftRequest updateReq = new UpdateOrderDraftRequest(
                req.customer(),
                req.shippingAddress(),
                null,
                req.items(),
                req.financial(),
                req.merchantNotes(),
                req.customerInstructions());

        OrderDraftDetailDto updated = orderDraftService.updateDraft(draftId, updateReq, clientIp);
        validateDraft(draftId);
        return updated;
    }

    @Transactional
    public DraftApprovalResponseDto approveDraftWithHistory(UUID draftId, DraftDecisionRequest req, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        DraftApprovalResponseDto resp = orderDraftService.approveDraft(draftId, req, clientIp);
        historyRepository.save(new DraftFieldCorrectionHistory(
                UUID.randomUUID(), ctx.merchantId(), draftId, "*",
                "REVIEW_REQUIRED", "APPROVED -> " + resp.createdOrder().order().orderNumber(),
                "APPROVAL", ctx.userId(),
                req != null && req.reviewNote() != null ? req.reviewNote() : "Merchant approved draft",
                OffsetDateTime.now(clock)));
        return resp;
    }

    @Transactional
    public OrderDraftDetailDto rejectDraftWithHistory(UUID draftId, DraftDecisionRequest req, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OrderDraftDetailDto resp = orderDraftService.rejectDraft(draftId, req, clientIp);
        historyRepository.save(new DraftFieldCorrectionHistory(
                UUID.randomUUID(), ctx.merchantId(), draftId, "*",
                "REVIEW_REQUIRED", "REJECTED",
                "REJECTION", ctx.userId(),
                req != null && req.reviewNote() != null ? req.reviewNote() : "Merchant rejected draft",
                OffsetDateTime.now(clock)));
        return resp;
    }

    @Transactional
    public OrderDraftDetailDto requestClarification(UUID draftId, ClarificationRequest req, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OrderDraft draft = orderDraftRepository.findByIdAndMerchantId(draftId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Order draft not found"));

        String fields = req != null && req.missingFields() != null ? String.join(", ", req.missingFields()) : "unspecified";
        String msg = req != null && req.message() != null ? req.message() : "Merchant requested clarification for: " + fields;
        draft.setReviewNote(msg);
        OrderDraft saved = orderDraftRepository.save(draft);

        historyRepository.save(new DraftFieldCorrectionHistory(
                UUID.randomUUID(), ctx.merchantId(), draftId, fields,
                null, msg, "CLARIFICATION_REQUEST", ctx.userId(), msg, OffsetDateTime.now(clock)));

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(), ctx.userId(), "ORDER_DRAFT_CLARIFICATION_REQUESTED",
                "ORDER_DRAFT", draftId.toString(), msg, clientIp));

        return orderDraftService.toDetailDto(saved);
    }

    @Transactional(readOnly = true)
    public List<DraftCorrectionHistoryDto> getHistory(UUID draftId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        orderDraftRepository.findByIdAndMerchantId(draftId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Order draft not found"));
        return historyRepository.findByMerchantIdAndDraftIdOrderByCreatedAtDesc(ctx.merchantId(), draftId)
                .stream()
                .map(h -> new DraftCorrectionHistoryDto(
                        h.getId(), h.getFieldPath(), h.getPreviousValue(), h.getNewValue(),
                        h.getActionType(), h.getActorUserId(), h.getReason(), h.getCreatedAt()))
                .toList();
    }

    private void recordMapDiffs(
            TenantContext ctx,
            UUID draftId,
            String prefix,
            Map<String, Object> oldMap,
            Map<String, Object> newMap,
            String reason,
            OffsetDateTime now) {
        if (newMap == null) {
            return;
        }
        Map<String, Object> safeOld = oldMap != null ? oldMap : Map.of();
        newMap.forEach((k, v) -> {
            Object prev = safeOld.get(k);
            if (!Objects.equals(prev, v)) {
                historyRepository.save(new DraftFieldCorrectionHistory(
                        UUID.randomUUID(),
                        ctx.merchantId(),
                        draftId,
                        prefix + "." + k,
                        prev != null ? String.valueOf(prev) : null,
                        v != null ? String.valueOf(v) : null,
                        "CORRECTION",
                        ctx.userId(),
                        reason,
                        now));
            }
        });
    }

    private Double extractAiConfidence(OrderDraft draft) {
        if (draft.getFieldProvenance() == null) {
            return null;
        }
        Object overall = draft.getFieldProvenance().get("overallConfidence");
        if (overall instanceof Number n) {
            return n.doubleValue();
        }
        return null;
    }
}
