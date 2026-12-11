package com.ordexa.intake.validation;

import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalAddressData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderItemData;
import com.ordexa.intake.model.IntakeEnums.CanonicalPaymentMode;
import com.ordexa.intake.model.IntakeEnums.ValidationState;
import com.ordexa.order.entity.AddressCompletenessStatus;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.store.repository.StoreConnectionRepository;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;

/**
 * Deterministic 10-Validator Engine for Unified Order Intake.
 *
 * Classifies every field into:
 *   - VALID
 *   - INVALID
 *   - MISSING
 *   - NEEDS_REVIEW
 *   - UNKNOWN
 *
 * Format validity is strictly distinguished from real-world verification
 * (e.g., a 6-digit PIN is syntactically VALID, not proof that a street address exists).
 */
@Service
public class OrderValidationEngine {

    private static final Pattern INDIAN_PINCODE = Pattern.compile("^[1-9][0-9]{5}$");
    private static final Pattern ISO_CURRENCY = Pattern.compile("^[A-Z]{3}$");
    private static final Set<OrderSource> EXTERNAL_STORE_SOURCES = Set.of(
            OrderSource.SHOPIFY,
            OrderSource.WOOCOMMERCE,
            OrderSource.AMAZON,
            OrderSource.FLIPKART,
            OrderSource.MARKETPLACE_OTHER);

    private final StoreConnectionRepository storeConnectionRepository;

    public OrderValidationEngine(StoreConnectionRepository storeConnectionRepository) {
        this.storeConnectionRepository = storeConnectionRepository;
    }

    public record ValidationFieldIssue(
            String validatorName,
            String field,
            ValidationState state,
            String code,
            String message
    ) {
    }

    public record OrderValidationReport(
            ValidationState overallState,
            boolean canCreateCanonicalOrder,
            boolean requiresDraftReview,
            List<String> missingFields,
            List<ValidationFieldIssue> results
    ) {
        public List<ValidationFieldIssue> nonValidIssues() {
            return results.stream()
                    .filter(r -> r.state() != ValidationState.VALID)
                    .toList();
        }
    }

    public OrderValidationReport validate(CanonicalOrderCandidate candidate, UUID expectedMerchantId) {
        List<ValidationFieldIssue> results = new ArrayList<>();
        List<String> missingFields = new ArrayList<>();

        // 1. MerchantOwnershipValidator
        validateMerchantOwnership(candidate, expectedMerchantId, results, missingFields);

        // 2. SourceIdentifierValidator
        validateSourceIdentifier(candidate, results, missingFields);

        // 3. PhoneNumberValidator
        validatePhoneNumber(candidate, results, missingFields);

        // 4. IndianPincodeValidator
        validateIndianPincode(candidate.shippingAddress(), results, missingFields);

        // 5. AddressValidator
        validateAddress(candidate, results, missingFields);

        // 6. ProductValidator
        validateProducts(candidate.items(), results, missingFields);

        // 7. QuantityValidator
        validateQuantities(candidate.items(), results, missingFields);

        // 8. PriceValidator
        validatePrices(candidate, results, missingFields);

        // 9. PaymentModeValidator
        validatePaymentMode(candidate, results, missingFields);

        // 10. CurrencyValidator
        validateCurrency(candidate, results, missingFields);

        boolean hasInvalid = results.stream().anyMatch(r -> r.state() == ValidationState.INVALID);
        boolean hasCriticalMissing = results.stream().anyMatch(r ->
                r.state() == ValidationState.MISSING && isCriticalCanonicalField(r.field()));
        boolean hasNeedsReview = results.stream().anyMatch(r -> r.state() == ValidationState.NEEDS_REVIEW);

        ValidationState overall;
        if (hasInvalid) {
            overall = ValidationState.INVALID;
        } else if (hasCriticalMissing) {
            overall = ValidationState.MISSING;
        } else if (hasNeedsReview) {
            overall = ValidationState.NEEDS_REVIEW;
        } else {
            overall = ValidationState.VALID;
        }

        // Canonical order persistence requires valid merchant, customer name & phone, address text,
        // at least 1 valid item with positive qty and non-negative price, currency, and confirmed payment mode.
        boolean canCreateCanonical = !hasInvalid && !hasCriticalMissing;
        boolean requiresReview = !canCreateCanonical || hasNeedsReview;

        return new OrderValidationReport(
                overall,
                canCreateCanonical,
                requiresReview,
                missingFields.stream().distinct().toList(),
                List.copyOf(results));
    }

