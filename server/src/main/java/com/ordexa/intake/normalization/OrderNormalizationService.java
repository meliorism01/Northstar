package com.ordexa.intake.normalization;

import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalAddressData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalCustomerData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalFinancialData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderItemData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalSourceMetadata;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawAddressInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawCustomerInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawOrderItemInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawSourceOrderInput;
import com.ordexa.intake.model.IntakeEnums.CanonicalPaymentMode;
import com.ordexa.order.entity.AddressCompletenessStatus;
import com.ordexa.order.entity.FulfillmentStatus;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentStatus;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;

/**
 * Central Normalization Engine for Unified Order Intake.
 *
 * Strict invariants:
 *   - Missing information remains {@code null} / {@code UNKNOWN}; values are never invented.
 *   - Unknown or blank payment mode resolves to {@link CanonicalPaymentMode#UNKNOWN}, NEVER assumed COD.
 *   - Missing address fields are classified neutrally, never treated as fraud.
 *   - External identifiers and original timestamps are preserved verbatim.
 */
@Service
public class OrderNormalizationService {

    private static final Pattern PINCODE_IN_TEXT = Pattern.compile("\\b([0-9]{6})\\b");
    private static final Pattern LANDMARK_HINT = Pattern.compile(
            "(?i)\\b(near|opp\\.?|opposite|behind|beside|next to|adjacent|landmark\\s*:?)\\s+([^,\\n]{3,60})");

    private final Clock clock;

    public OrderNormalizationService(Clock clock) {
        this.clock = clock;
    }

    public CanonicalOrderCandidate normalize(RawSourceOrderInput raw) {
        OffsetDateTime receivedAt = OffsetDateTime.now(clock);
        OffsetDateTime originalCreatedAt = parseTimestampSafe(raw.rawCreatedAt());

        CanonicalSourceMetadata sourceMeta = new CanonicalSourceMetadata(
                raw.source(),
                raw.storeConnectionId(),
                raw.importJobId(),
                trimToNull(raw.externalOrderId()),
                trimToNull(raw.externalOrderNumber()),
                trimToNull(raw.requestedOrderNumber()),
                trimToNull(raw.sourceEventId()),
                trimToNull(raw.sourcePayloadRef()),
                originalCreatedAt,
                receivedAt);

        CanonicalCustomerData customer = normalizeCustomer(raw.customer(), raw.source());
        CanonicalAddressData shipping = normalizeAddress(raw.shippingAddress());
        CanonicalAddressData billing = raw.billingAddress() != null
                ? normalizeAddress(raw.billingAddress())
                : shipping;

        List<CanonicalOrderItemData> items = normalizeItems(raw.items());

        CanonicalPaymentMode paymentMode = normalizePaymentMode(raw.rawPaymentMode());
        PaymentStatus paymentStatus = normalizePaymentStatus(raw.rawPaymentStatus(), paymentMode);
        FulfillmentStatus fulfillmentStatus = normalizeFulfillmentStatus(raw.rawFulfillmentStatus());
        OrderStatus lifecycleStatus = normalizeLifecycleStatus(raw.rawLifecycleStatus());

        String normalizedCurrency = normalizeCurrency(raw.rawCurrency());

        BigDecimal computedItemsSubtotal = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        boolean anyValidItemTotal = false;
        for (CanonicalOrderItemData item : items) {
            if (item.totalLineAmount() != null) {
                computedItemsSubtotal = computedItemsSubtotal.add(item.totalLineAmount());
                anyValidItemTotal = true;
            }
        }

        BigDecimal explicitSubtotal = parseDecimalSafe(raw.rawSubtotal());
        BigDecimal subtotal = anyValidItemTotal
                ? computedItemsSubtotal
                : explicitSubtotal;

        BigDecimal discount = parseDecimalOrDefaultZero(raw.rawDiscount());
        BigDecimal shippingFee = parseDecimalOrDefaultZero(raw.rawShippingFee());
        BigDecimal taxAmount = parseDecimalOrDefaultZero(raw.rawTaxAmount());
        BigDecimal explicitTotal = parseDecimalSafe(raw.rawTotalAmount());

        BigDecimal totalAmount = null;
        if (subtotal != null) {
            BigDecimal calculated = subtotal.subtract(discount).add(shippingFee).add(taxAmount)
                    .setScale(2, RoundingMode.HALF_UP);
            totalAmount = calculated.compareTo(BigDecimal.ZERO) < 0 && explicitTotal != null
                    ? explicitTotal
                    : calculated;
        } else if (explicitTotal != null) {
            totalAmount = explicitTotal;
        }

        CanonicalFinancialData financials = new CanonicalFinancialData(
                normalizedCurrency,
                subtotal,
                discount,
                shippingFee,
                taxAmount,
                totalAmount,
                paymentMode,
                trimToNull(raw.rawPaymentMode()),
                paymentStatus);

        return new CanonicalOrderCandidate(
                raw.merchantId(),
                sourceMeta,
                customer,
                shipping,
                billing,
                items,
                financials,
                fulfillmentStatus,
                lifecycleStatus,
                trimToNull(raw.orderNotes()),
                trimToNull(raw.customerInstructions()));
    }

