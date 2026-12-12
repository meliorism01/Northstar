package com.ordexa.ocr.service;

import com.ordexa.auth.entity.AuditLog;
import com.ordexa.auth.token.AuditLogRepository;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.common.response.PagedResponse;
import com.ordexa.common.validation.PaginationValidator;
import com.ordexa.intake.storage.IntakeObjectStorageService;
import com.ordexa.intake.storage.IntakeObjectStorageService.StoredObject;
import com.ordexa.ocr.client.OcrClient;
import com.ordexa.ocr.client.OcrClient.OcrClientRequest;
import com.ordexa.ocr.config.OcrProperties;
import com.ordexa.ocr.dto.OcrDtos.OcrDocumentDetailDto;
import com.ordexa.ocr.dto.OcrDtos.OcrDocumentSummaryDto;
import com.ordexa.ocr.dto.OcrDtos.OcrHealthDto;
import com.ordexa.ocr.dto.OcrDtos.OcrResultDto;
import com.ordexa.ocr.entity.OcrDocument;
import com.ordexa.ocr.entity.OcrProcessingStatus;
import com.ordexa.ocr.mapper.OcrResultMapper;
import com.ordexa.ocr.repository.OcrDocumentRepository;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import java.io.IOException;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

@Service
public class OcrProcessingService {

    private static final Logger log = LoggerFactory.getLogger(OcrProcessingService.class);
    private static final Set<String> ALLOWED_MIME_TYPES = Set.of(
            "image/png",
            "image/jpeg",
            "image/jpg",
            "image/webp"
    );

    private final OcrProperties ocrProperties;
    private final OcrClient ocrClient;
    private final OcrDocumentRepository repository;
    private final OcrProcessingStatusService statusService;
    private final OcrResultMapper mapper;
    private final IntakeObjectStorageService storageService;
    private final AuditLogRepository auditLogRepository;

    public OcrProcessingService(
            OcrProperties ocrProperties,
            OcrClient ocrClient,
            OcrDocumentRepository repository,
            OcrProcessingStatusService statusService,
            OcrResultMapper mapper,
            IntakeObjectStorageService storageService,
            AuditLogRepository auditLogRepository) {
        this.ocrProperties = ocrProperties;
        this.ocrClient = ocrClient;
        this.repository = repository;
        this.statusService = statusService;
        this.mapper = mapper;
        this.storageService = storageService;
        this.auditLogRepository = auditLogRepository;
    }

    public record SignedOcrImageBytes(byte[] bytes, String mimeType, String filename) {
    }

