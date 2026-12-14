package com.ordexa.intake.controller;

import com.ordexa.common.response.ApiResponse;
import com.ordexa.common.response.PagedResponse;
import com.ordexa.intake.dto.IntakeDtos.CsvMappingUpdateRequest;
import com.ordexa.intake.dto.IntakeDtos.CsvPreviewResponseDto;
import com.ordexa.intake.dto.IntakeDtos.CsvUploadResponseDto;
import com.ordexa.intake.dto.IntakeDtos.DraftApprovalResponseDto;
import com.ordexa.intake.dto.IntakeDtos.DraftDecisionRequest;
import com.ordexa.intake.dto.IntakeDtos.ImportJobDto;
import com.ordexa.intake.dto.IntakeDtos.ImportMappingProfileDto;
import com.ordexa.intake.dto.IntakeDtos.IntakeOverviewDto;
import com.ordexa.intake.dto.IntakeDtos.IntakeSourceCatalogItemDto;
import com.ordexa.intake.dto.IntakeDtos.ManualOrderIntakeRequest;
import com.ordexa.intake.dto.IntakeDtos.ManualOrderIntakeResponse;
import com.ordexa.intake.dto.IntakeDtos.OrderDraftDetailDto;
import com.ordexa.intake.dto.IntakeDtos.OrderDraftSummaryDto;
import com.ordexa.intake.dto.IntakeDtos.SaveCsvProfileRequest;
import com.ordexa.intake.dto.IntakeDtos.UpdateOrderDraftRequest;
import com.ordexa.intake.dto.IntakeDtos.WhatsAppConversationDetailDto;
import com.ordexa.intake.dto.IntakeDtos.WhatsAppConversationSummaryDto;
import com.ordexa.intake.model.IntakeEnums.DraftLifecycleStatus;
import com.ordexa.intake.service.CsvIntakeService;
import com.ordexa.intake.service.IntakeOverviewService;
import com.ordexa.intake.service.ManualOrderIntakeService;
import com.ordexa.intake.service.OrderDraftService;
import com.ordexa.ai.service.AiProcessingOrchestrator;
import com.ordexa.intervention.service.InterventionEngineService;
import com.ordexa.intake.service.WhatsAppScreenshotIntakeService;
import com.ordexa.intake.service.WhatsAppScreenshotIntakeService.SignedScreenshotBytes;
import com.ordexa.intake.validation.CanonicalValidationDtos.CanonicalValidationResultDto;
import com.ordexa.intake.validation.CanonicalValidationDtos.ClarificationRequest;
import com.ordexa.intake.validation.CanonicalValidationDtos.DraftCorrectionHistoryDto;
import com.ordexa.intake.validation.CanonicalValidationDtos.FieldCorrectionRequest;
import com.ordexa.intake.validation.DraftCanonicalValidationService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.time.Clock;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/v1/intake")
@Tag(name = "Unified Order Intake", description = "Standardized multi-source order intake, CSV mapping, WhatsApp screenshot staging, and Order Draft review")
public class OrderIntakeController {

    private final IntakeOverviewService overviewService;
    private final ManualOrderIntakeService manualIntakeService;
    private final CsvIntakeService csvIntakeService;
    private final WhatsAppScreenshotIntakeService whatsappIntakeService;
    private final OrderDraftService orderDraftService;
    private final DraftCanonicalValidationService draftValidationService;
    private final AiProcessingOrchestrator aiProcessingOrchestrator;
    private final InterventionEngineService interventionEngineService;
    private final Clock clock;

    public OrderIntakeController(
            IntakeOverviewService overviewService,
            ManualOrderIntakeService manualIntakeService,
            CsvIntakeService csvIntakeService,
            WhatsAppScreenshotIntakeService whatsappIntakeService,
            OrderDraftService orderDraftService,
            DraftCanonicalValidationService draftValidationService,
            AiProcessingOrchestrator aiProcessingOrchestrator,
            InterventionEngineService interventionEngineService,
            Clock clock) {
        this.overviewService = overviewService;
        this.manualIntakeService = manualIntakeService;
        this.csvIntakeService = csvIntakeService;
        this.whatsappIntakeService = whatsappIntakeService;
        this.orderDraftService = orderDraftService;
        this.draftValidationService = draftValidationService;
        this.aiProcessingOrchestrator = aiProcessingOrchestrator;
        this.interventionEngineService = interventionEngineService;
        this.clock = clock;
    }

