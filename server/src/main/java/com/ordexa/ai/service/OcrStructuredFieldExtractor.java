package com.ordexa.ai.service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/**
 * Deterministic structured-field extractor for Indian e-commerce WhatsApp OCR transcripts.
 * Extracts explicit address parts, phone numbers, PIN codes, payment modes, and unit/total
 * prices (including arithmetic cross-checks for OCR-misread Indian Rupee "₹" glyphs) without
 * ever inventing missing values.
 */
@Component
public class OcrStructuredFieldExtractor {

    private static final Pattern PHONE_PATTERN = Pattern.compile("(?:\\+?91[\\s-]?)?\\b([6-9]\\d{9})\\b");
    private static final Pattern PIN_PATTERN = Pattern.compile("\\b([1-9]\\d{5})\\b");
    private static final Pattern NAME_PATTERN = Pattern.compile(
            "(?i)(?:my\\s+name\\s+is|customer\\s*name\\s*[:\\-]|name\\s*[:\\-])\\s*([A-Z][a-z]+(?:\\s+[A-Z][a-z]+){0,2})");
    private static final Pattern PRODUCT_ORDER_PATTERN = Pattern.compile(
            "(?i)(?:order\\s+for|want\\s+to\\s+buy|want\\s+to\\s+order|ordering)\\s+([^.\\n]{3,80})");
    private static final Pattern QTY_UNIT_PATTERN = Pattern.compile(
            "(?i)\\b(\\d{1,3})\\s*(?:bottles?|units?|pieces?|pcs|packs?|boxes?|shirts?|kurtas?)\\b(?:\\s*\\(([^)]{2,40})\\))?");
    private static final Pattern ADDRESS_LABEL_PATTERN = Pattern.compile(
            "(?i)(?:delivery\\s+address|shipping\\s+address|address)\\s*[:\\-]\\s*([^\\n]+)");
    private static final Pattern HOUSE_FLAT_PATTERN = Pattern.compile(
            "(?i)\\b((?:flat|house|h\\.?\\s*no\\.?|plot|room|villa|door)\\s*(?:no\\.?\\s*)?[a-z0-9\\-/]+)");
    private static final Pattern BUILDING_TOWER_PATTERN = Pattern.compile(
            "(?i)\\b((?:tower|block|wing|apt|apartment|building|bldg|floor)\\s+[a-z0-9\\-]+)");
    private static final Pattern LOCALITY_PATTERN = Pattern.compile(
            "(?i)\\b((?:sector|phase|stage|nagar|vihar|colony|enclave|extension|extn|layout|road|street|marg)\\s*[a-z0-9\\-]*)");
    private static final Pattern UNIT_PRICE_PATTERN = Pattern.compile(
            "(?i)(?:price\\s+is|@|at|cost\\s+is|rate\\s+is|rs\\.?|inr|₹)\\s*([₹F7]?[0-9][0-9,]*(?:\\.[0-9]{1,2})?)\\s*(?:per\\s+(?:bottle|piece|unit|pack|box|item|shirt|kurta|kg|gm)|each|/-)");
    private static final Pattern TOTAL_PRICE_PATTERN = Pattern.compile(
            "(?i)(?:total(?:\\s+amount|\\s+price)?\\s*(?:is|=|:)?\\s*)(?:rs\\.?|inr|₹|F)?\\s*([0-9][0-9,]*(?:\\.[0-9]{1,2})?)");
    private static final Pattern EXPLICIT_CURRENCY_PATTERN = Pattern.compile(
            "(?i)(?:₹|rs\\.?|inr)\\s*([0-9][0-9,]*(?:\\.[0-9]{1,2})?)");

    public record ExtractedFinancials(
            BigDecimal unitPrice,
            BigDecimal subtotal,
            BigDecimal totalAmount
    ) {
    }

    public record ExtractedAddressParts(
            String houseFlatNumber,
            String building,
            String addressLine1,
            String locality,
            String city,
            String state,
            String pincode
    ) {
    }

    public record ExtractedProductHint(
            String productName,
            Integer quantity,
            String packSize
    ) {
    }

    public String extractCustomerName(String fullText) {
        if (fullText == null || fullText.isBlank()) return null;
        Matcher m = NAME_PATTERN.matcher(fullText);
        return m.find() ? m.group(1).trim() : null;
    }