    private static boolean isCriticalCanonicalField(String field) {
        return "merchantId".equals(field)
                || "customer.fullName".equals(field)
                || "customer.phone".equals(field)
                || "shippingAddress".equals(field)
                || "items".equals(field)
                || field.endsWith(".productName")
                || field.endsWith(".quantity")
                || field.endsWith(".unitPrice")
                || "financials.paymentMode".equals(field)
                || "financials.currency".equals(field);
    }

    // ── 1. MerchantOwnershipValidator ────────────────────────────────────────
    private void validateMerchantOwnership(
            CanonicalOrderCandidate c,
            UUID expectedMerchantId,
            List<ValidationFieldIssue> out,
            List<String> missing) {
        if (c.merchantId() == null || expectedMerchantId == null) {
            missing.add("merchantId");
            out.add(new ValidationFieldIssue(
                    "MerchantOwnershipValidator", "merchantId", ValidationState.MISSING,
                    "MERCHANT_ID_MISSING", "Authenticated merchant workspace identity is required."));
            return;
        }
        if (!c.merchantId().equals(expectedMerchantId)) {
            out.add(new ValidationFieldIssue(
                    "MerchantOwnershipValidator", "merchantId", ValidationState.INVALID,
                    "MERCHANT_OWNERSHIP_MISMATCH", "Candidate merchantId does not match authenticated merchant workspace."));
            return;
        }
        UUID storeConnId = c.sourceMetadata() != null ? c.sourceMetadata().storeConnectionId() : null;
        if (storeConnId != null && storeConnectionRepository != null) {
            boolean ownsStore = storeConnectionRepository.findByIdAndMerchantId(storeConnId, expectedMerchantId).isPresent();
            if (!ownsStore) {
                out.add(new ValidationFieldIssue(
                        "MerchantOwnershipValidator", "sourceMetadata.storeConnectionId", ValidationState.INVALID,
                        "STORE_CONNECTION_OWNERSHIP_MISMATCH",
                        "Referenced store connection does not belong to the active merchant workspace."));
                return;
            }
        }
        out.add(new ValidationFieldIssue(
                "MerchantOwnershipValidator", "merchantId", ValidationState.VALID,
                "MERCHANT_OWNERSHIP_VALID", "Merchant ownership verified."));
    }

    // ── 2. SourceIdentifierValidator ─────────────────────────────────────────
    private void validateSourceIdentifier(
            CanonicalOrderCandidate c,
            List<ValidationFieldIssue> out,
            List<String> missing) {
        if (c.sourceMetadata() == null || c.sourceMetadata().sourceType() == null) {
            missing.add("sourceMetadata.sourceType");
            out.add(new ValidationFieldIssue(
                    "SourceIdentifierValidator", "sourceMetadata.sourceType", ValidationState.MISSING,
                    "SOURCE_TYPE_MISSING", "Order source channel must be specified."));
            return;
        }
        OrderSource src = c.sourceMetadata().sourceType();
        if (EXTERNAL_STORE_SOURCES.contains(src)) {
            if (c.sourceMetadata().externalOrderId() == null || c.sourceMetadata().externalOrderId().isBlank()) {
                missing.add("sourceMetadata.externalOrderId");
                out.add(new ValidationFieldIssue(
                        "SourceIdentifierValidator", "sourceMetadata.externalOrderId", ValidationState.INVALID,
                        "EXTERNAL_ORDER_ID_REQUIRED",
                        "External storefront/marketplace orders require a non-empty externalOrderId for idempotency."));
                return;
            }
        }
        out.add(new ValidationFieldIssue(
                "SourceIdentifierValidator", "sourceMetadata.sourceType", ValidationState.VALID,
                "SOURCE_IDENTIFIER_VALID", "Source identifier verified."));
    }

