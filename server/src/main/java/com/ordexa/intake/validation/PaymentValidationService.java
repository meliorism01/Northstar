package com.ordexa.intake.validation;

import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalFinancialData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.model.IntakeEnums.CanonicalPaymentMode;
import com.ordexa.intake.model.IntakeEnums.FieldVerificationState;
import com.ordexa.intake.validation.CanonicalValidationDtos.FieldValidationResultDto;
import com.ordexa.intake.validation.CanonicalValidationDtos.ValidationIssueItem;
import com.ordexa.order.entity.PaymentStatus;
import java.util.List;
import org.springframework.stereotype.Service;

/**
 * Keeps payment preference, payment method, payment status, and payment confirmation strictly separate.
 */
@Service
public class PaymentValidationService {

    public void validate(
            CanonicalOrderCandidate candidate,
            String sourceLabel,
            Double aiConfidence,
            boolean isAiExtracted,
            List<ValidationIssueItem> errors,
            List<ValidationIssueItem> warnings,
            List<FieldValidationResultDto> fieldResults) {

        CanonicalFinancialData fin = candidate.financials();
        CanonicalPaymentMode mode = fin != null && fin.paymentMode() != null
                ? fin.paymentMode()
                : CanonicalPaymentMode.UNKNOWN;

        if (mode == CanonicalPaymentMode.UNKNOWN) {
            warnings.add(new ValidationIssueItem(
                    "PaymentValidationService",
                    "paymentMode",
                    "PAYMENT_MODE_UNKNOWN",
                    "Payment mode (COD / Prepaid) is unknown and requires merchant confirmation.",
                    "MEDIUM"));
            fieldResults.add(new FieldValidationResultDto(
                    "paymentMode", "UNKNOWN", null, FieldVerificationState.NEEDS_REVIEW,
                    sourceLabel, aiConfidence, true, "Never silently coerced to COD"));
        } else {
            fieldResults.add(new FieldValidationResultDto(
                    "paymentMode",
                    mode.name(),
                    mode.name(),
                    isAiExtracted ? FieldVerificationState.AI_EXTRACTED : FieldVerificationState.DETERMINISTICALLY_VALIDATED,
                    sourceLabel,
                    aiConfidence,
                    isAiExtracted,
                    "Payment preference/method parsed; transaction settlement remains separate."));
        }

        if (fin != null && fin.paymentStatus() == PaymentStatus.PAID && mode == CanonicalPaymentMode.COD) {
            warnings.add(new ValidationIssueItem(
                    "PaymentValidationService",
                    "paymentStatus",
                    "COD_MARKED_PAID_CONFLICT",
                    "Order is marked COD with paymentStatus=PAID; verify whether advance payment was actually settled.",
                    "HIGH"));
        }
    }
}