    public ExtractedProductHint extractProductHint(String fullText) {
        if (fullText == null || fullText.isBlank()) {
            return new ExtractedProductHint(null, null, null);
        }
        String prod = null;
        Matcher pm = PRODUCT_ORDER_PATTERN.matcher(fullText);
        if (pm.find()) {
            prod = pm.group(1).trim().replaceAll("[.,;:]+$", "");
        }
        Integer qty = null;
        String pack = null;
        Matcher qm = QTY_UNIT_PATTERN.matcher(fullText);
        if (qm.find()) {
            try {
                qty = Integer.parseInt(qm.group(1));
            } catch (NumberFormatException ignored) {
            }
            if (qm.group(2) != null && !qm.group(2).isBlank()) {
                pack = qm.group(2).trim().replaceAll("(?i)\\s*each$", "").trim();
            }
        }
        return new ExtractedProductHint(prod, qty, pack);
    }

    public String extractPhone(String fullText) {
        if (fullText == null || fullText.isBlank()) return null;
        Matcher m = PHONE_PATTERN.matcher(fullText);
        return m.find() ? m.group(1) : null;
    }

    public String extractPinCode(String fullText) {
        if (fullText == null || fullText.isBlank()) return null;
        Matcher m = PIN_PATTERN.matcher(fullText);
        return m.find() ? m.group(1) : null;
    }

    public String extractPaymentMode(String fullText) {
        if (fullText == null || fullText.isBlank()) return null;
        String lower = fullText.toLowerCase(Locale.ROOT);
        if (lower.contains("cash on delivery") || Pattern.compile("\\bcod\\b", Pattern.CASE_INSENSITIVE).matcher(fullText).find()) {
            return "COD";
        }
        if (lower.contains("prepaid") || lower.contains("paid via upi") || lower.contains("upi payment done")) {
            return "PREPAID";
        }
        return null;
    }

    public ExtractedAddressParts extractAddressParts(String fullText) {
        if (fullText == null || fullText.isBlank()) {
            return new ExtractedAddressParts(null, null, null, null, null, null, null);
        }
        String addressSegment = null;
        Matcher labelMatcher = ADDRESS_LABEL_PATTERN.matcher(fullText);
        if (labelMatcher.find()) {
            addressSegment = labelMatcher.group(1).trim();
            if (addressSegment.endsWith(".")) {
                addressSegment = addressSegment.substring(0, addressSegment.length() - 1).trim();
            }
        }
        String source = addressSegment != null ? addressSegment : fullText;

        String houseFlat = matchFirstGroup(HOUSE_FLAT_PATTERN, source);
        String building = matchFirstGroup(BUILDING_TOWER_PATTERN, source);
        String locality = matchFirstGroup(LOCALITY_PATTERN, source);
        String pin = extractPinCode(source);

        String city = null;
        String state = null;
        if (addressSegment != null) {
            // Parse comma-separated Indian address format:
            // e.g. "Flat 302, Tower B, Sector 62, Noida, Uttar Pradesh - 201309"
            String withoutPin = pin != null
                    ? addressSegment.replaceAll("\\s*[-,]?\\s*" + Pattern.quote(pin) + "\\b", "").trim()
                    : addressSegment;
            String[] rawParts = withoutPin.split("\\s*,\\s*");
            List<String> parts = new ArrayList<>();
            for (String p : rawParts) {
                if (!p.isBlank()) parts.add(p.trim());
            }
            if (parts.size() >= 2) {
                state = parts.get(parts.size() - 1);
                city = parts.get(parts.size() - 2);
            }
        }

        List<String> line1Parts = new ArrayList<>();
        if (houseFlat != null) line1Parts.add(houseFlat);
        if (building != null && (houseFlat == null || !houseFlat.toLowerCase(Locale.ROOT).contains(building.toLowerCase(Locale.ROOT)))) {
            line1Parts.add(building);
        }
        if (locality != null && line1Parts.stream().noneMatch(p -> p.toLowerCase(Locale.ROOT).contains(locality.toLowerCase(Locale.ROOT)))) {
            line1Parts.add(locality);
        }
        String addressLine1 = line1Parts.isEmpty() ? null : String.join(", ", line1Parts);

        return new ExtractedAddressParts(houseFlat, building, addressLine1, locality, city, state, pin);
    }