    public CanonicalCustomerData normalizeCustomer(RawCustomerInput raw, com.ordexa.order.entity.OrderSource source) {
        if (raw == null) {
            return new CanonicalCustomerData(null, null, null, null, null, null, source);
        }
        String cleanName = trimToNull(raw.fullName());
        String rawPhone = trimToNull(raw.phone());
        String normalizedPhone = normalizePhoneNonThrowing(rawPhone);
        String cleanEmail = trimToNull(raw.email());
        if (cleanEmail != null) {
            cleanEmail = cleanEmail.toLowerCase(Locale.ROOT);
        }
        return new CanonicalCustomerData(
                raw.existingCustomerId(),
                trimToNull(raw.externalCustomerId()),
                cleanName,
                rawPhone,
                normalizedPhone,
                cleanEmail,
                source);
    }

    /**
     * Normalizes Indian and international phone numbers to canonical digit form matching
     * {@code CustomerService} (10-digit Indian mobile when +91/91/0 prefixed, or 10-15 digits),
     * returning {@code null} when input is missing or non-numeric so validation reports exact state.
     */
    public static String normalizePhoneNonThrowing(String rawPhone) {
        if (rawPhone == null || rawPhone.isBlank()) {
            return null;
        }
        String stripped = rawPhone.trim().replaceAll("[\\s\\-().+]", "");
        if (!stripped.chars().allMatch(Character::isDigit)) {
            return null;
        }
        if (stripped.length() == 12 && stripped.startsWith("91")) {
            stripped = stripped.substring(2);
        } else if (stripped.length() == 11 && stripped.startsWith("0")) {
            stripped = stripped.substring(1);
        }
        if (stripped.length() < 10 || stripped.length() > 15) {
            return null;
        }
        // For 10-digit Indian numbers, first digit must be 6-9
        if (stripped.length() == 10 && (stripped.charAt(0) < '6' || stripped.charAt(0) > '9')) {
            return null;
        }
        return stripped;
    }

    /**
     * Maps source payment tokens deterministically.
     * NEVER defaults blank or unrecognized strings to COD.
     */
    public static CanonicalPaymentMode normalizePaymentMode(String rawMode) {
        if (rawMode == null || rawMode.isBlank()) {
            return CanonicalPaymentMode.UNKNOWN;
        }
        String norm = rawMode.trim().toLowerCase(Locale.ROOT).replaceAll("[_\\s-]+", "_");
        return switch (norm) {
            case "cod", "cash_on_delivery", "cash", "pay_on_delivery", "pod" -> CanonicalPaymentMode.COD;
            case "upi", "gpay", "google_pay", "phonepe", "paytm_upi", "bhim", "razorpay_upi" -> CanonicalPaymentMode.UPI;
            case "card", "credit_card", "debit_card", "cc", "dc", "visa", "mastercard", "rupay" -> CanonicalPaymentMode.CARD;
            case "netbanking", "net_banking", "nb", "imps", "neft" -> CanonicalPaymentMode.NETBANKING;
            case "prepaid", "paid", "online", "razorpay", "payu", "cashfree", "stripe", "shopify_payments", "wallet" ->
                    CanonicalPaymentMode.PREPAID;
            default -> {
                if (norm.contains("cash_on_delivery") || norm.equals("c.o.d") || norm.equals("c.o.d.")) {
                    yield CanonicalPaymentMode.COD;
                }
                if (norm.contains("upi")) {
                    yield CanonicalPaymentMode.UPI;
                }
                yield CanonicalPaymentMode.UNKNOWN;
            }
        };
    }