    public OcrDocumentDetailDto uploadAndProcess(
            MultipartFile file,
            String sourceType,
            String language,
            Boolean preprocessingEnabled,
            boolean forceAsync,
            UUID screenshotId,
            UUID conversationId,
            String clientIp) {

        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        ValidatedUpload validated = validateUpload(file);

        // Idempotent duplicate-upload protection per merchant via SHA-256 checksum
        Optional<OcrDocument> existingOpt = repository.findByMerchantIdAndSha256Checksum(
                ctx.merchantId(), validated.sha256Hex());
        if (existingOpt.isPresent()) {
            OcrDocument existing = existingOpt.get();
            return mapper.toDetailDto(existing, true, buildSignedImageUrl(ctx.merchantId(), existing.getId()));
        }

        UUID docId = UUID.randomUUID();
        String relName = docId + "_" + validated.safeFilename();
        StoredObject stored = storageService.putMerchantObject(
                ctx.merchantId(),
                "ocr-documents",
                relName,
                validated.mimeType(),
                validated.bytes());

        boolean runAsync = forceAsync || validated.bytes().length >= ocrProperties.getAsyncThresholdBytes();
        OcrDocument doc = new OcrDocument(
                docId,
                ctx.merchantId(),
                sourceType != null && !sourceType.isBlank() ? sourceType.trim().toUpperCase(Locale.ROOT) : "WHATSAPP_SCREENSHOT",
                screenshotId,
                conversationId,
                validated.safeFilename(),
                validated.mimeType(),
                stored.sizeBytes(),
                stored.sha256Hex(),
                stored.bucket(),
                stored.objectKey(),
                runAsync ? OcrProcessingStatus.QUEUED : OcrProcessingStatus.UPLOADED,
                ctx.userId());
        doc = statusService.saveNewDocument(doc);

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "OCR_DOCUMENT_UPLOADED",
                "OCR_DOCUMENT",
                doc.getId().toString(),
                "Uploaded OCR document (" + doc.getMimeType() + ", " + doc.getFileSizeBytes() + " bytes)",
                clientIp));

        String effectiveLang = (language != null && !language.isBlank())
                ? language.trim()
                : ocrProperties.getDefaultLanguage();
        boolean effectivePreproc = preprocessingEnabled != null
                ? preprocessingEnabled
                : ocrProperties.isPreprocessingEnabled();

        if (runAsync) {
            final UUID merchantId = ctx.merchantId();
            final UUID targetDocId = doc.getId();
            final byte[] imgBytes = validated.bytes();
            final String sType = doc.getSourceType();
            final String fname = doc.getOriginalFilename();
            final String mime = doc.getMimeType();
            CompletableFuture.runAsync(() -> executeWithRetries(
                    targetDocId, merchantId, sType, effectiveLang, effectivePreproc, fname, mime, imgBytes));
            return mapper.toDetailDto(doc, false, buildSignedImageUrl(ctx.merchantId(), doc.getId()));
        }

        OcrDocument processed = executeWithRetries(
                doc.getId(),
                ctx.merchantId(),
                doc.getSourceType(),
                effectiveLang,
                effectivePreproc,
                doc.getOriginalFilename(),
                doc.getMimeType(),
                validated.bytes());

        return mapper.toDetailDto(processed, false, buildSignedImageUrl(ctx.merchantId(), processed.getId()));
    }

    /**
     * Internal bridge for {@link OrdexaOcrProviderImpl} called by {@code WhatsAppScreenshotIntakeService}.
     * Runs within the caller's transaction so uncommitted screenshot/conversation FKs are visible.
     */
    public OcrDocument extractForExistingScreenshot(
            UUID merchantId,
            UUID conversationId,
            UUID screenshotId,
            String storageBucket,
            String storageObjectKey,
            String originalFilename,
            String mimeType,
            long fileSizeBytes,
            byte[] screenshotBytes) {

        String sha256 = sha256Hex(screenshotBytes);
        Optional<OcrDocument> existingByShot = repository.findByScreenshotIdAndMerchantId(screenshotId, merchantId);
        if (existingByShot.isPresent() && existingByShot.get().getProcessingStatus() == OcrProcessingStatus.COMPLETED) {
            return existingByShot.get();
        }

        OcrDocument doc = repository.findByMerchantIdAndSha256Checksum(merchantId, sha256)
                .orElseGet(() -> {
                    OcrDocument created = new OcrDocument(
                            UUID.randomUUID(),
                            merchantId,
                            "WHATSAPP_SCREENSHOT",
                            screenshotId,
                            conversationId,
                            originalFilename != null ? originalFilename : "screenshot.png",
                            mimeType != null ? mimeType : "image/png",
                            fileSizeBytes,
                            sha256,
                            storageBucket,
                            storageObjectKey,
                            OcrProcessingStatus.UPLOADED,
                            null);
                    return repository.saveAndFlush(created);
                });

        if (doc.getScreenshotId() == null) {
            doc.setScreenshotId(screenshotId);
            doc.setConversationId(conversationId);
            doc = repository.saveAndFlush(doc);
        }
        if (doc.getProcessingStatus() == OcrProcessingStatus.COMPLETED) {
            return doc;
        }

        doc.setProcessingStatus(OcrProcessingStatus.PROCESSING);
        doc.setAttemptCount(doc.getAttemptCount() + 1);
        doc = repository.saveAndFlush(doc);

        try {
            OcrResultDto result = ocrClient.extract(new OcrClientRequest(
                    doc.getId().toString(),
                    "WHATSAPP_SCREENSHOT",
                    ocrProperties.getDefaultLanguage(),
                    ocrProperties.isPreprocessingEnabled(),
                    doc.getOriginalFilename(),
                    doc.getMimeType(),
                    screenshotBytes));
            statusService.populateCompleted(doc, result);
            return repository.saveAndFlush(doc);
        } catch (OrdexaException ex) {
            statusService.populateFailed(doc, ex.getErrorCode().name(), ex.getMessage());
            return repository.saveAndFlush(doc);
        } catch (Exception ex) {
            statusService.populateFailed(doc, ErrorCode.OCR_PROCESSING_FAILED.name(), ex.getMessage());
            return repository.saveAndFlush(doc);
        }
    }

    @Transactional(readOnly = true)
    public PagedResponse<OcrDocumentSummaryDto> listDocuments(int page, int size) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        PaginationValidator.validate(page, size);
        Page<OcrDocument> p = repository.findByMerchantIdOrderByCreatedAtDesc(
                ctx.merchantId(), PageRequest.of(page, size));
        List<OcrDocumentSummaryDto> items = p.getContent().stream().map(mapper::toSummaryDto).toList();
        return new PagedResponse<>(items, p.getNumber(), p.getSize(), p.getTotalElements(), p.getTotalPages(), p.hasNext());
    }

    @Transactional(readOnly = true)
    public OcrDocumentDetailDto getDocument(UUID documentId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OcrDocument doc = repository.findByIdAndMerchantId(documentId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("OCR document not found"));
        return mapper.toDetailDto(doc, false, buildSignedImageUrl(ctx.merchantId(), doc.getId()));
    }

    @Transactional(readOnly = true)
    public OcrResultDto getDocumentResult(UUID documentId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OcrDocument doc = repository.findByIdAndMerchantId(documentId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("OCR document not found"));
        if (doc.getProcessingStatus() == OcrProcessingStatus.FAILED) {
            throw new OrdexaException(
                    doc.getErrorMessage() != null ? doc.getErrorMessage() : "OCR extraction failed",
                    ErrorCode.OCR_PROCESSING_FAILED,
                    HttpStatus.UNPROCESSABLE_ENTITY);
        }
        OcrResultDto result = mapper.fromJsonMap(doc.getOcrResult());
        if (result == null) {
            throw new OrdexaException(
                    "OCR extraction result is not ready yet (current status: " + doc.getProcessingStatus() + ")",
                    ErrorCode.BUSINESS_RULE_VIOLATION,
                    HttpStatus.CONFLICT);
        }
        return result;
    }

    public OcrDocumentDetailDto retryDocument(UUID documentId, String language, Boolean preprocessingEnabled, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        OcrDocument doc = repository.findByIdAndMerchantId(documentId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("OCR document not found"));

        if (doc.getProcessingStatus() == OcrProcessingStatus.PROCESSING) {
            throw new OrdexaException(
                    "OCR document is currently processing",
                    ErrorCode.BUSINESS_RULE_VIOLATION,
                    HttpStatus.CONFLICT);
        }

        byte[] imageBytes = storageService.readMerchantObjectBytes(ctx.merchantId(), doc.getStorageObjectKey());
        String effectiveLang = (language != null && !language.isBlank())
                ? language.trim()
                : ocrProperties.getDefaultLanguage();
        boolean effectivePreproc = preprocessingEnabled != null
                ? preprocessingEnabled
                : ocrProperties.isPreprocessingEnabled();

        OcrDocument updated = executeWithRetries(
                doc.getId(),
                ctx.merchantId(),
                doc.getSourceType(),
                effectiveLang,
                effectivePreproc,
                doc.getOriginalFilename(),
                doc.getMimeType(),
                imageBytes);

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "OCR_DOCUMENT_RETRIED",
                "OCR_DOCUMENT",
                updated.getId().toString(),
                "Retried OCR extraction (status: " + updated.getProcessingStatus() + ")",
                clientIp));

        return mapper.toDetailDto(updated, false, buildSignedImageUrl(ctx.merchantId(), updated.getId()));
    }

    @Transactional(readOnly = true)
    public SignedOcrImageBytes readSignedDocumentImage(
            UUID documentId,
            UUID merchantId,
            long expiresEpochSeconds,
            String signatureToken) {
        if (!storageService.verifySignedAccessToken(merchantId, documentId, expiresEpochSeconds, signatureToken)) {
            throw new OrdexaException("Invalid or expired signed OCR image URL", ErrorCode.UNAUTHORIZED, HttpStatus.FORBIDDEN);
        }
        OcrDocument doc = repository.findByIdAndMerchantId(documentId, merchantId)
                .orElseThrow(() -> new ResourceNotFoundException("OCR document not found"));
        byte[] bytes = storageService.readMerchantObjectBytes(merchantId, doc.getStorageObjectKey());
        return new SignedOcrImageBytes(bytes, doc.getMimeType(), doc.getOriginalFilename());
    }

    public OcrHealthDto checkHealth() {
        return ocrClient.checkHealth();
    }

    private OcrDocument executeWithRetries(
            UUID documentId,
            UUID merchantId,
            String sourceType,
            String language,
            boolean preprocessingEnabled,
            String filename,
            String mimeType,
            byte[] imageBytes) {

        int maxAttempts = 1 + Math.max(0, ocrProperties.getMaxRetries());
        OrdexaException lastTransientError = null;

        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            statusService.markProcessing(documentId, merchantId);
            try {
                OcrResultDto result = ocrClient.extract(new OcrClientRequest(
                        documentId.toString(),
                        sourceType,
                        language,
                        preprocessingEnabled,
                        filename,
                        mimeType,
                        imageBytes));
                return statusService.markCompleted(documentId, merchantId, result);
            } catch (OrdexaException ex) {
                boolean retryable = ex.getErrorCode() == ErrorCode.OCR_SERVICE_UNAVAILABLE
                        || ex.getErrorCode() == ErrorCode.OCR_TIMEOUT;
                if (retryable && attempt < maxAttempts) {
                    lastTransientError = ex;
                    log.warn("[ordexa-ocr] Transient OCR error on attempt {}/{} for doc {}: {}",
                            attempt, maxAttempts, documentId, ex.getErrorCode());
                    sleepBackoff(attempt);
                    continue;
                }
                return statusService.markFailed(documentId, merchantId, ex.getErrorCode().name(), ex.getMessage());
            } catch (Exception ex) {
                return statusService.markFailed(documentId, merchantId, ErrorCode.OCR_PROCESSING_FAILED.name(), ex.getMessage());
            }
        }

        String code = lastTransientError != null ? lastTransientError.getErrorCode().name() : ErrorCode.OCR_SERVICE_UNAVAILABLE.name();
        String msg = lastTransientError != null ? lastTransientError.getMessage() : "OCR microservice unreachable after retries";
        return statusService.markFailed(documentId, merchantId, code, msg);
    }

    private void sleepBackoff(int attempt) {
        try {
            Thread.sleep(Math.max(50L, ocrProperties.getRetryBackoffMs() * attempt));
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
        }
    }

    private String buildSignedImageUrl(UUID merchantId, UUID documentId) {
        String token = storageService.createExpiringSignedAccessToken(merchantId, documentId);
        int dot = token.indexOf('.');
        long expires = dot > 0 ? Long.parseLong(token.substring(0, dot)) : 0L;
        String sig = dot > 0 ? token.substring(dot + 1) : token;
        return "/api/v1/ocr/documents/" + documentId + "/signed-content?merchantId=" + merchantId
                + "&expires=" + expires + "&sig=" + sig;
    }

    private record ValidatedUpload(byte[] bytes, String mimeType, String safeFilename, String sha256Hex) {
    }

    private ValidatedUpload validateUpload(MultipartFile file) {
        if (file == null || file.isEmpty()) {
            throw new OrdexaException("Uploaded OCR image is empty or missing", ErrorCode.INVALID_FILE_UPLOAD, HttpStatus.BAD_REQUEST);
        }
        if (file.getSize() > ocrProperties.getMaxFileBytes()) {
            throw new OrdexaException(
                    "Uploaded image exceeds max size of " + ocrProperties.getMaxFileBytes() + " bytes",
                    ErrorCode.INVALID_FILE_UPLOAD,
                    HttpStatus.PAYLOAD_TOO_LARGE);
        }
        byte[] bytes;
        try {
            bytes = file.getBytes();
        } catch (IOException ex) {
            throw new OrdexaException("Failed to read uploaded image bytes", ErrorCode.INVALID_FILE_UPLOAD, HttpStatus.BAD_REQUEST);
        }
        String detectedMime = detectImageMimeFromMagicBytes(bytes);
        if (detectedMime == null || !ALLOWED_MIME_TYPES.contains(detectedMime)) {
            throw new OrdexaException(
                    "Unsupported file format. Only PNG, JPG, JPEG, and WEBP images are permitted.",
                    ErrorCode.INVALID_FILE_UPLOAD,
                    HttpStatus.BAD_REQUEST);
        }
        String safeFilename = file.getOriginalFilename() != null && !file.getOriginalFilename().isBlank()
                ? file.getOriginalFilename().replaceAll("[^a-zA-Z0-9._-]", "_")
                : "ocr_screenshot.png";
        return new ValidatedUpload(bytes, detectedMime, safeFilename, sha256Hex(bytes));
    }

    private String detectImageMimeFromMagicBytes(byte[] b) {
        if (b == null || b.length < 12) return null;
        if ((b[0] & 0xFF) == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47) return "image/png";
        if ((b[0] & 0xFF) == 0xFF && (b[1] & 0xFF) == 0xD8 && (b[2] & 0xFF) == 0xFF) return "image/jpeg";
        if (b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F'
                && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') return "image/webp";
        return null;
    }

    private String sha256Hex(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (Exception ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }
}