    /**
     * Parses unit price and total amount from OCR text with arithmetic reconciliation
     * when OCR misreads the Indian Rupee glyph "₹" as "7" or "F".
     */
    public ExtractedFinancials extractFinancials(String fullText, Integer quantity, String aiUnitPriceRaw, String aiTotalRaw) {
        BigDecimal total = parseNumeric(aiTotalRaw);
        BigDecimal unit = parseNumeric(aiUnitPriceRaw);

        if (fullText != null && !fullText.isBlank()) {
            if (total == null) {
                Matcher tm = TOTAL_PRICE_PATTERN.matcher(fullText);
                if (tm.find()) {
                    total = parseNumeric(tm.group(1));
                }
            }
            if (unit == null) {
                Matcher um = UNIT_PRICE_PATTERN.matcher(fullText);
                if (um.find()) {
                    String rawToken = um.group(1);
                    unit = reconcileUnitPriceWithTotal(rawToken, quantity, total);
                }
            }
            if (unit == null && total == null) {
                Matcher cm = EXPLICIT_CURRENCY_PATTERN.matcher(fullText);
                if (cm.find()) {
                    total = parseNumeric(cm.group(1));
                }
            }
        }

        // Cross-check if AI passed a garbled leading-'7' unitPrice against explicit total
        if (unit != null && total != null && quantity != null && quantity > 0) {
            BigDecimal expected = unit.multiply(BigDecimal.valueOf(quantity));
            if (expected.compareTo(total) != 0) {
                String plain = unit.stripTrailingZeros().toPlainString();
                if (plain.startsWith("7") && plain.length() >= 3) {
                    BigDecimal stripped = parseNumeric(plain.substring(1));
                    if (stripped != null && stripped.multiply(BigDecimal.valueOf(quantity)).compareTo(total) == 0) {
                        unit = stripped;
                    }
                }
            }
        }

        BigDecimal subtotal = null;
        if (unit != null && quantity != null && quantity > 0) {
            subtotal = unit.multiply(BigDecimal.valueOf(quantity)).setScale(2, RoundingMode.HALF_UP);
            if (total == null) {
                total = subtotal;
            }
        } else if (total != null && quantity != null && quantity > 0 && unit == null) {
            unit = total.divide(BigDecimal.valueOf(quantity), 2, RoundingMode.HALF_UP);
            subtotal = total.setScale(2, RoundingMode.HALF_UP);
        }

        if (unit != null) unit = unit.setScale(2, RoundingMode.HALF_UP);
        if (total != null) total = total.setScale(2, RoundingMode.HALF_UP);
        return new ExtractedFinancials(unit, subtotal, total);
    }

    /**
     * Guards against LLM prompt-copy hallucinations (e.g., inventing a landmark not in OCR text).
     */
    public boolean isSupportedByTranscript(String candidate, String fullText) {
        if (candidate == null || candidate.isBlank() || fullText == null || fullText.isBlank()) {
            return false;
        }
        String lowerFull = fullText.toLowerCase(Locale.ROOT);
        String[] tokens = candidate.toLowerCase(Locale.ROOT).split("[^a-z0-9]+");
        int significant = 0;
        int matched = 0;
        for (String tok : tokens) {
            if (tok.length() < 3) continue;
            significant++;
            if (lowerFull.contains(tok)) matched++;
        }
        return significant > 0 && matched >= Math.max(1, (significant + 1) / 2);
    }

    private BigDecimal reconcileUnitPriceWithTotal(String rawToken, Integer quantity, BigDecimal total) {
        if (rawToken == null || rawToken.isBlank()) return null;
        String cleaned = rawToken.replaceAll("[^0-9.]", "");
        BigDecimal direct = parseNumeric(cleaned);
        if (direct == null) return null;

        // If raw token started with OCR-misread ₹ ('7' or 'F') and stripping leading '7' satisfies qty * unit == total
        if (quantity != null && quantity > 0 && total != null) {
            if (direct.multiply(BigDecimal.valueOf(quantity)).compareTo(total) == 0) {
                return direct;
            }
            if (cleaned.startsWith("7") && cleaned.length() >= 3) {
                BigDecimal withoutLeading7 = parseNumeric(cleaned.substring(1));
                if (withoutLeading7 != null
                        && withoutLeading7.multiply(BigDecimal.valueOf(quantity)).compareTo(total) == 0) {
                    return withoutLeading7;
                }
            }
        }
        return direct;
    }

    public static BigDecimal parseNumeric(String value) {
        if (value == null || value.isBlank()) return null;
        String cleaned = value.replaceAll("[^0-9.]", "");
        if (cleaned.isBlank() || cleaned.equals(".")) return null;
        try {
            BigDecimal bd = new BigDecimal(cleaned);
            return bd.compareTo(BigDecimal.ZERO) > 0 ? bd : null;
        } catch (NumberFormatException ex) {
            return null;
        }
    }

    private String matchFirstGroup(Pattern pattern, String input) {
        Matcher m = pattern.matcher(input);
        return m.find() ? m.group(1).trim() : null;
    }
}
