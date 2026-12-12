package com.ordexa.intake.validation;

import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalFinancialData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderItemData;
import com.ordexa.intake.validation.CanonicalValidationDtos.ValidationIssueItem;
import com.ordexa.intake.validation.PincodeLookupProvider.PincodeRegionInfo;
import java.math.BigDecimal;
import java.util.List;
import java.util.Optional;
import org.springframework.stereotype.Service;

@Service
public class CrossFieldConsistencyService {

    private final PincodeLookupProvider pincodeLookupProvider;

    public CrossFieldConsistencyService(PincodeLookupProvider pincodeLookupProvider) {
        this.pincodeLookupProvider = pincodeLookupProvider;
    }

    public void validate(
            CanonicalOrderCandidate candidate,
            List<ValidationIssueItem> errors,
            List<ValidationIssueItem> warnings) {

        CanonicalFinancialData fin = candidate.financials();
        BigDecimal total = fin != null ? fin.totalAmount() : null;

        if (candidate.items() != null && !candidate.items().isEmpty() && total != null) {
            BigDecimal computedSubtotal = BigDecimal.ZERO;
            boolean allPriced = true;
            for (CanonicalOrderItemData item : candidate.items()) {
                if (item.unitPrice() == null) {
                    allPriced = false;
                    break;
                }
                int qty = item.quantity() != null ? Math.max(1, item.quantity()) : 1;
                BigDecimal line = item.unitPrice().multiply(BigDecimal.valueOf(qty));
                if (item.discount() != null) {
                    line = line.subtract(item.discount());
                }
                computedSubtotal = computedSubtotal.add(line);
            }
            if (allPriced && total.compareTo(BigDecimal.ZERO) > 0) {
                BigDecimal ship = fin.shippingCharges() != null ? fin.shippingCharges() : BigDecimal.ZERO;
                BigDecimal disc = fin.discount() != null ? fin.discount() : BigDecimal.ZERO;
                BigDecimal tax = fin.taxAmount() != null ? fin.taxAmount() : BigDecimal.ZERO;
                BigDecimal expected = computedSubtotal.add(ship).add(tax).subtract(disc);
                if (expected.subtract(total).abs().compareTo(new BigDecimal("1.00")) > 0) {
                    warnings.add(new ValidationIssueItem(
                            "CrossFieldConsistencyService",
                            "totalAmount",
                            "ORDER_TOTAL_MISMATCH",
                            "Computed items+shipping+tax-discount (" + expected + ") differs from totalAmount (" + total + ").",
                            "MEDIUM"));
                }
            }
        }

        if (candidate.shippingAddress() != null && candidate.shippingAddress().pincode() != null) {
            Optional<PincodeRegionInfo> region = pincodeLookupProvider.lookup(candidate.shippingAddress().pincode());
            if (region.isPresent() && candidate.shippingAddress().state() != null
                    && !region.get().state().equalsIgnoreCase(candidate.shippingAddress().state().trim())) {
                warnings.add(new ValidationIssueItem(
                        "CrossFieldConsistencyService",
                        "shippingAddress.state",
                        "PIN_STATE_MISMATCH",
                        "Provided state '" + candidate.shippingAddress().state()
                                + "' differs from PIN region '" + region.get().state() + "'.",
                        "HIGH"));
            }
        }
    }
}
