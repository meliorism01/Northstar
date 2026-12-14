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
import com.ordexa.intake.validation.DraftCanonicalValidationService;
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
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AiProcessingOrchestrator {

    private static final Logger log = LoggerFactory.getLogger(AiProcessingOrchestrator.class);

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
    private final DraftCanonicalValidationService draftValidationService;
    private final OcrStructuredFieldExtractor ocrStructuredExtractor;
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
            DraftCanonicalValidationService draftValidationService,
            OcrStructuredFieldExtractor ocrStructuredExtractor,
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
        this.draftValidationService = draftValidationService;
        this.ocrStructuredExtractor = ocrStructuredExtractor;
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

    /**
     * Automatically invoked after WhatsApp screenshot upload: runs Qwen3-VL conversation
     * intelligence, merges AI + deterministic OCR structured fields into the staged OrderDraft
     * (never auto-approving into a canonical Order), and executes deterministic canonical validation.
     */
    public void analyzeAndAutoPopulateDraft(UUID conversationId, String clientIp) {
        if (conversationId == null) {
            return;
        }
        // Stage 1: Immediately populate deterministic OCR fields before Qwen starts so the draft is never DEV_STUB_NON_AI
        try {
            prePopulateDraftFromDeterministicOcr(conversationId, clientIp);
        } catch (Exception ex) {
            log.warn("[ordexa-ai] Deterministic OCR pre-population skipped for conversation {}: {}",
                    conversationId, ex.getMessage());
        }

        if (!aiProperties.isEnabled()) {
            return;
        }
        // Stage 2: Run Qwen3-VL conversation analysis and reconcile AI + OCR structured extraction
        try {
            AiAnalysisDetailDto detail = analyzeConversation(
                    conversationId,
                    new AnalyzeConversationRequest("WHATSAPP_SCREENSHOT", null, false, false),
                    clientIp);
            if (detail != null && detail.processingStatus() == AiAnalysisStatus.COMPLETED) {
                TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
                analysisRepository.findByIdAndMerchantId(detail.id(), ctx.merchantId())
                        .ifPresent(saved -> syncAnalysisIntoDraft(saved, null, clientIp));
            }
        } catch (Exception ex) {
            log.warn("[ordexa-ai] Auto-analysis skipped/failed for conversation {}: {}",
                    conversationId, ex.getMessage());
        }
    }

    private void prePopulateDraftFromDeterministicOcr(UUID conversationId, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        Optional<OrderDraft> draftOpt = orderDraftRepository.findByConversationIdAndMerchantId(
                conversationId, ctx.merchantId());
        if (draftOpt.isEmpty()) return;

        List<ReconstructedMessageDto> msgs = reconstructionService.reconstructFromConversationScreenshots(
                ctx.merchantId(), conversationId);
        if (msgs.isEmpty()) return;

        StringBuilder sb = new StringBuilder();
        for (ReconstructedMessageDto m : msgs) {
            if (m.text() != null && !m.text().isBlank()) {
                if (!sb.isEmpty()) sb.append("\n");
                sb.append(m.text().trim());
            }
        }
        String fullText = sb.toString();
        if (fullText.isBlank()) return;

        double avgConf = msgs.stream()
                .filter(m -> m.ocrConfidence() != null)
                .mapToDouble(ReconstructedMessageDto::ocrConfidence)
                .average()
                .orElse(0.90);

        String name = ocrStructuredExtractor.extractCustomerName(fullText);
        String phone = ocrStructuredExtractor.extractPhone(fullText);
        OcrStructuredFieldExtractor.ExtractedAddressParts addr = ocrStructuredExtractor.extractAddressParts(fullText);
        OcrStructuredFieldExtractor.ExtractedProductHint prod = ocrStructuredExtractor.extractProductHint(fullText);
        OcrStructuredFieldExtractor.ExtractedFinancials fins = ocrStructuredExtractor.extractFinancials(
                fullText, prod.quantity(), null, null);
        String payment = ocrStructuredExtractor.extractPaymentMode(fullText);

        Map<String, Object> custMap = new LinkedHashMap<>();
        if (name != null) custMap.put("fullName", name);
        if (phone != null) custMap.put("phone", phone);

        Map<String, Object> addrMap = new LinkedHashMap<>();
        if (addr.houseFlatNumber() != null) addrMap.put("houseFlatNumber", addr.houseFlatNumber());
        if (addr.addressLine1() != null) addrMap.put("addressLine1", addr.addressLine1());
        if (addr.locality() != null) addrMap.put("locality", addr.locality());
        if (addr.city() != null) addrMap.put("city", addr.city());
        if (addr.state() != null) addrMap.put("state", addr.state());
        if (addr.pincode() != null) addrMap.put("pincode", addr.pincode());
        addrMap.put("country", "IN");

        List<Map<String, Object>> itemsList = new ArrayList<>();
        if (prod.productName() != null) {
            int q = prod.quantity() != null ? prod.quantity() : 1;
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("productName", prod.productName());
            item.put("quantity", q);
            if (prod.packSize() != null) item.put("size", prod.packSize());
            if (fins.unitPrice() != null) {
                item.put("unitPrice", fins.unitPrice().toPlainString());
                item.put("totalLineAmount", fins.unitPrice().multiply(java.math.BigDecimal.valueOf(q)).toPlainString());
            }
            itemsList.add(item);
        }

        Map<String, Object> finMap = new LinkedHashMap<>();
        if (payment != null) finMap.put("paymentMode", payment);
        if (fins.subtotal() != null) finMap.put("subtotal", fins.subtotal().toPlainString());
        if (fins.totalAmount() != null) finMap.put("totalAmount", fins.totalAmount().toPlainString());

        OrderDraft draft = draftOpt.get();
        orderDraftService.updateDraft(
                draft.getId(),
                new UpdateOrderDraftRequest(
                        custMap.isEmpty() ? null : custMap,
                        addrMap.size() <= 1 ? null : addrMap,
                        null,
                        itemsList.isEmpty() ? null : itemsList,
                        finMap.isEmpty() ? null : finMap,
                        null,
                        null),
                clientIp);

        OrderDraft refreshed = orderDraftRepository.findByIdAndMerchantId(draft.getId(), ctx.merchantId())
                .orElse(draft);
        refreshed.setStubProvider(false);
        refreshed.setExtractionProviderInfo("PP-OCRv5 (Qwen3-VL analyzing…)");

        Map<String, Object> ocrMeta = Map.of("origin", "OCR_EXTRACTED", "source", "PP_OCRV5", "stub", false, "confidence", avgConf);
        Map<String, Object> prov = new LinkedHashMap<>();
        if (custMap.containsKey("fullName")) {
            prov.put("customer.fullName", ocrMeta);
            prov.put("customerName", ocrMeta);
        }
        if (custMap.containsKey("phone")) {
            prov.put("customer.phone", ocrMeta);
            prov.put("customerPhone", ocrMeta);
        }
        if (addrMap.size() > 1) {
            prov.put("shippingAddress", ocrMeta);
            if (addrMap.containsKey("addressLine1")) prov.put("addressLine1", ocrMeta);
            if (addrMap.containsKey("houseFlatNumber")) prov.put("houseFlatNumber", ocrMeta);
            if (addrMap.containsKey("locality")) prov.put("locality", ocrMeta);
            if (addrMap.containsKey("city")) prov.put("city", ocrMeta);
            if (addrMap.containsKey("state")) prov.put("state", ocrMeta);
            if (addrMap.containsKey("pincode")) prov.put("pincode", ocrMeta);
        }
        if (!itemsList.isEmpty()) prov.put("items", ocrMeta);
        if (finMap.containsKey("paymentMode")) {
            prov.put("payment.paymentMode", ocrMeta);
            prov.put("paymentMode", ocrMeta);
        }
        if (finMap.containsKey("totalAmount")) prov.put("totalAmount", ocrMeta);
        refreshed.setFieldProvenance(prov);
        orderDraftRepository.save(refreshed);

        conversationRepository.findByIdAndMerchantId(conversationId, ctx.merchantId())
                .ifPresent(conv -> {
                    conv.setStubExtraction(false);
                    conv.setExtractionProviderId("PP-OCRv5");
                    conversationRepository.save(conv);
                });

        draftValidationService.validateDraft(refreshed.getId());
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

        // Reassemble full OCR transcript from persisted reconstructed messages for evidence verification
        StringBuilder transcriptBuilder = new StringBuilder();
        if (analysis.getReconstructedMessages() != null) {
            for (Map<String, Object> msg : analysis.getReconstructedMessages()) {
                Object txt = msg.get("text");
                if (txt != null && !txt.toString().isBlank()) {
                    if (!transcriptBuilder.isEmpty()) transcriptBuilder.append("\n");
                    transcriptBuilder.append(txt.toString().trim());
                }
            }
        }
        String fullTranscript = transcriptBuilder.toString();
        OcrStructuredFieldExtractor.ExtractedAddressParts ocrAddr = ocrStructuredExtractor.extractAddressParts(fullTranscript);
        String ocrPhone = ocrStructuredExtractor.extractPhone(fullTranscript);
        String ocrPayment = ocrStructuredExtractor.extractPaymentMode(fullTranscript);

        Map<String, Object> custMap = new LinkedHashMap<>();
        if (reviewReq != null && reviewReq.correctedCustomerData() != null) {
            custMap.putAll(reviewReq.correctedCustomerData());
        } else {
            if (ext != null && ext.customer() != null) {
                if (ext.customer().name() != null) custMap.put("fullName", ext.customer().name());
                if (ext.customer().phone() != null) custMap.put("phone", ext.customer().phone());
                if (ext.customer().email() != null) custMap.put("email", ext.customer().email());
            }
            if (!custMap.containsKey("phone") && ocrPhone != null) {
                custMap.put("phone", ocrPhone);
            }
        }

        Map<String, Object> addrMap = new LinkedHashMap<>();
        if (reviewReq != null && reviewReq.correctedAddressData() != null) {
            addrMap.putAll(reviewReq.correctedAddressData());
        } else {
            String houseFlat = ext != null && ext.address() != null ? ext.address().houseNumber() : null;
            if (houseFlat == null) houseFlat = ocrAddr.houseFlatNumber();
            if (houseFlat != null) addrMap.put("houseFlatNumber", houseFlat);

            String line1 = null;
            if (ext != null && ext.address() != null) {
                List<String> parts = new ArrayList<>();
                if (ext.address().houseNumber() != null) parts.add(ext.address().houseNumber());
                if (ext.address().building() != null) parts.add(ext.address().building());
                if (ext.address().street() != null) parts.add(ext.address().street());
                if (!parts.isEmpty()) line1 = String.join(", ", parts);
            }
            // Prefer stronger explicit OCR address line when AI omitted flat/building
            if (ocrAddr.addressLine1() != null && (line1 == null || ocrAddr.addressLine1().length() > line1.length())) {
                line1 = ocrAddr.addressLine1();
            }
            if (line1 != null) addrMap.put("addressLine1", line1);

            String city = ext != null && ext.address() != null && ext.address().city() != null
                    ? ext.address().city()
                    : ocrAddr.city();
            if (city != null) addrMap.put("city", city);

            String aiLocality = ext != null && ext.address() != null ? ext.address().locality() : null;
            String locality = (ocrAddr.locality() != null
                    && (aiLocality == null || (city != null && aiLocality.equalsIgnoreCase(city))))
                    ? ocrAddr.locality()
                    : (aiLocality != null ? aiLocality : ocrAddr.locality());
            if (locality != null) addrMap.put("locality", locality);

            // Only keep landmark if explicitly supported by OCR transcript (prevents prompt hallucinations)
            if (ext != null && ext.address() != null && ext.address().landmark() != null
                    && ocrStructuredExtractor.isSupportedByTranscript(ext.address().landmark(), fullTranscript)) {
                addrMap.put("landmark", ext.address().landmark());
            }

            // Prefer full state name from OCR over abbreviated state when available
            String state = ocrAddr.state() != null
                    ? ocrAddr.state()
                    : (ext != null && ext.address() != null ? ext.address().state() : null);
            if (state != null) addrMap.put("state", state);

            String pin = ext != null && ext.address() != null && ext.address().pinCode() != null
                    ? ext.address().pinCode()
                    : ocrAddr.pincode();
            if (pin != null) addrMap.put("pincode", pin);

            String country = ext != null && ext.address() != null && ext.address().country() != null
                    ? ext.address().country()
                    : "IN";
            addrMap.put("country", country);
        }

        List<Map<String, Object>> itemsList = new ArrayList<>();
        Integer primaryQty = null;
        String aiUnitPrice = null;
        if (reviewReq != null && reviewReq.correctedItemsData() != null) {
            itemsList.addAll(reviewReq.correctedItemsData());
        } else if (ext != null && ext.order() != null && ext.order().items() != null) {
            for (var item : ext.order().items()) {
                int qty = item.quantity() != null ? item.quantity() : 1;
                if (primaryQty == null) primaryQty = qty;
                if (aiUnitPrice == null && item.unitPrice() != null) aiUnitPrice = item.unitPrice();
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("productName", item.productName());
                m.put("quantity", qty);
                if (item.size() != null) m.put("size", item.size());
                if (item.colour() != null) m.put("color", item.colour());
                if (item.variant() != null) m.put("variant", item.variant());
                itemsList.add(m);
            }
        }

        String aiTotalRaw = ext != null && ext.order() != null ? ext.order().paymentAmount() : null;
        OcrStructuredFieldExtractor.ExtractedFinancials fins = ocrStructuredExtractor.extractFinancials(
                fullTranscript, primaryQty, aiUnitPrice, aiTotalRaw);

        // Attach reconciled unitPrice & totalLineAmount to single-item or first item when available
        if (!itemsList.isEmpty() && fins.unitPrice() != null && itemsList.get(0).get("unitPrice") == null) {
            itemsList.get(0).put("unitPrice", fins.unitPrice().toPlainString());
            int q0 = itemsList.get(0).get("quantity") instanceof Number n ? n.intValue() : 1;
            itemsList.get(0).put("totalLineAmount",
                    fins.unitPrice().multiply(java.math.BigDecimal.valueOf(q0)).toPlainString());
        }

        Map<String, Object> finMap = new LinkedHashMap<>();
        if (reviewReq != null && reviewReq.correctedPaymentMode() != null && !reviewReq.correctedPaymentMode().isBlank()) {
            finMap.put("paymentMode", reviewReq.correctedPaymentMode());
        } else if (ext != null && ext.order() != null && ext.order().paymentPreference() != null) {
            finMap.put("paymentMode", ext.order().paymentPreference());
        } else if (ocrPayment != null) {
            finMap.put("paymentMode", ocrPayment);
        }
        if (fins.subtotal() != null) {
            finMap.put("subtotal", fins.subtotal().toPlainString());
        }
        if (fins.totalAmount() != null) {
            finMap.put("totalAmount", fins.totalAmount().toPlainString());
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

        OrderDraft refreshed = orderDraftRepository.findByIdAndMerchantId(draft.getId(), analysis.getMerchantId())
                .orElse(draft);
        refreshed.setStubProvider(false);
        refreshed.setExtractionProviderInfo("PP-OCRv5 + Qwen3-VL (" + analysis.getModelId() + ")");

        Map<String, Object> prov = new LinkedHashMap<>();
        double custConf = ext != null && ext.customer() != null && ext.customer().confidence() > 0
                ? ext.customer().confidence() : 0.90;
        double addrConf = ext != null && ext.address() != null && ext.address().confidence() > 0
                ? ext.address().confidence() : 0.90;
        double orderConf = ext != null && ext.fieldConfidence() != null && ext.fieldConfidence().get("order") != null
                ? ext.fieldConfidence().get("order") : 0.88;
        if (!custMap.isEmpty()) {
            if (custMap.containsKey("fullName")) {
                Map<String, Object> m = Map.of("origin", "QWEN_EXTRACTED", "source", "QWEN3_VL", "stub", false, "confidence", custConf);
                prov.put("customer.fullName", m);
                prov.put("customerName", m);
            }
            if (custMap.containsKey("phone")) {
                Map<String, Object> m = Map.of("origin", "OCR_AND_QWEN_EXTRACTED", "source", "OCR_AND_QWEN3_VL", "stub", false, "confidence", custConf);
                prov.put("customer.phone", m);
                prov.put("customerPhone", m);
            }
            if (custMap.containsKey("email")) {
                Map<String, Object> m = Map.of("origin", "QWEN_EXTRACTED", "source", "QWEN3_VL", "stub", false, "confidence", custConf);
                prov.put("customer.email", m);
                prov.put("customerEmail", m);
            }
        }
        if (!addrMap.isEmpty()) {
            Map<String, Object> addrMeta = Map.of("origin", "OCR_AND_QWEN_EXTRACTED", "source", "OCR_AND_QWEN3_VL", "stub", false, "confidence", addrConf);
            prov.put("shippingAddress", addrMeta);
            if (addrMap.containsKey("addressLine1")) prov.put("addressLine1", addrMeta);
            if (addrMap.containsKey("houseFlatNumber")) prov.put("houseFlatNumber", addrMeta);
            if (addrMap.containsKey("locality")) prov.put("locality", addrMeta);
            if (addrMap.containsKey("city")) prov.put("city", Map.of("origin", "QWEN_EXTRACTED", "source", "QWEN3_VL", "stub", false, "confidence", addrConf));
            if (addrMap.containsKey("state")) prov.put("state", addrMeta);
            if (addrMap.containsKey("pincode")) prov.put("pincode", addrMeta);
        }
        if (!itemsList.isEmpty()) {
            prov.put("items", Map.of("origin", "QWEN_EXTRACTED", "source", "QWEN3_VL", "stub", false, "confidence", orderConf));
        }
        if (!finMap.isEmpty()) {
            if (finMap.containsKey("paymentMode")) {
                Map<String, Object> pm = Map.of("origin", "QWEN_EXTRACTED", "source", "QWEN3_VL", "stub", false, "confidence", orderConf);
                prov.put("payment.paymentMode", pm);
                prov.put("paymentMode", pm);
            }
            if (finMap.containsKey("totalAmount")) {
                prov.put("totalAmount", Map.of("origin", "OCR_AND_QWEN_EXTRACTED", "source", "OCR_AND_QWEN3_VL", "stub", false, "confidence", orderConf));
            }
        }
        refreshed.setFieldProvenance(prov);
        orderDraftRepository.save(refreshed);

        conversationRepository.findByIdAndMerchantId(analysis.getConversationId(), analysis.getMerchantId())
                .ifPresent(conv -> {
                    conv.setStubExtraction(false);
                    conv.setExtractionProviderId("PP-OCRv5 + Qwen3-VL");
                    conversationRepository.save(conv);
                });

        // Automatically run deterministic Canonical Data Validation on the populated draft
        try {
            draftValidationService.validateDraft(refreshed.getId());
        } catch (Exception ex) {
            log.warn("[ordexa-ai] Post-sync canonical validation warning for draft {}: {}",
                    refreshed.getId(), ex.getMessage());
        }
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
