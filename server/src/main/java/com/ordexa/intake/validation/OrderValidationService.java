package com.ordexa.intake.validation;

import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalFinancialData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.validation.CanonicalValidationDtos.ValidationIssueItem;
import java.math.BigDecimal;
import java.util.List;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;

@Service
public class OrderValidationService {

    private static final Pattern ISO_CURRENCY = Pattern.compile("^[A-Z]{3}$");

    public void validate(
            CanonicalOrderCandidate candidate,
            List<ValidationIssueItem> errors,
            List<ValidationIssueItem> warnings) {

        if (candidate.sourceMetadata() == null || candidate.sourceMetadata().sourceType() == null) {
            errors.add(new ValidationIssueItem(
                    "OrderValidationService", "sourceType", "SOURCE_TYPE_MISSING", "Order source channel is required.", "HIGH"));
        }

        CanonicalFinancialData fin = candidate.financials();
        String currency = fin != null ? fin.currency() : null;
        if (currency == null || !ISO_CURRENCY.matcher(currency.trim()).matches()) {
            warnings.add(new ValidationIssueItem(
                    "OrderValidationService", "currency", "CURRENCY_UNSPECIFIED", "Currency missing or non-ISO; INR expected for Indian D2C orders.", "LOW"));
        }

        BigDecimal total = fin != null ? fin.totalAmount() : null;
        if (total != null && total.compareTo(BigDecimal.ZERO) < 0) {
            errors.add(new ValidationIssueItem(
                    "OrderValidationService", "totalAmount", "TOTAL_NEGATIVE", "Order total amount cannot be negative.", "HIGH"));
        } else if (total == null || total.compareTo(BigDecimal.ZERO) == 0) {
            warnings.add(new ValidationIssueItem(
                    "OrderValidationService", "totalAmount", "TOTAL_UNCONFIRMED", "Order total is missing or zero; merchant confirmation required.", "MEDIUM"));
        }

        if (fin != null && fin.shippingCharges() != null && fin.shippingCharges().compareTo(BigDecimal.ZERO) < 0) {
            errors.add(new ValidationIssueItem(
                    "OrderValidationService", "shippingCharges", "SHIPPING_NEGATIVE", "Shipping charges cannot be negative.", "HIGH"));
        }
        if (fin != null && fin.discount() != null && fin.discount().compareTo(BigDecimal.ZERO) < 0) {
            errors.add(new ValidationIssueItem(
                    "OrderValidationService", "discount", "DISCOUNT_NEGATIVE", "Discount amount cannot be negative.", "HIGH"));
        }
    }
}
