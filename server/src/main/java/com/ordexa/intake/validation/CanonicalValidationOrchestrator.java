package com.ordexa.intake.validation;

import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.entity.CanonicalValidationRecord;
import com.ordexa.intake.model.IntakeEnums.CanonicalValidationStatus;
import com.ordexa.intake.model.IntakeEnums.FieldVerificationState;
import com.ordexa.intake.repository.CanonicalValidationRecordRepository;
import com.ordexa.intake.validation.CanonicalValidationDtos.CanonicalValidationResultDto;
import com.ordexa.intake.validation.CanonicalValidationDtos.DuplicateWarningItem;
import com.ordexa.intake.validation.CanonicalValidationDtos.FieldValidationResultDto;
import com.ordexa.intake.validation.CanonicalValidationDtos.ValidationIssueItem;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Phase 2 Canonical Data Validation Orchestrator.
 * Coordinates deterministic domain validators independently of Qwen AI,
 * computes completeness score, and persists canonical validation records.
 */
@Service
public class CanonicalValidationOrchestrator {

    private final CustomerValidationService customerValidationService;
    private final AddressValidationService addressValidationService;
    private final ProductValidationService productValidationService;
    private final OrderValidationService orderValidationService;
    private final PaymentValidationService paymentValidationService;
    private final DuplicateDetectionService duplicateDetectionService;
    private final CrossFieldConsistencyService crossFieldConsistencyService;
    private final CanonicalValidationRecordRepository recordRepository;
    private final Clock clock;

    public CanonicalValidationOrchestrator(
            CustomerValidationService customerValidationService,
            AddressValidationService addressValidationService,
            ProductValidationService productValidationService,
            OrderValidationService orderValidationService,
            PaymentValidationService paymentValidationService,
            DuplicateDetectionService duplicateDetectionService,
            CrossFieldConsistencyService crossFieldConsistencyService,
            CanonicalValidationRecordRepository recordRepository,
            Clock clock) {
        this.customerValidationService = customerValidationService;
        this.addressValidationService = addressValidationService;
        this.productValidationService = productValidationService;
        this.orderValidationService = orderValidationService;
        this.paymentValidationService = paymentValidationService;
        this.duplicateDetectionService = duplicateDetectionService;
        this.crossFieldConsistencyService = crossFieldConsistencyService;
        this.recordRepository = recordRepository;
        this.clock = clock;
    }

    @Transactional
    public CanonicalValidationResultDto validateAndPersist(
            String entityType,
            UUID entityId,
            CanonicalOrderCandidate candidate,
            UUID merchantId,
            boolean isAiExtracted,
            Double aiConfidence) {

        List<ValidationIssueItem> errors = new ArrayList<>();
        List<ValidationIssueItem> warnings = new ArrayList<>();
        List<FieldValidationResultDto> fieldResults = new ArrayList<>();

        String sourceLabel = candidate.sourceMetadata() != null && candidate.sourceMetadata().sourceType() != null
                ? candidate.sourceMetadata().sourceType().name()
                : "UNKNOWN";

        customerValidationService.validate(
                candidate, merchantId, sourceLabel, aiConfidence, isAiExtracted, errors, warnings, fieldResults);
        addressValidationService.validate(
                candidate.shippingAddress(), sourceLabel, aiConfidence, isAiExtracted, errors, warnings, fieldResults);
        productValidationService.validate(
                candidate.items(), true, sourceLabel, aiConfidence, isAiExtracted, errors, warnings, fieldResults);
        orderValidationService.validate(candidate, errors, warnings);
        paymentValidationService.validate(
                candidate, sourceLabel, aiConfidence, isAiExtracted, errors, warnings, fieldResults);
        crossFieldConsistencyService.validate(candidate, errors, warnings);

        List<DuplicateWarningItem> duplicateWarnings = duplicateDetectionService.detect(candidate, merchantId);

        int completeness = computeCompletenessScore(candidate);

        CanonicalValidationStatus status;
        if (!errors.isEmpty()) {
            boolean onlyMissing = errors.stream().allMatch(e -> e.code().endsWith("_MISSING") || e.code().endsWith("_EMPTY"));
            status = onlyMissing ? CanonicalValidationStatus.INCOMPLETE : CanonicalValidationStatus.INVALID;
        } else if (!warnings.isEmpty() || !duplicateWarnings.isEmpty() || isAiExtracted) {
            status = CanonicalValidationStatus.NEEDS_REVIEW;
        } else {
            status = CanonicalValidationStatus.VALID;
        }

        boolean requiresReview = status != CanonicalValidationStatus.VALID || isAiExtracted;
        OffsetDateTime now = OffsetDateTime.now(clock);
        UUID validationId = UUID.randomUUID();

        if (entityId != null) {
            CanonicalValidationRecord record = new CanonicalValidationRecord(
                    validationId,
                    merchantId,
                    entityType,
                    entityId,
                    sourceLabel,
                    status,
                    completeness,
                    requiresReview,
                    toIssueMaps(errors),
                    toIssueMaps(warnings),
                    toFieldMaps(fieldResults),
                    toDuplicateMaps(duplicateWarnings),
                    now,
                    now);
            recordRepository.save(record);
        }

        return new CanonicalValidationResultDto(
                validationId,
                entityType,
                entityId,
                sourceLabel,
                status,
                completeness,
                errors,
                warnings,
                fieldResults,
                duplicateWarnings,
                requiresReview,
                now);
    }

