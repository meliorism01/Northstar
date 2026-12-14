package com.ordexa.intake.service;

import com.ordexa.auth.entity.AuditLog;
import com.ordexa.auth.token.AuditLogRepository;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.common.response.PagedResponse;
import com.ordexa.common.validation.PaginationValidator;
import com.ordexa.intake.ai.ConversationExtractionProvider;
import com.ordexa.intake.ai.ConversationExtractionProvider.ConversationExtractionInput;
import com.ordexa.intake.ai.ConversationExtractionProvider.ConversationExtractionResult;
import com.ordexa.intake.ai.ConversationExtractionProvider.ExtractedConversationMessage;
import com.ordexa.intake.ai.IntentClassificationProvider;
import com.ordexa.intake.ai.IntentClassificationProvider.IntentClassificationInput;
import com.ordexa.intake.ai.IntentClassificationProvider.IntentClassificationResult;
import com.ordexa.intake.ai.OcrProvider;
import com.ordexa.intake.ai.OcrProvider.OcrExtractionResult;
import com.ordexa.intake.ai.OcrProvider.OcrScreenshotInput;
import com.ordexa.intake.ai.OrderExtractionProvider;
import com.ordexa.intake.ai.OrderExtractionProvider.FieldProvenanceMetadata;
import com.ordexa.intake.ai.OrderExtractionProvider.OrderExtractionInput;
import com.ordexa.intake.ai.OrderExtractionProvider.StructuredOrderExtractionResult;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.config.IntakeProperties;
import com.ordexa.intake.dto.IntakeDtos.OrderDraftDetailDto;
import com.ordexa.intake.dto.IntakeDtos.WhatsAppConversationDetailDto;
import com.ordexa.intake.dto.IntakeDtos.WhatsAppConversationSummaryDto;
import com.ordexa.intake.dto.IntakeDtos.WhatsAppMessageDto;
import com.ordexa.intake.dto.IntakeDtos.WhatsAppScreenshotDto;
import com.ordexa.intake.entity.ImportJob;
import com.ordexa.intake.entity.OrderDraft;
import com.ordexa.intake.entity.WhatsAppConversation;
import com.ordexa.intake.entity.WhatsAppConversationMessage;
import com.ordexa.intake.entity.WhatsAppConversationScreenshot;
import com.ordexa.intake.model.IntakeEnums.DraftLifecycleStatus;
import com.ordexa.intake.model.IntakeEnums.ImportJobStatus;
import com.ordexa.intake.normalization.OrderNormalizationService;
import com.ordexa.intake.repository.ImportJobRepository;
import com.ordexa.intake.repository.OrderDraftRepository;
import com.ordexa.intake.repository.WhatsAppConversationMessageRepository;
import com.ordexa.intake.repository.WhatsAppConversationRepository;
import com.ordexa.intake.repository.WhatsAppConversationScreenshotRepository;
import com.ordexa.intake.storage.IntakeObjectStorageService;
import com.ordexa.intake.storage.IntakeObjectStorageService.StoredObject;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import java.io.IOException;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

@Service
public class WhatsAppScreenshotIntakeService {

    private static final Set<String> ALLOWED_MIME_TYPES = Set.of(
            "image/png",
            "image/jpeg",
            "image/jpg",
            "image/webp"
    );

    private final IntakeProperties intakeProperties;
    private final IntakeObjectStorageService storageService;
    private final WhatsAppConversationRepository conversationRepository;
    private final WhatsAppConversationScreenshotRepository screenshotRepository;
    private final WhatsAppConversationMessageRepository messageRepository;
    private final OrderDraftRepository orderDraftRepository;
    private final ImportJobRepository importJobRepository;
    private final OcrProvider ocrProvider;
    private final ConversationExtractionProvider conversationExtractionProvider;
    private final IntentClassificationProvider intentClassificationProvider;
    private final OrderExtractionProvider orderExtractionProvider;
    private final OrderNormalizationService normalizationService;
    private final OrderDraftService orderDraftService;
    private final AuditLogRepository auditLogRepository;
    private final Clock clock;