    // ── Overview, Sources & Jobs ─────────────────────────────────────────────

    @GetMapping("/overview")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get Unified Order Intake KPIs, source breakdown, recent jobs, and draft queue counts")
    public ResponseEntity<ApiResponse<IntakeOverviewDto>> getOverview(HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(overviewService.getOverview(), clock));
    }

    @GetMapping("/sources")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List all supported and planned order intake source channels")
    public ResponseEntity<ApiResponse<List<IntakeSourceCatalogItemDto>>> getSources(HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(overviewService.getSourceCatalog(), clock));
    }

    @GetMapping("/jobs")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List merchant-scoped import and synchronization jobs")
    public ResponseEntity<ApiResponse<PagedResponse<ImportJobDto>>> listJobs(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(overviewService.listJobs(page, size), clock));
    }

    @GetMapping("/jobs/{jobId}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get import job status, counts, and error report")
    public ResponseEntity<ApiResponse<ImportJobDto>> getJob(
            @PathVariable UUID jobId,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(overviewService.getJob(jobId), clock));
    }

    // ── Manual Order Intake ──────────────────────────────────────────────────

    @PostMapping("/manual")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Create a canonical manual order or save as an editable Order Draft")
    public ResponseEntity<ApiResponse<ManualOrderIntakeResponse>> submitManualOrder(
            @Valid @RequestBody ManualOrderIntakeRequest request,
            HttpServletRequest req) {
        ManualOrderIntakeResponse res = manualIntakeService.submitManualOrder(request, req.getRemoteAddr());
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success(res, clock));
    }

    // ── CSV Import Workflow ──────────────────────────────────────────────────

    @PostMapping(value = "/csv/upload", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Upload CSV file, detect headers, auto-suggest canonical mappings, and preview sample rows")
    public ResponseEntity<ApiResponse<CsvUploadResponseDto>> uploadCsv(
            @RequestPart("file") MultipartFile file,
            HttpServletRequest req) {
        CsvUploadResponseDto res = csvIntakeService.uploadCsv(file);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success(res, clock));
    }

    @GetMapping("/csv/profiles")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List saved reusable CSV column mapping profiles for the merchant")
    public ResponseEntity<ApiResponse<List<ImportMappingProfileDto>>> listCsvProfiles(HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(csvIntakeService.listProfiles(), clock));
    }

    @PostMapping("/csv/profiles")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Save a reusable CSV column mapping profile")
    public ResponseEntity<ApiResponse<ImportMappingProfileDto>> saveCsvProfile(
            @Valid @RequestBody SaveCsvProfileRequest request,
            HttpServletRequest req) {
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success(csvIntakeService.saveProfile(request), clock));
    }

    @PostMapping("/csv/{jobId}/mapping")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Save or update column-to-canonical-field mappings for an uploaded CSV job")
    public ResponseEntity<ApiResponse<ImportJobDto>> updateCsvMapping(
            @PathVariable UUID jobId,
            @RequestBody CsvMappingUpdateRequest request,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(csvIntakeService.updateMapping(jobId, request), clock));
    }

    @GetMapping("/csv/{jobId}/preview")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Preview normalized CSV records, deterministic validation results, and potential duplicates")
    public ResponseEntity<ApiResponse<CsvPreviewResponseDto>> previewCsv(
            @PathVariable UUID jobId,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(csvIntakeService.previewNormalizedCsv(jobId), clock));
    }

    @PostMapping("/csv/{jobId}/process")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Execute canonical batch import of valid non-duplicate CSV records")
    public ResponseEntity<ApiResponse<ImportJobDto>> processCsv(
            @PathVariable UUID jobId,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(csvIntakeService.processCsvImport(jobId, req.getRemoteAddr()), clock));
    }

    @GetMapping("/csv/{jobId}/errors")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get structured row-level error and duplicate report for a CSV import job")
    public ResponseEntity<ApiResponse<List<Map<String, Object>>>> getCsvErrors(
            @PathVariable UUID jobId,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(csvIntakeService.getCsvJobErrors(jobId), clock));
    }

    // ── WhatsApp Screenshot Intake & Draft Approval ──────────────────────────

    @PostMapping(value = "/whatsapp/screenshots", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Upload one or more WhatsApp chat screenshots into a conversation and stage an Order Draft")
    public ResponseEntity<ApiResponse<WhatsAppConversationDetailDto>> uploadWhatsAppScreenshots(
            @RequestPart("files") List<MultipartFile> files,
            @RequestParam(required = false) UUID conversationId,
            @RequestParam(required = false) String conversationLabel,
            @RequestParam(required = false) String customerHintName,
            @RequestParam(required = false) String customerHintPhone,
            HttpServletRequest req) {
        WhatsAppConversationDetailDto res = whatsappIntakeService.uploadConversationScreenshots(
                files,
                conversationId,
                conversationLabel,
                customerHintName,
                customerHintPhone,
                req.getRemoteAddr());
        if (res != null && res.conversation() != null && res.conversation().id() != null) {
            aiProcessingOrchestrator.analyzeAndAutoPopulateDraft(res.conversation().id(), req.getRemoteAddr());
            res = whatsappIntakeService.getConversation(res.conversation().id());
        }
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success(res, clock));
    }

    @GetMapping("/whatsapp/screenshots/{screenshotId}/signed-content")
    @Operation(summary = "Stream private screenshot image bytes via short-lived HMAC-signed access token")
    public ResponseEntity<byte[]> getSignedScreenshotContent(
            @PathVariable UUID screenshotId,
            @RequestParam UUID merchantId,
            @RequestParam long expires,
            @RequestParam String sig) {
        SignedScreenshotBytes content = whatsappIntakeService.readSignedScreenshotContent(
                screenshotId, merchantId, expires, sig);
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(content.mimeType()))
                .cacheControl(CacheControl.noStore().mustRevalidate().cachePrivate())
                .header(HttpHeaders.CONTENT_DISPOSITION, "inline; filename=\"" + content.filename() + "\"")
                .body(content.bytes());
    }

    @GetMapping("/whatsapp/conversations")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List merchant-scoped WhatsApp screenshot conversations")
    public ResponseEntity<ApiResponse<PagedResponse<WhatsAppConversationSummaryDto>>> listConversations(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(whatsappIntakeService.listConversations(page, size), clock));
    }

    @GetMapping("/whatsapp/conversations/{id}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get WhatsApp conversation screenshots, extracted message sequence, and linked Order Draft")
    public ResponseEntity<ApiResponse<WhatsAppConversationDetailDto>> getConversation(
            @PathVariable UUID id,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(whatsappIntakeService.getConversation(id), clock));
    }

    @GetMapping("/whatsapp/drafts")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List merchant-scoped Order Drafts awaiting review or completed")
    public ResponseEntity<ApiResponse<PagedResponse<OrderDraftSummaryDto>>> listDrafts(
            @RequestParam(required = false) DraftLifecycleStatus status,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(orderDraftService.listDrafts(status, page, size), clock));
    }

    @GetMapping("/whatsapp/drafts/{id}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get full Order Draft details including field provenance, confidence, and validation issues")
    public ResponseEntity<ApiResponse<OrderDraftDetailDto>> getDraft(
            @PathVariable UUID id,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(orderDraftService.getDraft(id), clock));
    }

    @PatchMapping("/whatsapp/drafts/{id}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Edit and confirm extracted or manual Order Draft fields prior to approval")
    public ResponseEntity<ApiResponse<OrderDraftDetailDto>> updateDraft(
            @PathVariable UUID id,
            @RequestBody UpdateOrderDraftRequest request,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                orderDraftService.updateDraft(id, request, req.getRemoteAddr()),
                clock));
    }

    @PostMapping("/whatsapp/drafts/{id}/approve")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Approve an Order Draft and promote it into a validated Canonical Order with Customer Graph & RTO assessment")
    public ResponseEntity<ApiResponse<DraftApprovalResponseDto>> approveDraft(
            @PathVariable UUID id,
            @RequestBody(required = false) DraftDecisionRequest request,
            HttpServletRequest req) {
        DraftApprovalResponseDto approved = orderDraftService.approveDraft(id, request, req.getRemoteAddr());
        triggerNonBlockingNbieRecommendation(approved, req.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success(approved, clock));
    }

    @PostMapping("/whatsapp/drafts/{id}/reject")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Reject an Order Draft without creating a Canonical Order")
    public ResponseEntity<ApiResponse<OrderDraftDetailDto>> rejectDraft(
            @PathVariable UUID id,
            @RequestBody(required = false) DraftDecisionRequest request,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                orderDraftService.rejectDraft(id, request, req.getRemoteAddr()),
                clock));
    }

    // ── Phase 2 Canonical Data Validation & Draft Review Endpoints ───────────

    @PostMapping("/drafts/{draftId}/validate")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Run Phase 2 Canonical Data Validation Engine on an Order Draft")
    public ResponseEntity<ApiResponse<CanonicalValidationResultDto>> validateDraft(
            @PathVariable UUID draftId) {
        return ResponseEntity.ok(ApiResponse.success(draftValidationService.validateDraft(draftId), clock));
    }

    @GetMapping("/drafts/{draftId}/validation")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get persisted Canonical Data Validation results and field-level provenance for a draft")
    public ResponseEntity<ApiResponse<CanonicalValidationResultDto>> getDraftValidation(
            @PathVariable UUID draftId) {
        return ResponseEntity.ok(ApiResponse.success(draftValidationService.getLatestValidation(draftId), clock));
    }

    @PatchMapping("/drafts/{draftId}/fields")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Correct draft fields with audit trail and re-run Canonical Data Validation")
    public ResponseEntity<ApiResponse<OrderDraftDetailDto>> correctDraftFields(
            @PathVariable UUID draftId,
            @RequestBody FieldCorrectionRequest request,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                draftValidationService.correctFields(draftId, request, req.getRemoteAddr()),
                clock));
    }

    @PostMapping("/drafts/{draftId}/approve")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Approve an Order Draft with canonical history and promote to Customer Graph & RTO Engine")
    public ResponseEntity<ApiResponse<DraftApprovalResponseDto>> approveCanonicalDraft(
            @PathVariable UUID draftId,
            @RequestBody(required = false) DraftDecisionRequest request,
            HttpServletRequest req) {
        DraftApprovalResponseDto approved = draftValidationService.approveDraftWithHistory(draftId, request, req.getRemoteAddr());
        triggerNonBlockingNbieRecommendation(approved, req.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success(approved, clock));
    }

    private void triggerNonBlockingNbieRecommendation(DraftApprovalResponseDto approved, String clientIp) {
        if (approved == null || approved.createdOrder() == null || approved.createdOrder().order() == null) {
            return;
        }
        try {
            interventionEngineService.evaluateForActiveMerchant(
                    approved.createdOrder().order().id(), false, clientIp);
        } catch (Exception ignored) {
            // NBIE evaluation is recommendation-only and must never block canonical order approval
        }
    }

    @PostMapping("/drafts/{draftId}/reject")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Reject an Order Draft with canonical history without creating a Canonical Order")
    public ResponseEntity<ApiResponse<OrderDraftDetailDto>> rejectCanonicalDraft(
            @PathVariable UUID draftId,
            @RequestBody(required = false) DraftDecisionRequest request,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                draftValidationService.rejectDraftWithHistory(draftId, request, req.getRemoteAddr()),
                clock));
    }

    @PostMapping("/drafts/{draftId}/clarification")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Request customer clarification for missing/ambiguous draft fields")
    public ResponseEntity<ApiResponse<OrderDraftDetailDto>> requestDraftClarification(
            @PathVariable UUID draftId,
            @RequestBody ClarificationRequest request,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                draftValidationService.requestClarification(draftId, request, req.getRemoteAddr()),
                clock));
    }

    @GetMapping("/drafts/{draftId}/history")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Retrieve field correction, validation, clarification, and approval history for a draft")
    public ResponseEntity<ApiResponse<List<DraftCorrectionHistoryDto>>> getDraftHistory(
            @PathVariable UUID draftId) {
        return ResponseEntity.ok(ApiResponse.success(draftValidationService.getHistory(draftId), clock));
    }
}
