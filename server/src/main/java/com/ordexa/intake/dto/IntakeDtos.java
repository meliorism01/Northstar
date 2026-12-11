package com.ordexa.intake.dto;

import com.ordexa.intake.model.IntakeEnums.ConversationIntent;
import com.ordexa.intake.model.IntakeEnums.DraftLifecycleStatus;
import com.ordexa.intake.model.IntakeEnums.ImportJobStatus;
import com.ordexa.intake.model.IntakeEnums.MessageSenderRole;
import com.ordexa.order.dto.OrderDetailDto;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.risk.RtoRiskAssessmentDto;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

public final class IntakeDtos {

    private IntakeDtos() {
    }

    // ── Dashboard Overview & Source Catalog ──────────────────────────────────

    public record IntakeSourceCatalogItemDto(
            String sourceCode,
            String displayName,
            String category,
            String status, // ACTIVE | FOUNDATION_READY | COMING_SOON
            String description,
            boolean supportsDirectIntake,
            boolean supportsDraftReview
    ) {
    }

    public record IntakeOverviewDto(
            long totalOrdersReceived,
            Map<String, Long> ordersBySource,
            long pendingImportsCount,
            long failedImportsCount,
            long draftsAwaitingReviewCount,
            long connectedStoresCount,
            List<ImportJobDto> recentJobs,
            List<OrderDraftSummaryDto> recentDrafts
    ) {
    }

    // ── Manual Order Intake ──────────────────────────────────────────────────

    public record ManualAddressInput(
            String fullTextAddress,
            String houseFlatNumber,
            String addressLine1,
            String addressLine2,
            String locality,
            String landmark,
            String city,
            String state,
            String pincode,
            String country
    ) {
    }

    public record ManualOrderItemInput(
            String externalProductId,
            String productName,
            String sku,
            Integer quantity,
            BigDecimal unitPrice,
            BigDecimal discount,
            String variant,
            String size,
            String color
    ) {
    }

    public record ManualOrderIntakeRequest(
            String orderNumber,
            UUID existingCustomerId,
            String customerName,
            String customerPhone,
            String customerEmail,
            String paymentMode,
            String paymentStatus,
            String currency,
            BigDecimal discount,
            BigDecimal shippingCharges,
            BigDecimal taxAmount,
            @Valid ManualAddressInput shippingAddress,
            @Valid ManualAddressInput billingAddress,
            @Valid List<ManualOrderItemInput> items,
            String notes,
            String customerInstructions,
            Boolean saveAsDraft
    ) {
    }

    public record ManualOrderIntakeResponse(
            boolean savedAsDraft,
            OrderDraftDetailDto draft,
            OrderDetailDto order,
            RtoRiskAssessmentDto rtoAssessment,
            List<ValidationIssueDto> validationIssues
    ) {
    }

    // ── Validation & Import Jobs ─────────────────────────────────────────────

    public record ValidationIssueDto(
            String validatorName,
            String field,
            String state,
            String code,
            String message
    ) {
    }

    public record ImportJobDto(
            UUID id,
            OrderSource sourceType,
            UUID storeConnectionId,
            String fileName,
            List<String> detectedHeaders,
            Map<String, String> mappingConfig,
            ImportJobStatus status,
            int totalRecords,
            int successfulRecords,
            int failedRecords,
            int duplicateRecords,
            int draftRecords,
            int attemptCount,
            List<Map<String, Object>> errorReport,
            OffsetDateTime startedAt,
            OffsetDateTime completedAt,
            OffsetDateTime createdAt
    ) {
    }

    // ── CSV Import Pipeline ──────────────────────────────────────────────────

    public record CanonicalCsvFieldOptionDto(
            String canonicalField,
            String label,
            boolean required,
            String group
    ) {
    }

    public record CsvUploadResponseDto(
            ImportJobDto job,
            List<String> detectedHeaders,
            Map<String, String> suggestedMapping,
            List<Map<String, String>> rawSampleRows,
            List<CanonicalCsvFieldOptionDto> availableCanonicalFields,
            List<ImportMappingProfileDto> savedProfiles
    ) {
    }

    public record CsvMappingUpdateRequest(
            Map<String, String> columnToCanonicalField,
            Boolean saveAsProfile,
            String profileName,
            Boolean setAsDefault
    ) {
    }

    public record ImportMappingProfileDto(
            UUID id,
            String profileName,
            OrderSource sourceType,
            Map<String, String> fieldMappings,
            boolean defaultProfile,
            OffsetDateTime createdAt
    ) {
    }

