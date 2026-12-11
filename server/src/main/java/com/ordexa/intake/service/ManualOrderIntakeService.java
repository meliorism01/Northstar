package com.ordexa.intake.service;

import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.intake.adapter.ManualOrderAdapter;
import com.ordexa.intake.adapter.OrderSourceAdapter.AdapterContext;
import com.ordexa.intake.adapter.OrderSourceAdapter.AdapterParseResult;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalCustomerData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.dto.IntakeDtos.ManualOrderIntakeRequest;
import com.ordexa.intake.dto.IntakeDtos.ManualOrderIntakeResponse;
import com.ordexa.intake.dto.IntakeDtos.OrderDraftDetailDto;
import com.ordexa.intake.dto.IntakeDtos.ValidationIssueDto;
import com.ordexa.intake.entity.OrderDraft;
import com.ordexa.intake.normalization.OrderNormalizationService;
import com.ordexa.intake.service.CanonicalOrderIngestionService.IngestionOutcome;
import com.ordexa.intake.validation.OrderValidationEngine;
import com.ordexa.intake.validation.OrderValidationEngine.OrderValidationReport;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class ManualOrderIntakeService {

    private final ManualOrderAdapter manualOrderAdapter;
    private final OrderNormalizationService normalizationService;
    private final OrderValidationEngine validationEngine;
    private final CanonicalOrderIngestionService canonicalIngestionService;
    private final OrderDraftService orderDraftService;
    private final CustomerRepository customerRepository;

    public ManualOrderIntakeService(
            ManualOrderAdapter manualOrderAdapter,
            OrderNormalizationService normalizationService,
            OrderValidationEngine validationEngine,
            CanonicalOrderIngestionService canonicalIngestionService,
            OrderDraftService orderDraftService,
            CustomerRepository customerRepository) {
        this.manualOrderAdapter = manualOrderAdapter;
        this.normalizationService = normalizationService;
        this.validationEngine = validationEngine;
        this.canonicalIngestionService = canonicalIngestionService;
        this.orderDraftService = orderDraftService;
        this.customerRepository = customerRepository;
    }

    @Transactional
    public ManualOrderIntakeResponse submitManualOrder(ManualOrderIntakeRequest request, String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();

        AdapterParseResult parsed = manualOrderAdapter.parse(
                new AdapterContext(ctx.merchantId(), null, null, null, "manual-ui"),
                request);
        if (!parsed.parsed()) {
            throw new OrdexaException(
                    parsed.errors().isEmpty() ? "Invalid manual order input" : parsed.errors().get(0).message(),
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.BAD_REQUEST);
        }

        CanonicalOrderCandidate candidate = normalizationService.normalize(parsed.rawOrder());
        candidate = hydrateExistingCustomerIfSelected(ctx.merchantId(), candidate);

        if (Boolean.TRUE.equals(request.saveAsDraft())) {
            Map<String, Object> provenance = new LinkedHashMap<>();
            provenance.put("draftOrigin", Map.of("origin", "MERCHANT_MANUAL_DRAFT", "confidence", 1.0));
            OrderDraft draft = orderDraftService.createDraftFromCandidate(
                    ctx.merchantId(),
                    OrderSource.MANUAL,
                    null,
                    null,
                    candidate,
                    false,
                    false,
                    "MERCHANT_MANUAL_ENTRY",
                    provenance);
            OrderDraftDetailDto draftDto = orderDraftService.toDetailDto(draft);
            return new ManualOrderIntakeResponse(true, draftDto, null, null, draftDto.validationIssues());
        }

        OrderValidationReport report = validationEngine.validate(candidate, ctx.merchantId());
        List<ValidationIssueDto> issues = report.nonValidIssues().stream()
                .map(i -> new ValidationIssueDto(i.validatorName(), i.field(), i.state().name(), i.code(), i.message()))
                .toList();

        IngestionOutcome outcome = canonicalIngestionService.ingestValidatedOrder(
                candidate,
                ctx.merchantId(),
                ctx.userId(),
                ctx.fullName(),
                null,
                false,
                clientIp);

        return new ManualOrderIntakeResponse(
                false,
                null,
                outcome.orderDetail(),
                outcome.rtoAssessment(),
                issues);
    }

    private CanonicalOrderCandidate hydrateExistingCustomerIfSelected(
            java.util.UUID merchantId,
            CanonicalOrderCandidate candidate) {
        if (candidate.customer().existingCustomerId() == null) {
            return candidate;
        }
        Customer existing = customerRepository.findByIdAndMerchantId(candidate.customer().existingCustomerId(), merchantId)
                .orElseThrow(() -> new OrdexaException(
                        "Selected existing customer does not belong to active merchant workspace",
                        ErrorCode.RESOURCE_NOT_FOUND,
                        HttpStatus.NOT_FOUND));

        String resolvedName = candidate.customer().fullName() != null
                ? candidate.customer().fullName()
                : existing.getFullName();
        String resolvedPhone = candidate.customer().normalizedPhone() != null
                ? candidate.customer().normalizedPhone()
                : existing.getPhoneNumber();
        String resolvedEmail = candidate.customer().email() != null
                ? candidate.customer().email()
                : existing.getEmail();

        CanonicalCustomerData enrichedCustomer = new CanonicalCustomerData(
                existing.getId(),
                existing.getExternalCustomerId(),
                resolvedName,
                resolvedPhone,
                resolvedPhone,
                resolvedEmail,
                OrderSource.MANUAL);

        return new CanonicalOrderCandidate(
                candidate.merchantId(),
                candidate.sourceMetadata(),
                enrichedCustomer,
                candidate.shippingAddress(),
                candidate.billingAddress(),
                candidate.items(),
                candidate.financials(),
                candidate.fulfillmentStatus(),
                candidate.lifecycleStatus(),
                candidate.orderNotes(),
                candidate.customerInstructions());
    }
}