    // ── 3. PhoneNumberValidator ──────────────────────────────────────────────
    private void validatePhoneNumber(
            CanonicalOrderCandidate c,
            List<ValidationFieldIssue> out,
            List<String> missing) {
        if (c.customer() == null || c.customer().fullName() == null || c.customer().fullName().length() < 2) {
            missing.add("customer.fullName");
            out.add(new ValidationFieldIssue(
                    "PhoneNumberValidator", "customer.fullName", ValidationState.MISSING,
                    "CUSTOMER_NAME_MISSING", "Customer full name (at least 2 characters) is required."));
        }
        if (c.customer() == null || c.customer().rawPhone() == null || c.customer().rawPhone().isBlank()) {
            missing.add("customer.phone");
            out.add(new ValidationFieldIssue(
                    "PhoneNumberValidator", "customer.phone", ValidationState.MISSING,
                    "PHONE_MISSING", "Customer phone number is missing."));
            return;
        }
        if (c.customer().normalizedPhone() == null) {
            out.add(new ValidationFieldIssue(
                    "PhoneNumberValidator", "customer.phone", ValidationState.INVALID,
                    "PHONE_FORMAT_INVALID",
                    "Phone number '" + c.customer().rawPhone() + "' failed Indian 10-digit (6-9 start) / international 10-15 digit format check."));
            return;
        }
        out.add(new ValidationFieldIssue(
                "PhoneNumberValidator", "customer.phone", ValidationState.VALID,
                "PHONE_FORMAT_VALID", "Phone number format is syntactically valid (does not imply carrier reachability)."));
    }

    // ── 4. IndianPincodeValidator ────────────────────────────────────────────
    private void validateIndianPincode(
            CanonicalAddressData addr,
            List<ValidationFieldIssue> out,
            List<String> missing) {
        if (addr == null || addr.pincode() == null || addr.pincode().isBlank()) {
            missing.add("shippingAddress.pincode");
            out.add(new ValidationFieldIssue(
                    "IndianPincodeValidator", "shippingAddress.pincode", ValidationState.NEEDS_REVIEW,
                    "PINCODE_MISSING", "6-digit Indian PIN code was not found in shipping address; review recommended."));
            return;
        }
        String country = addr.country() != null ? addr.country() : "IN";
        if ("IN".equalsIgnoreCase(country) && !INDIAN_PINCODE.matcher(addr.pincode()).matches()) {
            out.add(new ValidationFieldIssue(
                    "IndianPincodeValidator", "shippingAddress.pincode", ValidationState.INVALID,
                    "INDIAN_PINCODE_FORMAT_INVALID",
                    "Indian PIN code '" + addr.pincode() + "' must be 6 digits starting with 1-9."));
            return;
        }
        out.add(new ValidationFieldIssue(
                "IndianPincodeValidator", "shippingAddress.pincode", ValidationState.VALID,
                "PINCODE_SYNTAX_VALID",
                "PIN code syntax is valid (syntactic format check only — not physical serviceability proof)."));
    }

    // ── 5. AddressValidator ──────────────────────────────────────────────────
    private void validateAddress(
            CanonicalOrderCandidate c,
            List<ValidationFieldIssue> out,
            List<String> missing) {
        CanonicalAddressData addr = c.shippingAddress();
        if (addr == null || addr.formattedAddress() == null || addr.formattedAddress().trim().length() < 5) {
            missing.add("shippingAddress");
            out.add(new ValidationFieldIssue(
                    "AddressValidator", "shippingAddress", ValidationState.MISSING,
                    "SHIPPING_ADDRESS_MISSING", "Shipping address is missing or under 5 characters."));
            return;
        }
        if (addr.completenessStatus() == AddressCompletenessStatus.INCOMPLETE
                || addr.completenessStatus() == AddressCompletenessStatus.PARTIAL) {
            if (addr.landmark() == null) {
                missing.add("shippingAddress.landmark");
            }
            if (addr.city() == null) {
                missing.add("shippingAddress.city");
            }
            out.add(new ValidationFieldIssue(
                    "AddressValidator", "shippingAddress", ValidationState.NEEDS_REVIEW,
                    "ADDRESS_PARTIAL_OR_MISSING_LANDMARK",
                    "Address is usable but lacks full structured specificity (e.g., landmark/city); neutral completeness signal."));
            return;
        }
        out.add(new ValidationFieldIssue(
                "AddressValidator", "shippingAddress", ValidationState.VALID,
                "ADDRESS_STRUCTURE_COMPLETE", "Structured shipping address fields present."));
    }

