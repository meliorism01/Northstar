package com.ordexa.intake.validation;

import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderItemData;
import com.ordexa.intake.model.IntakeEnums.FieldVerificationState;
import com.ordexa.intake.validation.CanonicalValidationDtos.FieldValidationResultDto;
import com.ordexa.intake.validation.CanonicalValidationDtos.ValidationIssueItem;
import java.math.BigDecimal;
import java.util.List;
import org.springframework.stereotype.Service;

@Service
public class ProductValidationService {

    public void validate(
            List<CanonicalOrderItemData> items,
            boolean socialCommerceFreeTextAllowed,
            String sourceLabel,
            Double aiConfidence,
            boolean isAiExtracted,
            List<ValidationIssueItem> errors,
            List<ValidationIssueItem> warnings,
            List<FieldValidationResultDto> fieldResults) {

        if (items == null || items.isEmpty()) {
            errors.add(new ValidationIssueItem(
                    "ProductValidationService",
                    "items",
                    "ORDER_ITEMS_EMPTY",
                    "At least one order line item is required.",
                    "HIGH"));
            return;
        }

        for (int i = 0; i < items.size(); i++) {
            CanonicalOrderItemData item = items.get(i);
            String prefix = "items[" + i + "]";

            if (item.productName() == null || item.productName().isBlank()) {
                errors.add(new ValidationIssueItem(
                        "ProductValidationService",
                        prefix + ".productName",
                        "PRODUCT_NAME_MISSING",
                        "Product name is missing on item #" + (i + 1),
                        "HIGH"));
            } else {
                fieldResults.add(new FieldValidationResultDto(
                        prefix + ".productName",
                        item.productName(),
                        item.productName().trim(),
                        isAiExtracted ? FieldVerificationState.AI_EXTRACTED : FieldVerificationState.DETERMINISTICALLY_VALIDATED,
                        sourceLabel,
                        aiConfidence,
                        isAiExtracted,
                        (item.sku() == null || item.sku().isBlank()) && socialCommerceFreeTextAllowed
                                ? "Free-text social-commerce product accepted without formal SKU."
                                : "Catalogue/structured product name present."));
            }

            if (item.quantity() == null || item.quantity() <= 0) {
                errors.add(new ValidationIssueItem(
                        "ProductValidationService",
                        prefix + ".quantity",
                        "ITEM_QUANTITY_INVALID",
                        "Quantity must be greater than zero for " + item.productName(),
                        "HIGH"));
            }

            if (item.unitPrice() != null && item.unitPrice().compareTo(BigDecimal.ZERO) < 0) {
                errors.add(new ValidationIssueItem(
                        "ProductValidationService",
                        prefix + ".unitPrice",
                        "ITEM_PRICE_NEGATIVE",
                        "Unit price cannot be negative for " + item.productName(),
                        "HIGH"));
            } else if (item.unitPrice() == null || item.unitPrice().compareTo(BigDecimal.ZERO) == 0) {
                warnings.add(new ValidationIssueItem(
                        "ProductValidationService",
                        prefix + ".unitPrice",
                        "ITEM_PRICE_UNCONFIRMED",
                        "Unit price is missing or 0 for " + item.productName() + "; merchant confirmation required.",
                        "MEDIUM"));
            }
        }
    }
}