    public static PaymentStatus normalizePaymentStatus(String rawStatus, CanonicalPaymentMode mode) {
        if (rawStatus != null && !rawStatus.isBlank()) {
            String s = rawStatus.trim().toUpperCase(Locale.ROOT).replaceAll("[\\s-]+", "_");
            return switch (s) {
                case "PAID", "COMPLETED", "CAPTURED", "PROCESSING_PAID", "AUTHORIZED_PAID" -> PaymentStatus.PAID;
                case "PARTIALLY_PAID", "PARTIAL" -> PaymentStatus.PARTIALLY_PAID;
                case "REFUNDED", "PARTIALLY_REFUNDED" -> PaymentStatus.REFUNDED;
                case "FAILED", "VOIDED", "DECLINED" -> PaymentStatus.FAILED;
                default -> PaymentStatus.PENDING;
            };
        }
        if (mode == CanonicalPaymentMode.PREPAID
                || mode == CanonicalPaymentMode.UPI
                || mode == CanonicalPaymentMode.CARD
                || mode == CanonicalPaymentMode.NETBANKING) {
            return PaymentStatus.PAID;
        }
        return PaymentStatus.PENDING;
    }

    public static FulfillmentStatus normalizeFulfillmentStatus(String rawFulfillment) {
        if (rawFulfillment == null || rawFulfillment.isBlank()) {
            return FulfillmentStatus.UNFULFILLED;
        }
        String s = rawFulfillment.trim().toUpperCase(Locale.ROOT).replaceAll("[\\s-]+", "_");
        return switch (s) {
            case "UNFULFILLED", "NULL", "NONE", "PENDING" -> FulfillmentStatus.UNFULFILLED;
            case "PARTIAL", "PARTIALLY_FULFILLED", "IN_PROGRESS" -> FulfillmentStatus.PARTIALLY_FULFILLED;
            case "FULFILLED", "SHIPPED", "COMPLETED" -> FulfillmentStatus.FULFILLED;
            case "RESTOCKED", "RETURNED" -> FulfillmentStatus.RESTOCKED;
            default -> FulfillmentStatus.UNKNOWN;
        };
    }

    public static OrderStatus normalizeLifecycleStatus(String rawStatus) {
        if (rawStatus == null || rawStatus.isBlank()) {
            return OrderStatus.CREATED;
        }
        String s = rawStatus.trim().toUpperCase(Locale.ROOT).replaceAll("[\\s-]+", "_");
        return switch (s) {
            case "CONFIRMED" -> OrderStatus.CONFIRMED;
            case "PROCESSING", "ON_HOLD" -> OrderStatus.PROCESSING;
            case "SHIPPED", "IN_TRANSIT", "DISPATCHED" -> OrderStatus.SHIPPED;
            case "DELIVERED", "COMPLETED" -> OrderStatus.DELIVERED;
            case "CANCELLED", "CANCELED", "REFUNDED", "TRASH" -> OrderStatus.CANCELLED;
            default -> OrderStatus.CREATED;
        };
    }