    public record CsvPreviewRecordDto(
            int primaryRowNumber,
            String groupingKey,
            String customerName,
            String normalizedPhone,
            String pincode,
            String city,
            String state,
            String paymentMode,
            BigDecimal totalAmount,
            int itemCount,
            boolean validForImport,
            boolean duplicateDetected,
            String duplicateReason,
            List<ValidationIssueDto> validationIssues
    ) {
    }

    public record CsvPreviewResponseDto(
            UUID jobId,
            int totalGroupedOrders,
            int validCount,
            int invalidCount,
            int duplicateCount,
            List<CsvPreviewRecordDto> previewRecords
    ) {
    }

    // ── WhatsApp Screenshot & Draft System ───────────────────────────────────

    public record WhatsAppScreenshotDto(
            UUID id,
            UUID conversationId,
            int sequenceIndex,
            String originalFilename,
            String mimeType,
            long fileSizeBytes,
            String sha256Checksum,
            DraftLifecycleStatus processingStatus,
            String signedContentPath,
            long signedExpiresEpochSeconds,
            Map<String, Object> ocrSummary,
            OffsetDateTime uploadedAt
    ) {
    }

    public record WhatsAppMessageDto(
            UUID id,
            UUID screenshotId,
            int sequenceIndex,
            MessageSenderRole senderRole,
            String messageText,
            ConversationIntent detectedIntent,
            BigDecimal confidence
    ) {
    }

    public record WhatsAppConversationSummaryDto(
            UUID id,
            String conversationLabel,
            String customerHintName,
            String customerHintPhone,
            ConversationIntent detectedIntent,
            BigDecimal intentConfidence,
            DraftLifecycleStatus processingStatus,
            int screenshotCount,
            String extractionSchemaVersion,
            String extractionProviderId,
            boolean stubExtraction,
            UUID draftId,
            OffsetDateTime createdAt,
            OffsetDateTime updatedAt
    ) {
    }

    public record WhatsAppConversationDetailDto(
            WhatsAppConversationSummaryDto conversation,
            List<WhatsAppScreenshotDto> screenshots,
            List<WhatsAppMessageDto> messages,
            OrderDraftDetailDto draft
    ) {
    }

    public record OrderDraftSummaryDto(
            UUID id,
            OrderSource sourceType,
            UUID conversationId,
            DraftLifecycleStatus status,
            boolean aiExtracted,
            boolean stubProvider,
            String extractionProviderInfo,
            String customerName,
            String customerPhone,
            String paymentMode,
            String totalAmount,
            int itemCount,
            int missingFieldCount,
            UUID approvedOrderId,
            OffsetDateTime createdAt,
            OffsetDateTime updatedAt
    ) {
    }

    public record OrderDraftDetailDto(
            UUID id,
            OrderSource sourceType,
            UUID conversationId,
            UUID importJobId,
            DraftLifecycleStatus status,
            boolean aiExtracted,
            boolean stubProvider,
            String extractionProviderInfo,
            Map<String, Object> customerData,
            Map<String, Object> shippingAddressData,
            Map<String, Object> billingAddressData,
            List<Map<String, Object>> itemsData,
            Map<String, Object> financialData,
            Map<String, Object> fieldProvenance,
            List<String> missingFields,
            List<ValidationIssueDto> validationIssues,
            String merchantNotes,
            String customerInstructions,
            UUID approvedOrderId,
            String reviewNote,
            OffsetDateTime reviewedAt,
            OffsetDateTime createdAt,
            OffsetDateTime updatedAt
    ) {
    }

    public record UpdateOrderDraftRequest(
            Map<String, Object> customerData,
            Map<String, Object> shippingAddressData,
            Map<String, Object> billingAddressData,
            List<Map<String, Object>> itemsData,
            Map<String, Object> financialData,
            String merchantNotes,
            String customerInstructions
    ) {
    }

    public record DraftDecisionRequest(
            String reviewNote
    ) {
    }

    public record DraftApprovalResponseDto(
            OrderDraftDetailDto draft,
            OrderDetailDto createdOrder,
            RtoRiskAssessmentDto rtoAssessment
    ) {
    }

    public record SaveCsvProfileRequest(
            @NotBlank String profileName,
            Map<String, String> fieldMappings,
            Boolean defaultProfile
    ) {
    }
}
