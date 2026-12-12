package com.ordexa.ai.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.ai.client.QwenAiClient;
import com.ordexa.ai.config.AiProperties;
import com.ordexa.ai.dto.AiDtos.AiAnalysisDetailDto;
import com.ordexa.ai.dto.AiDtos.AiAnalyzeRequestDto;
import com.ordexa.ai.dto.AiDtos.AiHealthDto;
import com.ordexa.ai.dto.AiDtos.AiInferencePayloadDto;
import com.ordexa.ai.dto.AiDtos.AiIntentRecordDto;
import com.ordexa.ai.dto.AiDtos.AiValidationReportDto;
import com.ordexa.ai.dto.AiDtos.AnalyzeConversationRequest;
import com.ordexa.ai.dto.AiDtos.BusinessContextDto;
import com.ordexa.ai.dto.AiDtos.ReconstructedMessageDto;
import com.ordexa.ai.dto.AiDtos.ReviewAiAnalysisRequest;
import com.ordexa.ai.entity.AiAnalysisStatus;
import com.ordexa.ai.entity.AiConversationAnalysis;
import com.ordexa.ai.entity.AiReviewStatus;
import com.ordexa.ai.repository.AiConversationAnalysisRepository;
import com.ordexa.ai.repository.AiDetectedIntentRepository;
import com.ordexa.auth.entity.AuditLog;
import com.ordexa.auth.token.AuditLogRepository;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.intake.dto.IntakeDtos.UpdateOrderDraftRequest;
import com.ordexa.intake.entity.OrderDraft;
import com.ordexa.intake.entity.WhatsAppConversation;
import com.ordexa.intake.entity.WhatsAppConversationScreenshot;
import com.ordexa.intake.repository.OrderDraftRepository;
import com.ordexa.intake.repository.WhatsAppConversationRepository;
import com.ordexa.intake.repository.WhatsAppConversationScreenshotRepository;
import com.ordexa.intake.service.OrderDraftService;
import com.ordexa.intake.storage.IntakeObjectStorageService;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AiProcessingOrchestrator {

    private final AiProperties aiProperties;
    private final QwenAiClient qwenAiClient;
    private final ConversationReconstructionService reconstructionService;
    private final ConversationContextBuilder contextBuilder;
    private final AiInferenceService inferenceService;
    private final IntentLifecycleService intentLifecycleService;
    private final AiConversationAnalysisRepository analysisRepository;
    private final AiDetectedIntentRepository intentRepository;
    private final WhatsAppConversationRepository conversationRepository;
    private final WhatsAppConversationScreenshotRepository screenshotRepository;
    private final OrderDraftRepository orderDraftRepository;
    private final OrderDraftService orderDraftService;
    private final IntakeObjectStorageService storageService;
    private final AuditLogRepository auditLogRepository;
    private final ObjectMapper objectMapper;
    private final Clock clock;

    public AiProcessingOrchestrator(
            AiProperties aiProperties,
            QwenAiClient qwenAiClient,
            ConversationReconstructionService reconstructionService,
            ConversationContextBuilder contextBuilder,
            AiInferenceService inferenceService,
            IntentLifecycleService intentLifecycleService,
            AiConversationAnalysisRepository analysisRepository,
            AiDetectedIntentRepository intentRepository,
            WhatsAppConversationRepository conversationRepository,
            WhatsAppConversationScreenshotRepository screenshotRepository,
            OrderDraftRepository orderDraftRepository,
            OrderDraftService orderDraftService,
            IntakeObjectStorageService storageService,
            AuditLogRepository auditLogRepository,
            ObjectMapper objectMapper,
            Clock clock) {
        this.aiProperties = aiProperties;
        this.qwenAiClient = qwenAiClient;
        this.reconstructionService = reconstructionService;
        this.contextBuilder = contextBuilder;
        this.inferenceService = inferenceService;
        this.intentLifecycleService = intentLifecycleService;
        this.analysisRepository = analysisRepository;
        this.intentRepository = intentRepository;
        this.conversationRepository = conversationRepository;
        this.screenshotRepository = screenshotRepository;
        this.orderDraftRepository = orderDraftRepository;
        this.orderDraftService = orderDraftService;
        this.storageService = storageService;
        this.auditLogRepository = auditLogRepository;
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    public AiAnalysisDetailDto analyzeConversation(
            UUID conversationId,
            AnalyzeConversationRequest request,
            String clientIp) {

        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        WhatsAppConversation conv = conversationRepository.findByIdAndMerchantId(conversationId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Conversation not found in active merchant workspace"));

        List<ReconstructedMessageDto> messages = (request != null && request.textMessages() != null && !request.textMessages().isEmpty())
                ? reconstructionService.reconstructFromTextLines(request.textMessages())
                : reconstructionService.reconstructFromConversationScreenshots(ctx.merchantId(), conversationId);

        if (messages.isEmpty()) {
            throw new OrdexaException(
                    "No OCR text regions or text export messages found for conversation " + conversationId,
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.BAD_REQUEST);
        }

        String sourceType = (request != null && request.sourceType() != null && !request.sourceType().isBlank())
                ? request.sourceType().trim().toUpperCase()
                : "WHATSAPP_SCREENSHOT";

        String contentHash = computeContentSha256(conversationId, sourceType, messages);
        String idempotencyKey = "AI:" + ctx.merchantId() + ":" + conversationId + ":" + contentHash;

        boolean force = request != null && Boolean.TRUE.equals(request.forceReanalyze());
        if (!force) {
            Optional<AiConversationAnalysis> existingOpt = analysisRepository.findByIdempotencyKey(idempotencyKey);
            if (existingOpt.isPresent() && existingOpt.get().getProcessingStatus() == AiAnalysisStatus.COMPLETED) {
                return toDetailDto(existingOpt.get(), true);
            }
        } else {
            idempotencyKey = idempotencyKey + ":" + UUID.randomUUID().toString().substring(0, 8);
        }

        BusinessContextDto context = contextBuilder.buildContext(
                ctx.merchantId(),
                conv.getCustomerHintPhone(),
                messages);

        List<String> base64Images = List.of();
        boolean attachImages = request != null && request.includeImages() != null
                ? request.includeImages()
                : aiProperties.isIncludeScreenshotImages();
        if (attachImages) {
            base64Images = loadScreenshotBase64(ctx.merchantId(), conversationId);
        }

        List<Map<String, Object>> msgMaps = objectMapper.convertValue(messages, new TypeReference<>() {
        });
        Map<String, Object> ctxMap = objectMapper.convertValue(context, new TypeReference<>() {
        });

        AiConversationAnalysis initial = new AiConversationAnalysis(
                UUID.randomUUID(),
                ctx.merchantId(),
                conversationId,
                sourceType,
                idempotencyKey,
                AiAnalysisStatus.QUEUED,
                msgMaps,
                ctxMap);
        initial = inferenceService.saveInitial(initial);

        AiAnalyzeRequestDto reqDto = new AiAnalyzeRequestDto(
                conversationId.toString(),
                sourceType,
                conv.getConversationLabel(),
                conv.getCustomerHintName(),
                conv.getCustomerHintPhone(),
                messages,
                context,
                base64Images);

        AiConversationAnalysis completed = inferenceService.executeInferenceWithRetries(
                initial.getId(), ctx.merchantId(), reqDto);

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "AI_CONVERSATION_ANALYZED",
                "AI_CONVERSATION_ANALYSIS",
                completed.getId().toString(),
                "AI analysis status=" + completed.getProcessingStatus() + " for conversation " + conversationId,
                clientIp));

        return toDetailDto(completed, false);
    }

    @Transactional(readOnly = true)
    public AiAnalysisDetailDto getLatestConversationAnalysis(UUID conversationId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        conversationRepository.findByIdAndMerchantId(conversationId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Conversation not found in active merchant workspace"));

        AiConversationAnalysis latest = analysisRepository
                .findFirstByMerchantIdAndConversationIdOrderByCreatedAtDesc(ctx.merchantId(), conversationId)
                .orElseThrow(() -> new ResourceNotFoundException("No AI analysis recorded for this conversation yet"));

        return toDetailDto(latest, false);
    }

    @Transactional
    public AiAnalysisDetailDto reviewAnalysis(
            UUID analysisId,
            ReviewAiAnalysisRequest request,
            String clientIp) {

        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        AiConversationAnalysis analysis = analysisRepository.findByIdAndMerchantId(analysisId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("AI analysis not found"));

        if (request == null || request.reviewStatus() == null) {
            throw new OrdexaException("reviewStatus is required", ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }

        analysis.setReviewStatus(request.reviewStatus());
        analysis.setReviewedByUserId(ctx.userId());
        analysis.setReviewNote(request.reviewNote());
        analysis.setReviewedAt(OffsetDateTime.now(clock));
        AiConversationAnalysis saved = analysisRepository.save(analysis);

        // Optionally synchronize merchant-verified AI extraction into linked OrderDraft (never directly into Order!)
        if (Boolean.TRUE.equals(request.syncToOrderDraft())
                && saved.getConversationId() != null
                && (request.reviewStatus() == AiReviewStatus.APPROVED
                        || request.reviewStatus() == AiReviewStatus.PARTIALLY_CORRECTED)) {
            syncAnalysisIntoDraft(saved, request, clientIp);
        }

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "AI_ANALYSIS_REVIEWED",
                "AI_CONVERSATION_ANALYSIS",
                saved.getId().toString(),
                "Merchant reviewed AI analysis -> " + saved.getReviewStatus(),
                clientIp));

        return toDetailDto(saved, false);
    }

    public AiHealthDto checkHealth() {
        return qwenAiClient.checkHealth();
    }

    private void syncAnalysisIntoDraft(
            AiConversationAnalysis analysis,
            ReviewAiAnalysisRequest reviewReq,
            String clientIp) {

        Optional<OrderDraft> draftOpt = orderDraftRepository.findByConversationIdAndMerchantId(
                analysis.getConversationId(), analysis.getMerchantId());
        if (draftOpt.isEmpty()) return;

        OrderDraft draft = draftOpt.get();
        AiInferencePayloadDto ext = analysis.getStructuredExtraction() != null
                ? objectMapper.convertValue(analysis.getStructuredExtraction(), AiInferencePayloadDto.class)
                : null;

        Map<String, Object> custMap = new LinkedHashMap<>();
        if (reviewReq.correctedCustomerData() != null) {
            custMap.putAll(reviewReq.correctedCustomerData());
        } else if (ext != null && ext.customer() != null) {
            if (ext.customer().name() != null) custMap.put("fullName", ext.customer().name());
            if (ext.customer().phone() != null) custMap.put("phone", ext.customer().phone());
            if (ext.customer().email() != null) custMap.put("email", ext.customer().email());
        }

        Map<String, Object> addrMap = new LinkedHashMap<>();
        if (reviewReq.correctedAddressData() != null) {
            addrMap.putAll(reviewReq.correctedAddressData());
        } else if (ext != null && ext.address() != null) {
            if (ext.address().houseNumber() != null) addrMap.put("houseFlatNumber", ext.address().houseNumber());
            String line1 = ext.address().street() != null ? ext.address().street() : ext.address().building();
            if (line1 != null) addrMap.put("addressLine1", line1);
            if (ext.address().locality() != null) addrMap.put("locality", ext.address().locality());
            if (ext.address().landmark() != null) addrMap.put("landmark", ext.address().landmark());
            if (ext.address().city() != null) addrMap.put("city", ext.address().city());
            if (ext.address().state() != null) addrMap.put("state", ext.address().state());
            if (ext.address().pinCode() != null) addrMap.put("pincode", ext.address().pinCode());
            if (ext.address().country() != null) addrMap.put("country", ext.address().country());
        }

        List<Map<String, Object>> itemsList = new ArrayList<>();
        if (reviewReq.correctedItemsData() != null) {
            itemsList.addAll(reviewReq.correctedItemsData());
        } else if (ext != null && ext.order() != null && ext.order().items() != null) {
            for (var item : ext.order().items()) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("productName", item.productName());
                m.put("quantity", item.quantity() != null ? item.quantity() : 1);
                m.put("size", item.size());
                m.put("color", item.colour());
                m.put("variant", item.variant());
                itemsList.add(m);
            }
        }

        Map<String, Object> finMap = new LinkedHashMap<>();
        if (reviewReq.correctedPaymentMode() != null && !reviewReq.correctedPaymentMode().isBlank()) {
            finMap.put("paymentMode", reviewReq.correctedPaymentMode());
        } else if (ext != null && ext.order() != null && ext.order().paymentPreference() != null) {
            finMap.put("paymentMode", ext.order().paymentPreference());
        }

        orderDraftService.updateDraft(
                draft.getId(),
                new UpdateOrderDraftRequest(
                        custMap.isEmpty() ? null : custMap,
                        addrMap.isEmpty() ? null : addrMap,
                        null,
                        itemsList.isEmpty() ? null : itemsList,
                        finMap.isEmpty() ? null : finMap,
                        null,
                        ext != null && ext.order() != null ? ext.order().customerInstructions() : null),
                clientIp);
    }

    private AiAnalysisDetailDto toDetailDto(AiConversationAnalysis a, boolean duplicateReused) {
        List<ReconstructedMessageDto> msgs = objectMapper.convertValue(
                a.getReconstructedMessages(), new TypeReference<>() {
                });
        BusinessContextDto ctx = a.getContextSummary() != null
                ? objectMapper.convertValue(a.getContextSummary(), BusinessContextDto.class)
                : null;
        AiInferencePayloadDto extraction = a.getStructuredExtraction() != null
                ? objectMapper.convertValue(a.getStructuredExtraction(), AiInferencePayloadDto.class)
                : null;
        AiValidationReportDto valReport = a.getValidationResult() != null
                ? objectMapper.convertValue(a.getValidationResult(), AiValidationReportDto.class)
                : null;
        List<AiIntentRecordDto> intents = intentRepository
                .findByAnalysisIdAndMerchantIdOrderByCreatedAtAsc(a.getId(), a.getMerchantId())
                .stream()
                .map(intentLifecycleService::toDto)
                .toList();

        return new AiAnalysisDetailDto(
                a.getId(),
                a.getConversationId(),
                a.getSourceType(),
                a.getProcessingStatus(),
                a.getModelId(),
                a.getQuantizationMode(),
                a.getDeviceUsed(),
                a.getSchemaVersion(),
                duplicateReused,
                msgs,
                ctx,
                extraction,
                valReport,
                intents,
                a.getOverallConfidence(),
                a.isRequiresMerchantReview(),
                a.getReviewStatus(),
                a.getReviewNote(),
                a.getAttemptCount(),
                a.getLatencyMs(),
                a.getErrorCode(),
                a.getErrorMessage(),
                a.getCreatedAt(),
                a.getCompletedAt(),
                a.getReviewedAt());
    }

    private List<String> loadScreenshotBase64(UUID merchantId, UUID conversationId) {
        List<WhatsAppConversationScreenshot> shots = screenshotRepository
                .findByConversationIdAndMerchantIdOrderBySequenceIndexAsc(conversationId, merchantId);
        List<String> encoded = new ArrayList<>();
        for (WhatsAppConversationScreenshot shot : shots) {
            if (encoded.size() >= 4) break;
            try {
                byte[] bytes = storageService.readMerchantObjectBytes(merchantId, shot.getStorageObjectKey());
                encoded.add(Base64.getEncoder().encodeToString(bytes));
            } catch (Exception ignored) {
            }
        }
        return encoded;
    }

    private String computeContentSha256(
            UUID conversationId,
            String sourceType,
            List<ReconstructedMessageDto> messages) {
        try {
            StringBuilder sb = new StringBuilder();
            sb.append(conversationId).append('|').append(sourceType).append('|');
            for (ReconstructedMessageDto m : messages) {
                sb.append(m.sequence()).append(':').append(m.senderRole()).append(':').append(m.text()).append('\n');
            }
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(sb.toString().getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest).substring(0, 24);
        } catch (Exception ex) {
            return UUID.randomUUID().toString().substring(0, 16);
        }
    }
}