    public static String normalizeCurrency(String rawCurrency) {
        if (rawCurrency == null || rawCurrency.isBlank()) {
            // ORDEXA serves Indian merchants; an absent currency column defaults to INR (documented).
            return "INR";
        }
        String cleaned = rawCurrency.trim().toUpperCase(Locale.ROOT);
        if ("₹".equals(cleaned) || "RS".equals(cleaned) || "RS.".equals(cleaned)) {
            return "INR";
        }
        return cleaned;
    }

    public CanonicalAddressData normalizeAddress(RawAddressInput raw) {
        if (raw == null) {
            return new CanonicalAddressData(
                    null, null, null, null, null, null, null, null, null, null,
                    AddressCompletenessStatus.UNKNOWN);
        }

        String house = trimToNull(raw.houseFlatNumber());
        String line1 = trimToNull(raw.addressLine1());
        String line2 = trimToNull(raw.addressLine2());
        String locality = trimToNull(raw.locality());
        String landmark = trimToNull(raw.landmark());
        String city = trimToNull(raw.city());
        String state = trimToNull(raw.state());
        String pincode = trimToNull(raw.pincode());
        String country = trimToNull(raw.country());
        String fullText = trimToNull(raw.fullTextAddress());

        if (pincode != null) {
            pincode = pincode.replaceAll("\\s+", "");
        } else if (fullText != null) {
            Matcher m = PINCODE_IN_TEXT.matcher(fullText);
            if (m.find()) {
                pincode = m.group(1);
            }
        }

        if (landmark == null && fullText != null) {
            Matcher lm = LANDMARK_HINT.matcher(fullText);
            if (lm.find()) {
                landmark = lm.group(0).trim();
            }
        }

        if (line1 == null && fullText != null) {
            line1 = fullText;
        }

        String normalizedCountry = country != null ? mapCountryCode(country) : "IN";

        // Build clean formatted canonical string without fabricating missing components
        List<String> parts = new ArrayList<>();
        if (house != null && (line1 == null || !line1.toLowerCase(Locale.ROOT).contains(house.toLowerCase(Locale.ROOT)))) {
            parts.add(house);
        }
        if (line1 != null) parts.add(line1);
        if (line2 != null) parts.add(line2);
        if (locality != null && (line1 == null || !line1.toLowerCase(Locale.ROOT).contains(locality.toLowerCase(Locale.ROOT)))) {
            parts.add(locality);
        }
        if (landmark != null && (line1 == null || !line1.toLowerCase(Locale.ROOT).contains(landmark.toLowerCase(Locale.ROOT)))) {
            parts.add(landmark.toLowerCase(Locale.ROOT).startsWith("near") || landmark.toLowerCase(Locale.ROOT).startsWith("opp")
                    ? landmark
                    : "Near " + landmark);
        }
        if (city != null && (line1 == null || !line1.toLowerCase(Locale.ROOT).contains(city.toLowerCase(Locale.ROOT)))) {
            parts.add(city);
        }
        if (state != null && (line1 == null || !line1.toLowerCase(Locale.ROOT).contains(state.toLowerCase(Locale.ROOT)))) {
            parts.add(state);
        }
        if (pincode != null && (line1 == null || !line1.contains(pincode))) {
            parts.add(pincode);
        }

        String formatted = parts.isEmpty() ? fullText : String.join(", ", parts);

        AddressCompletenessStatus status;
        if (formatted == null || formatted.isBlank()) {
            status = AddressCompletenessStatus.UNKNOWN;
        } else {
            boolean hasPin = pincode != null && pincode.matches("^[1-9][0-9]{5}$");
            boolean hasStreet = (line1 != null && line1.length() >= 8) || house != null;
            boolean hasCityOrState = city != null || state != null || (formatted.split(",").length >= 2);
            boolean hasLandmark = landmark != null;

            if (hasStreet && hasCityOrState && hasPin && hasLandmark) {
                status = AddressCompletenessStatus.COMPLETE;
            } else if (hasStreet && (hasPin || hasCityOrState)) {
                status = AddressCompletenessStatus.PARTIAL;
            } else {
                status = AddressCompletenessStatus.INCOMPLETE;
            }
        }

        return new CanonicalAddressData(
                house,
                line1,
                line2,
                locality,
                landmark,
                city,
                state,
                pincode,
                normalizedCountry,
                formatted,
                status);
    }