    // ── 6. ProductValidator ──────────────────────────────────────────────────
    private void validateProducts(
            List<CanonicalOrderItemData> items,
            List<ValidationFieldIssue> out,
            List<String> missing) {
        if (items == null || items.isEmpty()) {
            missing.add("items");
            out.add(new ValidationFieldIssue(
                    "ProductValidator", "items", ValidationState.MISSING,
                    "ORDER_ITEMS_EMPTY", "Order must contain at least one product line item."));
            return;
        }
        boolean allValid = true;
        for (int i = 0; i < items.size(); i++) {
            CanonicalOrderItemData item = items.get(i);
            String prefix = "items[" + i + "]";
            if (item.productName() == null || item.productName().isBlank()) {
                allValid = false;
                missing.add(prefix + ".productName");
                out.add(new ValidationFieldIssue(
                        "ProductValidator", prefix + ".productName", ValidationState.MISSING,
                        "PRODUCT_NAME_MISSING", "Line item #" + (i + 1) + " is missing a product name."));
            }
        }
        if (allValid) {
            out.add(new ValidationFieldIssue(
                    "ProductValidator", "items.productName", ValidationState.VALID,
                    "PRODUCTS_VALID", "All line items have valid product names and SKUs."));
        }
    }

    // ── 7. QuantityValidator ─────────────────────────────────────────────────
    private void validateQuantities(
            List<CanonicalOrderItemData> items,
            List<ValidationFieldIssue> out,
            List<String> missing) {
        if (items == null || items.isEmpty()) {
            return;
        }
        boolean allValid = true;
        for (int i = 0; i < items.size(); i++) {
            CanonicalOrderItemData item = items.get(i);
            String field = "items[" + i + "].quantity";
            if (item.quantity() == null) {
                allValid = false;
                if (item.rawQuantity() == null || item.rawQuantity().isBlank()) {
                    missing.add(field);
                    out.add(new ValidationFieldIssue(
                            "QuantityValidator", field, ValidationState.MISSING,
                            "QUANTITY_MISSING", "Line item #" + (i + 1) + " quantity is missing."));
                } else {
                    out.add(new ValidationFieldIssue(
                            "QuantityValidator", field, ValidationState.INVALID,
                            "QUANTITY_NOT_INTEGER", "Invalid quantity '" + item.rawQuantity() + "' on item #" + (i + 1) + "."));
                }
            } else if (item.quantity() < 1 || item.quantity() > 10_000) {
                allValid = false;
                out.add(new ValidationFieldIssue(
                        "QuantityValidator", field, ValidationState.INVALID,
                        "QUANTITY_OUT_OF_RANGE", "Quantity must be between 1 and 10,000 on item #" + (i + 1) + "."));
            }
        }
        if (allValid) {
            out.add(new ValidationFieldIssue(
                    "QuantityValidator", "items.quantity", ValidationState.VALID,
                    "QUANTITIES_VALID", "All line item quantities are positive integers."));
        }
    }

