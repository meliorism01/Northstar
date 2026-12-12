package com.ordexa.ocr.controller;

import com.ordexa.common.response.ApiResponse;
import com.ordexa.common.response.PagedResponse;
import com.ordexa.ocr.dto.OcrDtos.OcrDocumentDetailDto;
import com.ordexa.ocr.dto.OcrDtos.OcrDocumentSummaryDto;
import com.ordexa.ocr.dto.OcrDtos.OcrHealthDto;
import com.ordexa.ocr.dto.OcrDtos.OcrResultDto;
import com.ordexa.ocr.service.OcrProcessingService;
import com.ordexa.ocr.service.OcrProcessingService.SignedOcrImageBytes;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Clock;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/v1/ocr")
@Tag(name = "OCR Text Extraction", description = "Merchant-scoped OCR document upload, structured extraction retrieval, retry, and service health")
public class OcrDocumentController {

    private final OcrProcessingService ocrProcessingService;
    private final Clock clock;

    public OcrDocumentController(OcrProcessingService ocrProcessingService, Clock clock) {
        this.ocrProcessingService = ocrProcessingService;
        this.clock = clock;
    }

    @PostMapping(value = "/documents", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Upload an image for OCR text extraction (deduplicated by merchant + SHA-256)")
    public ResponseEntity<ApiResponse<OcrDocumentDetailDto>> uploadDocument(
            @RequestPart("file") MultipartFile file,
            @RequestParam(required = false, defaultValue = "WHATSAPP_SCREENSHOT") String sourceType,
            @RequestParam(required = false) String language,
            @RequestParam(required = false) Boolean preprocessingEnabled,
            @RequestParam(required = false, defaultValue = "false") boolean async,
            @RequestParam(required = false) UUID screenshotId,
            @RequestParam(required = false) UUID conversationId,
            HttpServletRequest req) {
        OcrDocumentDetailDto detail = ocrProcessingService.uploadAndProcess(
                file, sourceType, language, preprocessingEnabled, async,
                screenshotId, conversationId, req.getRemoteAddr());
        HttpStatus status = detail.duplicateReused()
                ? HttpStatus.OK
                : (async ? HttpStatus.ACCEPTED : HttpStatus.CREATED);
        return ResponseEntity.status(status).body(ApiResponse.success(detail, clock));
    }

    @GetMapping("/documents")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List merchant-scoped OCR documents")
    public ResponseEntity<ApiResponse<PagedResponse<OcrDocumentSummaryDto>>> listDocuments(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        return ResponseEntity.ok(ApiResponse.success(ocrProcessingService.listDocuments(page, size), clock));
    }

    @GetMapping("/documents/{documentId}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get OCR document metadata, processing status, signed image URL, and result")
    public ResponseEntity<ApiResponse<OcrDocumentDetailDto>> getDocument(@PathVariable UUID documentId) {
        return ResponseEntity.ok(ApiResponse.success(ocrProcessingService.getDocument(documentId), clock));
    }

    @GetMapping("/documents/{documentId}/result")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get structured OCR extraction result (text regions, bounding boxes, confidence)")
    public ResponseEntity<ApiResponse<OcrResultDto>> getDocumentResult(@PathVariable UUID documentId) {
        return ResponseEntity.ok(ApiResponse.success(ocrProcessingService.getDocumentResult(documentId), clock));
    }

    @PostMapping("/documents/{documentId}/retry")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Retry OCR extraction for an existing stored document")
    public ResponseEntity<ApiResponse<OcrDocumentDetailDto>> retryDocument(
            @PathVariable UUID documentId,
            @RequestParam(required = false) String language,
            @RequestParam(required = false) Boolean preprocessingEnabled,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                ocrProcessingService.retryDocument(documentId, language, preprocessingEnabled, req.getRemoteAddr()),
                clock));
    }

    @GetMapping("/documents/{documentId}/signed-content")
    @Operation(summary = "Stream private OCR document image bytes via expiring HMAC-signed access token")
    public ResponseEntity<byte[]> getSignedImageContent(
            @PathVariable UUID documentId,
            @RequestParam UUID merchantId,
            @RequestParam long expires,
            @RequestParam String sig) {
        SignedOcrImageBytes content = ocrProcessingService.readSignedDocumentImage(
                documentId, merchantId, expires, sig);
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(content.mimeType()))
                .cacheControl(CacheControl.noStore().mustRevalidate().cachePrivate())
                .header(HttpHeaders.CONTENT_DISPOSITION, "inline; filename=\"" + content.filename() + "\"")
                .body(content.bytes());
    }

    @GetMapping("/health")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Check OCR microservice health, model readiness, and device acceleration status")
    public ResponseEntity<ApiResponse<OcrHealthDto>> getHealth() {
        return ResponseEntity.ok(ApiResponse.success(ocrProcessingService.checkHealth(), clock));
    }
}