    @Transactional(readOnly = true)
    public Optional<CanonicalValidationResultDto> getLatestValidation(UUID merchantId, String entityType, UUID entityId) {
        return recordRepository
                .findTopByMerchantIdAndEntityTypeAndEntityIdOrderByValidatedAtDesc(merchantId, entityType, entityId)
                .map(this::toDto);
    }

    private int computeCompletenessScore(CanonicalOrderCandidate c) {
        int score = 0;
        if (c.customer() != null) {
            if (c.customer().fullName() != null && !c.customer().fullName().isBlank()) score += 10;
            if ((c.customer().normalizedPhone() != null && !c.customer().normalizedPhone().isBlank())
                    || (c.customer().rawPhone() != null && !c.customer().rawPhone().isBlank())) score += 20;
        }
        if (c.shippingAddress() != null) {
            if (c.shippingAddress().addressLine1() != null && !c.shippingAddress().addressLine1().isBlank()) score += 15;
            if (c.shippingAddress().city() != null && !c.shippingAddress().city().isBlank()) score += 10;
            if (c.shippingAddress().state() != null && !c.shippingAddress().state().isBlank()) score += 5;
            if (c.shippingAddress().pincode() != null && !c.shippingAddress().pincode().isBlank()) score += 15;
            if (c.shippingAddress().landmark() != null && !c.shippingAddress().landmark().isBlank()) score += 5;
        }
        if (c.items() != null && !c.items().isEmpty()) score += 15;
        if (c.financials() != null && c.financials().paymentMode() != null
                && !"UNKNOWN".equals(c.financials().paymentMode().name())) score += 5;
        return Math.min(100, score);
    }

    private List<Map<String, Object>> toIssueMaps(List<ValidationIssueItem> list) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (ValidationIssueItem item : list) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("validator", item.validator());
            m.put("field", item.field());
            m.put("code", item.code());
            m.put("message", item.message());
            m.put("severity", item.severity());
            out.add(m);
        }
        return out;
    }

    private List<Map<String, Object>> toFieldMaps(List<FieldValidationResultDto> list) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (FieldValidationResultDto f : list) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("field", f.field());
            m.put("value", f.value());
            m.put("normalizedValue", f.normalizedValue());
            m.put("verificationState", f.verificationState().name());
            m.put("source", f.source());
            m.put("confidence", f.confidence());
            m.put("requiresMerchantApproval", f.requiresMerchantApproval());
            m.put("note", f.note());
            out.add(m);
        }
        return out;
    }

    private List<Map<String, Object>> toDuplicateMaps(List<DuplicateWarningItem> list) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (DuplicateWarningItem d : list) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("matchType", d.matchType());
            m.put("existingOrderId", d.existingOrderId() != null ? d.existingOrderId().toString() : null);
            m.put("existingOrderNumber", d.existingOrderNumber());
            m.put("reason", d.reason());
            m.put("severity", d.severity());
            out.add(m);
        }
        return out;
    }

    private CanonicalValidationResultDto toDto(CanonicalValidationRecord r) {
        List<ValidationIssueItem> errs = r.getErrorsJson().stream()
                .map(m -> new ValidationIssueItem(
                        str(m.get("validator")), str(m.get("field")), str(m.get("code")),
                        str(m.get("message")), str(m.get("severity"))))
                .toList();
        List<ValidationIssueItem> warns = r.getWarningsJson().stream()
                .map(m -> new ValidationIssueItem(
                        str(m.get("validator")), str(m.get("field")), str(m.get("code")),
                        str(m.get("message")), str(m.get("severity"))))
                .toList();
        List<FieldValidationResultDto> fields = r.getFieldResultsJson().stream()
                .map(m -> new FieldValidationResultDto(
                        str(m.get("field")),
                        str(m.get("value")),
                        str(m.get("normalizedValue")),
                        FieldVerificationState.valueOf(str(m.get("verificationState"))),
                        str(m.get("source")),
                        m.get("confidence") instanceof Number n ? n.doubleValue() : null,
                        Boolean.TRUE.equals(m.get("requiresMerchantApproval")),
                        str(m.get("note"))))
                .toList();
        List<DuplicateWarningItem> dups = r.getDuplicateWarningsJson().stream()
                .map(m -> new DuplicateWarningItem(
                        str(m.get("matchType")),
                        m.get("existingOrderId") != null ? UUID.fromString(str(m.get("existingOrderId"))) : null,
                        str(m.get("existingOrderNumber")),
                        str(m.get("reason")),
                        str(m.get("severity"))))
                .toList();

        return new CanonicalValidationResultDto(
                r.getId(), r.getEntityType(), r.getEntityId(), r.getSourceType(),
                r.getOverallStatus(), r.getCompletenessScore(), errs, warns, fields, dups,
                r.isRequiresMerchantReview(), r.getValidatedAt());
    }

    private String str(Object o) {
        return o == null ? null : String.valueOf(o);
    }
}