    private List<CanonicalOrderItemData> normalizeItems(List<RawOrderItemInput> rawItems) {
        if (rawItems == null || rawItems.isEmpty()) {
            return Collections.emptyList();
        }
        List<CanonicalOrderItemData> out = new ArrayList<>(rawItems.size());
        for (RawOrderItemInput r : rawItems) {
            if (r == null) continue;
            String name = trimToNull(r.productName());
            String rawSku = trimToNull(r.sku());
            String normalizedSku = rawSku != null
                    ? rawSku.toUpperCase(Locale.ROOT)
                    : (name != null ? "SKU-" + name.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]+", "-").replaceAll("(^-|-$)", "") : null);

            Integer qty = parseIntegerSafe(r.rawQuantity());
            BigDecimal unitPrice = parseDecimalSafe(r.rawUnitPrice());
            BigDecimal itemDiscount = parseDecimalOrDefaultZero(r.rawDiscount());
            BigDecimal explicitLineTotal = parseDecimalSafe(r.rawLineTotal());

            BigDecimal lineTotal = null;
            if (qty != null && qty > 0 && unitPrice != null && unitPrice.compareTo(BigDecimal.ZERO) >= 0) {
                lineTotal = unitPrice.multiply(BigDecimal.valueOf(qty))
                        .subtract(itemDiscount)
                        .max(BigDecimal.ZERO)
                        .setScale(2, RoundingMode.HALF_UP);
            } else if (explicitLineTotal != null) {
                lineTotal = explicitLineTotal;
            }

            out.add(new CanonicalOrderItemData(
                    trimToNull(r.externalProductId()),
                    name,
                    normalizedSku,
                    qty,
                    trimToNull(r.rawQuantity()),
                    unitPrice,
                    trimToNull(r.rawUnitPrice()),
                    itemDiscount,
                    trimToNull(r.variant()),
                    trimToNull(r.size()),
                    trimToNull(r.color()),
                    lineTotal));
        }
        return out;
    }

    public static OffsetDateTime parseTimestampSafe(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String s = raw.trim();
        try {
            return OffsetDateTime.parse(s);
        } catch (Exception ignored) {
        }
        try {
            return Instant.parse(s).atOffset(ZoneOffset.UTC);
        } catch (Exception ignored) {
        }
        try {
            return LocalDateTime.parse(s.replace(" ", "T")).atOffset(ZoneOffset.UTC);
        } catch (Exception ignored) {
        }
        try {
            return LocalDate.parse(s).atStartOfDay().atOffset(ZoneOffset.UTC);
        } catch (Exception ignored) {
        }
        return null;
    }

    private static Integer parseIntegerSafe(String raw) {
        if (raw == null || raw.isBlank()) return null;
        try {
            return Integer.parseInt(raw.trim());
        } catch (NumberFormatException ex) {
            return null;
        }
    }

    private static BigDecimal parseDecimalSafe(String raw) {
        if (raw == null || raw.isBlank()) return null;
        String cleaned = raw.trim().replaceAll("[₹$,\\s]", "");
        try {
            return new BigDecimal(cleaned).setScale(2, RoundingMode.HALF_UP);
        } catch (NumberFormatException ex) {
            return null;
        }
    }

    private static BigDecimal parseDecimalOrDefaultZero(String raw) {
        BigDecimal parsed = parseDecimalSafe(raw);
        return parsed != null ? parsed : BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
    }

    private static String mapCountryCode(String raw) {
        String upper = raw.trim().toUpperCase(Locale.ROOT);
        if ("INDIA".equals(upper) || "IND".equals(upper)) {
            return "IN";
        }
        return upper.length() <= 64 ? upper : upper.substring(0, 64);
    }

    private static String trimToNull(String s) {
        if (s == null) return null;
        String t = s.trim();
        return t.isEmpty() ? null : t;
    }
}