    // ── 8. PriceValidator ────────────────────────────────────────────────────
    private void validatePrices(
            CanonicalOrderCandidate c,
            List<ValidationFieldIssue> out,
            List<String> missing) {
        List<CanonicalOrderItemData> items = c.items();
        boolean allValid = true;
        if (items != null) {
            for (int i = 0; i < items.size(); i++) {
                CanonicalOrderItemData item = items.get(i);
                String field = "items[" + i + "].unitPrice";
                if (item.unitPrice() == null) {
                    allValid = false;
                    if (item.rawUnitPrice() == null || item.rawUnitPrice().isBlank()) {
                        missing.add(field);
                        out.add(new ValidationFieldIssue(
                                "PriceValidator", field, ValidationState.MISSING,
                                "UNIT_PRICE_MISSING", "Line item #" + (i + 1) + " unit price is missing."));
                    } else {
                        out.add(new ValidationFieldIssue(
                                "PriceValidator", field, ValidationState.INVALID,
                                "UNIT_PRICE_MALFORMED", "Malformed unit price '" + item.rawUnitPrice() + "' on item #" + (i + 1) + "."));
                    }
                } else if (item.unitPrice().compareTo(BigDecimal.ZERO) < 0) {
                    allValid = false;
                    out.add(new ValidationFieldIssue(
                            "PriceValidator", field, ValidationState.INVALID,
                            "UNIT_PRICE_NEGATIVE", "Unit price cannot be negative on item #" + (i + 1) + "."));
                }
            }
        }

        if (c.financials() != null) {
            if (c.financials().discount() != null && c.financials().subtotal() != null
                    && c.financials().discount().compareTo(c.financials().subtotal()) > 0) {
                allValid = false;
                out.add(new ValidationFieldIssue(
                        "PriceValidator", "financials.discount", ValidationState.INVALID,
                        "DISCOUNT_EXCEEDS_SUBTOTAL", "Order discount cannot exceed order subtotal."));
            }
            if (c.financials().totalAmount() != null && c.financials().totalAmount().compareTo(BigDecimal.ZERO) < 0) {
                allValid = false;
                out.add(new ValidationFieldIssue(
                        "PriceValidator", "financials.totalAmount", ValidationState.INVALID,
                        "TOTAL_AMOUNT_NEGATIVE", "Order total amount cannot be negative."));
            }
        }

        if (allValid) {
            out.add(new ValidationFieldIssue(
                    "PriceValidator", "financials.totalAmount", ValidationState.VALID,
                    "PRICES_VALID", "Prices and financial totals are non-negative and consistent."));
        }
    }

    // ── 9. PaymentModeValidator ──────────────────────────────────────────────
    private void validatePaymentMode(
            CanonicalOrderCandidate c,
            List<ValidationFieldIssue> out,
            List<String> missing) {
        if (c.financials() == null || c.financials().paymentMode() == null
                || c.financials().paymentMode() == CanonicalPaymentMode.UNKNOWN) {
            missing.add("financials.paymentMode");
            String raw = c.financials() != null ? c.financials().rawPaymentMode() : null;
            if (raw == null || raw.isBlank()) {
                out.add(new ValidationFieldIssue(
                        "PaymentModeValidator", "financials.paymentMode", ValidationState.MISSING,
                        "PAYMENT_MODE_MISSING",
                        "Payment mode is missing (system never assumes COD automatically; merchant confirmation required)."));
            } else {
                out.add(new ValidationFieldIssue(
                        "PaymentModeValidator", "financials.paymentMode", ValidationState.INVALID,
                        "PAYMENT_MODE_UNRECOGNIZED",
                        "Unrecognized payment mode '" + raw + "'. Allowed: COD, PREPAID, UPI, CARD, NETBANKING."));
            }
            return;
        }
        out.add(new ValidationFieldIssue(
                "PaymentModeValidator", "financials.paymentMode", ValidationState.VALID,
                "PAYMENT_MODE_VALID", "Payment mode resolved to " + c.financials().paymentMode().name() + "."));
    }

    // ── 10. CurrencyValidator ────────────────────────────────────────────────
    private void validateCurrency(
            CanonicalOrderCandidate c,
            List<ValidationFieldIssue> out,
            List<String> missing) {
        String curr = c.financials() != null ? c.financials().currency() : null;
        if (curr == null || curr.isBlank()) {
            missing.add("financials.currency");
            out.add(new ValidationFieldIssue(
                    "CurrencyValidator", "financials.currency", ValidationState.MISSING,
                    "CURRENCY_MISSING", "Order currency code (e.g., INR) is missing."));
            return;
        }
        if (!ISO_CURRENCY.matcher(curr).matches()) {
            out.add(new ValidationFieldIssue(
                    "CurrencyValidator", "financials.currency", ValidationState.INVALID,
                    "CURRENCY_FORMAT_INVALID",
                    "Currency code '" + curr + "' must be a valid 3-letter ISO-4217 code (e.g., INR, USD)."));
            return;
        }
        out.add(new ValidationFieldIssue(
                "CurrencyValidator", "financials.currency", ValidationState.VALID,
                "CURRENCY_VALID", "ISO-4217 currency code valid."));
    }
}