    public WhatsAppScreenshotIntakeService(
            IntakeProperties intakeProperties,
            IntakeObjectStorageService storageService,
            WhatsAppConversationRepository conversationRepository,
            WhatsAppConversationScreenshotRepository screenshotRepository,
            WhatsAppConversationMessageRepository messageRepository,
            OrderDraftRepository orderDraftRepository,
            ImportJobRepository importJobRepository,
            OcrProvider ocrProvider,
            ConversationExtractionProvider conversationExtractionProvider,
            IntentClassificationProvider intentClassificationProvider,
            OrderExtractionProvider orderExtractionProvider,
            OrderNormalizationService normalizationService,
            OrderDraftService orderDraftService,
            AuditLogRepository auditLogRepository,
            Clock clock) {
        this.intakeProperties = intakeProperties;
        this.storageService = storageService;
        this.conversationRepository = conversationRepository;
        this.screenshotRepository = screenshotRepository;
        this.messageRepository = messageRepository;
        this.orderDraftRepository = orderDraftRepository;
        this.importJobRepository = importJobRepository;
        this.ocrProvider = ocrProvider;
        this.conversationExtractionProvider = conversationExtractionProvider;
        this.intentClassificationProvider = intentClassificationProvider;
        this.orderExtractionProvider = orderExtractionProvider;
        this.normalizationService = normalizationService;
        this.orderDraftService = orderDraftService;
        this.auditLogRepository = auditLogRepository;
        this.clock = clock;
    }

    public record SignedScreenshotBytes(
            byte[] bytes,
            String mimeType,
            String filename
    ) {
    }

