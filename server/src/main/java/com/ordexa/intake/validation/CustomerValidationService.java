package com.ordexa.intake.validation;

import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalCustomerData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.model.IntakeEnums.FieldVerificationState;
import com.ordexa.intake.validation.CanonicalValidationDtos.FieldValidationResultDto;
import com.ordexa.intake.validation.CanonicalValidationDtos.ValidationIssueItem;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;

@Service
public class CustomerValidationService {

    private static final Pattern EMAIL_PATTERN = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$");
    private static final Pattern INTL_E164 = Pattern.compile("^\\+[1-9][0-9]{7,14}$");

    private final CustomerRepository customerRepository;

    public CustomerValidationService(CustomerRepository customerRepository) {
        this.customerRepository = customerRepository;
    }

    public void validate(
            CanonicalOrderCandidate candidate,
            UUID expectedMerchantId,
            String sourceLabel,
            Double aiConfidence,
            boolean isAiExtracted,
            List<ValidationIssueItem> errors,
            List<ValidationIssueItem> warnings,
            List<FieldValidationResultDto> fieldResults) {

        if (candidate.merchantId() == null || !candidate.merchantId().equals(expectedMerchantId)) {
            errors.add(new ValidationIssueItem(
                    "CustomerValidationService",
                    "merchantId",
                    "MERCHANT_MISMATCH",
                    "Candidate merchantId does not match authenticated merchant workspace.",
                    "HIGH"));
        }

        CanonicalCustomerData cust = candidate.customer();
        String name = cust != null && cust.fullName() != null ? cust.fullName().trim() : null;
        if (name == null || name.isBlank()) {
            warnings.add(new ValidationIssueItem(
                    "CustomerValidationService",
                    "customer.name",
                    "CUSTOMER_NAME_MISSING",
                    "Customer name is missing.",
                    "MEDIUM"));
            fieldResults.add(new FieldValidationResultDto(
                    "customer.name", null, null, FieldVerificationState.NEEDS_REVIEW,
                    sourceLabel, aiConfidence, true, "Missing customer name"));
        } else {
            fieldResults.add(new FieldValidationResultDto(
                    "customer.name", name, name,
                    isAiExtracted ? FieldVerificationState.AI_EXTRACTED : FieldVerificationState.DETERMINISTICALLY_VALIDATED,
                    sourceLabel, aiConfidence, isAiExtracted, "Customer name present"));
        }

        String rawPhone = cust != null ? cust.rawPhone() : null;
        String normalizedPhone = cust != null ? cust.normalizedPhone() : null;
        boolean intlValid = rawPhone != null && INTL_E164.matcher(rawPhone.trim().replaceAll("[\\s-]", "")).matches();
        if ((rawPhone == null || rawPhone.isBlank()) && (normalizedPhone == null || normalizedPhone.isBlank())) {
            errors.add(new ValidationIssueItem(
                    "CustomerValidationService",
                    "customer.phone",
                    "CUSTOMER_PHONE_MISSING",
                    "Customer phone number is required.",
                    "HIGH"));
            fieldResults.add(new FieldValidationResultDto(
                    "customer.phone", null, null, FieldVerificationState.NEEDS_REVIEW,
                    sourceLabel, aiConfidence, true, "Missing phone number"));
        } else if (normalizedPhone == null && !intlValid) {
            errors.add(new ValidationIssueItem(
                    "CustomerValidationService",
                    "customer.phone",
                    "CUSTOMER_PHONE_INVALID",
                    "Phone number '" + rawPhone + "' failed Indian 10-digit / E.164 format check.",
                    "HIGH"));
            fieldResults.add(new FieldValidationResultDto(
                    "customer.phone", rawPhone, null, FieldVerificationState.NEEDS_REVIEW,
                    sourceLabel, aiConfidence, true, "Invalid phone syntax"));
        } else {
            String finalNorm = normalizedPhone != null ? normalizedPhone : rawPhone.trim().replaceAll("[\\s-]", "");
            Optional<Customer> existing = customerRepository.findByMerchantIdAndPhoneNumber(expectedMerchantId, finalNorm);
            String note = existing.isPresent()
                    ? "Format valid; matches existing merchant customer (" + existing.get().getId() + "). Reachability not externally verified."
                    : "Format valid; new customer candidate. Reachability not externally verified.";
            fieldResults.add(new FieldValidationResultDto(
                    "customer.phone", rawPhone != null ? rawPhone : finalNorm, finalNorm,
                    FieldVerificationState.DETERMINISTICALLY_VALIDATED,
                    sourceLabel, aiConfidence, isAiExtracted, note));
        }

        String email = cust != null ? cust.email() : null;
        if (email != null && !email.isBlank() && !EMAIL_PATTERN.matcher(email.trim()).matches()) {
            warnings.add(new ValidationIssueItem(
                    "CustomerValidationService",
                    "customer.email",
                    "CUSTOMER_EMAIL_INVALID",
                    "Customer email format appears invalid.",
                    "LOW"));
        }
    }
}