    @Transactional
    public WhatsAppConversationDetailDto uploadConversationScreenshots(
            List<MultipartFile> files,
            UUID existingConversationId,
            String conversationLabel,
            String customerHintName,
            String customerHintPhone,
            String clientIp) {

        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        if (files == null || files.isEmpty()) {
            throw new OrdexaException(
                    "At least one WhatsApp screenshot (PNG, JPG, JPEG, or WEBP) is required",
                    ErrorCode.INVALID_FILE_UPLOAD,
                    HttpStatus.BAD_REQUEST);
        }
        if (files.size() > 15) {
            throw new OrdexaException(
                    "A single batch upload supports up to 15 screenshots per conversation",
                    ErrorCode.INVALID_FILE_UPLOAD,
                    HttpStatus.BAD_REQUEST);
        }

        OffsetDateTime now = OffsetDateTime.now(clock);
        ImportJob job = new ImportJob(
                UUID.randomUUID(),
                ctx.merchantId(),
                OrderSource.WHATSAPP_SCREENSHOT,
                null,
                "WA:" + ctx.merchantId() + ":" + UUID.randomUUID(),
                conversationLabel != null && !conversationLabel.isBlank() ? conversationLabel : "WhatsApp Batch (" + files.size() + " screenshots)",
                null,
                null,
                ImportJobStatus.PROCESSING,
                ctx.userId());
        job.setTotalRecords(files.size());
        job.setStartedAt(now);
        job.setAttemptCount(1);
        job = importJobRepository.save(job);

        WhatsAppConversation conversation;
        if (existingConversationId != null) {
            conversation = conversationRepository.findByIdAndMerchantId(existingConversationId, ctx.merchantId())
                    .orElseThrow(() -> new ResourceNotFoundException("WhatsApp conversation not found"));
            if (conversation.getProcessingStatus() == DraftLifecycleStatus.APPROVED) {
                throw new OrdexaException(
                        "Cannot append screenshots to an already approved WhatsApp conversation",
                        ErrorCode.DRAFT_APPROVAL_INVALID,
                        HttpStatus.CONFLICT);
            }
        } else {
            WhatsAppConversation reusableStub = findReusableUnpopulatedStubConversation(ctx.merchantId(), files);
            if (reusableStub != null) {
                conversation = reusableStub;
            } else {
                String label = (conversationLabel != null && !conversationLabel.isBlank())
                        ? conversationLabel.trim()
                        : "WhatsApp Chat — " + now.toLocalDate();
                conversation = new WhatsAppConversation(
                        UUID.randomUUID(),
                        ctx.merchantId(),
                        job.getId(),
                        label,
                        blankToNull(customerHintName),
                        blankToNull(customerHintPhone),
                        DraftLifecycleStatus.UPLOADED,
                        ctx.userId());
                conversation = conversationRepository.save(conversation);
            }
        }

        int currentSeq = screenshotRepository.countByConversationIdAndMerchantId(conversation.getId(), ctx.merchantId());
        int storedNewCount = 0;
        int duplicateSkipped = 0;

        for (MultipartFile mf : files) {
            ValidatedImage validated = validateScreenshotFile(mf);
            if (screenshotRepository.existsByMerchantIdAndConversationIdAndSha256Checksum(
                    ctx.merchantId(), conversation.getId(), validated.sha256Hex())) {
                duplicateSkipped++;
                continue;
            }

            currentSeq++;
            UUID screenshotId = UUID.randomUUID();
            String objectRelName = conversation.getId() + "/seq_" + currentSeq + "_" + screenshotId + "." + validated.extension();
            StoredObject stored = storageService.putMerchantObject(
                    ctx.merchantId(),
                    "whatsapp-screenshots",
                    objectRelName,
                    validated.mimeType(),
                    validated.bytes());

            WhatsAppConversationScreenshot entity = new WhatsAppConversationScreenshot(
                    screenshotId,
                    ctx.merchantId(),
                    conversation.getId(),
                    currentSeq,
                    validated.originalFilename(),
                    validated.mimeType(),
                    stored.sizeBytes(),
                    stored.sha256Hex(),
                    stored.bucket(),
                    stored.objectKey(),
                    DraftLifecycleStatus.UPLOADED);
            screenshotRepository.save(entity);
            storedNewCount++;
        }

        if (storedNewCount == 0 && duplicateSkipped > 0 && currentSeq == duplicateSkipped && !conversation.isStubExtraction()) {
            throw new OrdexaException(
                    "All uploaded screenshots are exact duplicates of existing images in this conversation",
                    ErrorCode.INVALID_FILE_UPLOAD,
                    HttpStatus.CONFLICT);
        }

        // Lifecycle transitions: UPLOADED -> QUEUED -> PROCESSING -> EXTRACTION_PENDING -> REVIEW_REQUIRED
        conversation.setProcessingStatus(DraftLifecycleStatus.QUEUED);
        conversation.setScreenshotCount(currentSeq);
        conversationRepository.save(conversation);

        OrderDraft draft = runExtractionPipelineForConversation(ctx.merchantId(), conversation, job.getId());

        job.setSuccessfulRecords(storedNewCount);
        job.setDuplicateRecords(duplicateSkipped);
        job.setDraftRecords(1);
        job.setStatus(ImportJobStatus.COMPLETED);
        job.setCompletedAt(OffsetDateTime.now(clock));
        importJobRepository.save(job);

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "WHATSAPP_SCREENSHOTS_UPLOADED",
                "WHATSAPP_CONVERSATION",
                conversation.getId().toString(),
                "Uploaded " + storedNewCount + " screenshot(s) (duplicates skipped: " + duplicateSkipped + ") and staged draft " + draft.getId(),
                clientIp));

        return buildConversationDetail(ctx.merchantId(), conversation);
    }

    private WhatsAppConversation findReusableUnpopulatedStubConversation(UUID merchantId, List<MultipartFile> files) {
        if (files == null || files.size() != 1) return null;
        try {
            ValidatedImage img = validateScreenshotFile(files.get(0));
            List<WhatsAppConversationScreenshot> priorShots = screenshotRepository
                    .findByMerchantIdAndSha256Checksum(merchantId, img.sha256Hex());
            for (WhatsAppConversationScreenshot s : priorShots) {
                java.util.Optional<WhatsAppConversation> convOpt = conversationRepository
                        .findByIdAndMerchantId(s.getConversationId(), merchantId);
                if (convOpt.isPresent()) {
                    WhatsAppConversation c = convOpt.get();
                    if (c.isStubExtraction() && c.getProcessingStatus() == DraftLifecycleStatus.REVIEW_REQUIRED) {
                        return c;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    @Transactional(readOnly = true)
    public PagedResponse<WhatsAppConversationSummaryDto> listConversations(int page, int size) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        PaginationValidator.validate(page, size);
        Page<WhatsAppConversation> p = conversationRepository.findByMerchantIdOrderByCreatedAtDesc(
                ctx.merchantId(), PageRequest.of(page, size));
        List<WhatsAppConversationSummaryDto> items = p.getContent().stream()
                .map(c -> toConversationSummary(ctx.merchantId(), c))
                .toList();
        return new PagedResponse<>(
                items,
                p.getNumber(),
                p.getSize(),
                p.getTotalElements(),
                p.getTotalPages(),
                p.hasNext());
    }

    @Transactional(readOnly = true)
    public WhatsAppConversationDetailDto getConversation(UUID conversationId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        WhatsAppConversation conv = conversationRepository.findByIdAndMerchantId(conversationId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("WhatsApp conversation not found"));
        return buildConversationDetail(ctx.merchantId(), conv);
    }

    @Transactional(readOnly = true)
    public SignedScreenshotBytes readSignedScreenshotContent(
            UUID screenshotId,
            UUID merchantId,
            long expiresEpochSeconds,
            String signatureToken) {
        if (!storageService.verifySignedAccessToken(merchantId, screenshotId, expiresEpochSeconds, signatureToken)) {
            throw new OrdexaException(
                    "Invalid or expired signed screenshot access URL",
                    ErrorCode.UNAUTHORIZED,
                    HttpStatus.FORBIDDEN);
        }
        WhatsAppConversationScreenshot shot = screenshotRepository.findByIdAndMerchantId(screenshotId, merchantId)
                .orElseThrow(() -> new ResourceNotFoundException("Screenshot not found"));
        byte[] bytes = storageService.readMerchantObjectBytes(merchantId, shot.getStorageObjectKey());
        return new SignedScreenshotBytes(bytes, shot.getMimeType(), shot.getOriginalFilename());
    }

    private OrderDraft runExtractionPipelineForConversation(
            UUID merchantId,
            WhatsAppConversation conversation,
            UUID importJobId) {

        conversation.setProcessingStatus(DraftLifecycleStatus.PROCESSING);
        conversationRepository.save(conversation);

        List<WhatsAppConversationScreenshot> screenshots = screenshotRepository
                .findByConversationIdAndMerchantIdOrderBySequenceIndexAsc(conversation.getId(), merchantId);

        List<OcrExtractionResult> ocrResults = new ArrayList<>();
        List<UUID> screenshotIds = new ArrayList<>();
        for (WhatsAppConversationScreenshot s : screenshots) {
            screenshotIds.add(s.getId());
            s.setProcessingStatus(DraftLifecycleStatus.PROCESSING);
            OcrExtractionResult ocr = ocrProvider.extractText(new OcrScreenshotInput(
                    merchantId,
                    conversation.getId(),
                    s.getId(),
                    s.getSequenceIndex(),
                    s.getStorageBucket(),
                    s.getStorageObjectKey(),
                    s.getOriginalFilename(),
                    s.getMimeType(),
                    s.getFileSizeBytes()));
            ocrResults.add(ocr);

            Map<String, Object> ocrSummary = new LinkedHashMap<>();
            ocrSummary.put("schemaVersion", ocr.schemaVersion());
            ocrSummary.put("providerId", ocr.providerId());
            ocrSummary.put("stubImplementation", ocr.stubImplementation());
            ocrSummary.put("overallConfidence", ocr.overallConfidence());
            ocrSummary.put("blockCount", ocr.textBlocks() != null ? ocr.textBlocks().size() : 0);
            s.setOcrResult(ocrSummary);
            s.setProcessingStatus(DraftLifecycleStatus.REVIEW_REQUIRED);
            screenshotRepository.save(s);
        }

        conversation.setProcessingStatus(DraftLifecycleStatus.EXTRACTION_PENDING);
        ConversationExtractionResult convResult = conversationExtractionProvider.extractConversation(
                new ConversationExtractionInput(
                        merchantId,
                        conversation.getId(),
                        conversation.getConversationLabel(),
                        conversation.getCustomerHintName(),
                        conversation.getCustomerHintPhone(),
                        screenshotIds,
                        ocrResults));

        List<String> messageTexts = convResult.messages().stream()
                .map(ExtractedConversationMessage::messageText)
                .toList();
        IntentClassificationResult intentResult = intentClassificationProvider.classifyIntent(
                new IntentClassificationInput(
                        merchantId,
                        conversation.getId(),
                        messageTexts,
                        Map.of("screenshotCount", screenshots.size())));

        // Refresh persisted conversation message sequence
        messageRepository.deleteByConversationIdAndMerchantId(conversation.getId(), merchantId);
        for (ExtractedConversationMessage msg : convResult.messages()) {
            messageRepository.save(new WhatsAppConversationMessage(
                    merchantId,
                    conversation.getId(),
                    msg.screenshotId(),
                    msg.sequenceIndex(),
                    msg.senderRole(),
                    msg.messageText(),
                    msg.detectedIntent(),
                    BigDecimal.valueOf(msg.confidence()).setScale(4, RoundingMode.HALF_UP)));
        }

        StructuredOrderExtractionResult orderResult = orderExtractionProvider.extractStructuredOrder(
                new OrderExtractionInput(
                        merchantId,
                        conversation.getId(),
                        importJobId,
                        screenshotIds,
                        convResult,
                        intentResult));

        boolean isStub = ocrProvider.isDevelopmentStub()
                || conversationExtractionProvider.isDevelopmentStub()
                || orderExtractionProvider.isDevelopmentStub();

        conversation.setDetectedIntent(intentResult.primaryIntent());
        conversation.setIntentConfidence(BigDecimal.valueOf(intentResult.confidence()).setScale(4, RoundingMode.HALF_UP));
        conversation.setExtractionSchemaVersion(orderResult.schemaVersion());
        conversation.setExtractionProviderId(orderResult.providerId());
        conversation.setStubExtraction(isStub);
        conversation.setProcessingStatus(DraftLifecycleStatus.REVIEW_REQUIRED);
        conversationRepository.save(conversation);

        CanonicalOrderCandidate normalizedCandidate = normalizationService.normalize(orderResult.rawOrderCandidate());
        Map<String, Object> provenanceMap = toProvenanceMap(orderResult.fieldProvenance(), orderResult.validationWarnings());

        return orderDraftRepository.findByConversationIdAndMerchantId(conversation.getId(), merchantId)
                .orElseGet(() -> orderDraftService.createDraftFromCandidate(
                        merchantId,
                        OrderSource.WHATSAPP_SCREENSHOT,
                        conversation.getId(),
                        importJobId,
                        normalizedCandidate,
                        true,
                        isStub,
                        orderResult.providerId() + " (" + orderResult.schemaVersion() + ")",
                        provenanceMap));
    }

    private WhatsAppConversationDetailDto buildConversationDetail(UUID merchantId, WhatsAppConversation conv) {
        List<WhatsAppScreenshotDto> screenshotDtos = screenshotRepository
                .findByConversationIdAndMerchantIdOrderBySequenceIndexAsc(conv.getId(), merchantId)
                .stream()
                .map(s -> toScreenshotDto(merchantId, s))
                .toList();

        List<WhatsAppMessageDto> messageDtos = messageRepository
                .findByConversationIdAndMerchantIdOrderBySequenceIndexAsc(conv.getId(), merchantId)
                .stream()
                .map(m -> new WhatsAppMessageDto(
                        m.getId(),
                        m.getScreenshotId(),
                        m.getSequenceIndex(),
                        m.getSenderRole(),
                        m.getMessageText(),
                        m.getDetectedIntent(),
                        m.getConfidence()))
                .toList();

        OrderDraft draft = orderDraftRepository.findByConversationIdAndMerchantId(conv.getId(), merchantId).orElse(null);
        OrderDraftDetailDto draftDto = draft != null ? orderDraftService.toDetailDto(draft) : null;

        WhatsAppConversationSummaryDto summary = new WhatsAppConversationSummaryDto(
                conv.getId(),
                conv.getConversationLabel(),
                conv.getCustomerHintName(),
                conv.getCustomerHintPhone(),
                conv.getDetectedIntent(),
                conv.getIntentConfidence(),
                conv.getProcessingStatus(),
                conv.getScreenshotCount(),
                conv.getExtractionSchemaVersion(),
                conv.getExtractionProviderId(),
                conv.isStubExtraction(),
                draft != null ? draft.getId() : null,
                conv.getCreatedAt(),
                conv.getUpdatedAt());

        return new WhatsAppConversationDetailDto(summary, screenshotDtos, messageDtos, draftDto);
    }

    private WhatsAppConversationSummaryDto toConversationSummary(UUID merchantId, WhatsAppConversation conv) {
        UUID draftId = orderDraftRepository.findByConversationIdAndMerchantId(conv.getId(), merchantId)
                .map(OrderDraft::getId)
                .orElse(null);
        return new WhatsAppConversationSummaryDto(
                conv.getId(),
                conv.getConversationLabel(),
                conv.getCustomerHintName(),
                conv.getCustomerHintPhone(),
                conv.getDetectedIntent(),
                conv.getIntentConfidence(),
                conv.getProcessingStatus(),
                conv.getScreenshotCount(),
                conv.getExtractionSchemaVersion(),
                conv.getExtractionProviderId(),
                conv.isStubExtraction(),
                draftId,
                conv.getCreatedAt(),
                conv.getUpdatedAt());
    }

    private WhatsAppScreenshotDto toScreenshotDto(UUID merchantId, WhatsAppConversationScreenshot s) {
        // Token format from storage service: "<expiresEpochSeconds>.<hmacHex>"
        String token = storageService.createExpiringSignedAccessToken(merchantId, s.getId());
        int dot = token.indexOf('.');
        long expires = dot > 0 ? Long.parseLong(token.substring(0, dot)) : 0L;
        String sig = dot > 0 ? token.substring(dot + 1) : token;
        String signedPath = "/api/v1/intake/whatsapp/screenshots/" + s.getId()
                + "/signed-content?merchantId=" + merchantId + "&expires=" + expires + "&sig=" + sig;

        return new WhatsAppScreenshotDto(
                s.getId(),
                s.getConversationId(),
                s.getSequenceIndex(),
                s.getOriginalFilename(),
                s.getMimeType(),
                s.getFileSizeBytes(),
                s.getSha256Checksum(),
                s.getProcessingStatus(),
                signedPath,
                expires,
                s.getOcrResult(),
                s.getUploadedAt());
    }

    private long extractExpiresFromSignedQuery(String query) {
        for (String part : query.split("&")) {
            if (part.startsWith("expires=")) {
                try {
                    return Long.parseLong(part.substring("expires=".length()));
                } catch (NumberFormatException ignored) {
                }
            }
        }
        return 0L;
    }

    private Map<String, Object> toProvenanceMap(
            Map<String, FieldProvenanceMetadata> fp,
            List<String> warnings) {
        Map<String, Object> result = new LinkedHashMap<>();
        if (fp != null) {
            fp.forEach((k, v) -> {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("origin", v.origin());
                item.put("providerId", v.providerId());
                item.put("stub", v.stub());
                item.put("confidence", v.confidence());
                if (v.sourceScreenshotId() != null) {
                    item.put("sourceScreenshotId", v.sourceScreenshotId().toString());
                }
                item.put("note", v.note());
                result.put(k, item);
            });
        }
        if (warnings != null && !warnings.isEmpty()) {
            result.put("_extractionWarnings", warnings);
        }
        return result;
    }

    private record ValidatedImage(
            byte[] bytes,
            String mimeType,
            String extension,
            String originalFilename,
            String sha256Hex
    ) {
    }

    private ValidatedImage validateScreenshotFile(MultipartFile mf) {
        if (mf == null || mf.isEmpty()) {
            throw new OrdexaException(
                    "Uploaded screenshot file cannot be empty",
                    ErrorCode.INVALID_FILE_UPLOAD,
                    HttpStatus.BAD_REQUEST);
        }
        if (mf.getSize() > intakeProperties.getMaxScreenshotBytes()) {
            throw new OrdexaException(
                    "Screenshot exceeds maximum allowed file size (" + (intakeProperties.getMaxScreenshotBytes() / (1024 * 1024)) + " MB)",
                    ErrorCode.INVALID_FILE_UPLOAD,
                    HttpStatus.BAD_REQUEST);
        }

        byte[] bytes;
        try {
            bytes = mf.getBytes();
        } catch (IOException ex) {
            throw new OrdexaException(
                    "Failed to read uploaded screenshot file",
                    ErrorCode.INVALID_FILE_UPLOAD,
                    HttpStatus.BAD_REQUEST);
        }

        String detectedMime = detectImageMimeFromMagicBytes(bytes);
        if (detectedMime == null || !ALLOWED_MIME_TYPES.contains(detectedMime)) {
            throw new OrdexaException(
                    "Unsupported screenshot file format. Only PNG, JPG, JPEG, and WEBP images are permitted",
                    ErrorCode.INVALID_FILE_UPLOAD,
                    HttpStatus.BAD_REQUEST);
        }

        String declaredMime = mf.getContentType();
        if (declaredMime != null && !declaredMime.isBlank()
                && !declaredMime.toLowerCase(Locale.ROOT).startsWith("image/")
                && !"application/octet-stream".equalsIgnoreCase(declaredMime)) {
            throw new OrdexaException(
                    "Screenshot MIME type mismatch (" + declaredMime + ")",
                    ErrorCode.INVALID_FILE_UPLOAD,
                    HttpStatus.BAD_REQUEST);
        }

        String ext = switch (detectedMime) {
            case "image/png" -> "png";
            case "image/webp" -> "webp";
            default -> "jpg";
        };
        String safeOriginal = mf.getOriginalFilename() != null && !mf.getOriginalFilename().isBlank()
                ? mf.getOriginalFilename().replaceAll("[^a-zA-Z0-9._-]", "_")
                : ("whatsapp_screenshot." + ext);

        String sha256;
        try {
            sha256 = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (Exception ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }

        return new ValidatedImage(bytes, detectedMime, ext, safeOriginal, sha256);
    }

    private String detectImageMimeFromMagicBytes(byte[] b) {
        if (b == null || b.length < 12) {
            return null;
        }
        // PNG: 89 50 4E 47 0D 0A 1A 0A
        if ((b[0] & 0xFF) == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47) {
            return "image/png";
        }
        // JPEG: FF D8 FF
        if ((b[0] & 0xFF) == 0xFF && (b[1] & 0xFF) == 0xD8 && (b[2] & 0xFF) == 0xFF) {
            return "image/jpeg";
        }
        // WEBP: "RIFF" .... "WEBP"
        if (b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F'
                && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') {
            return "image/webp";
        }
        return null;
    }

    private String blankToNull(String val) {
        return val != null && !val.isBlank() ? val.trim() : null;
    }
}
