package com.ordexa.intake.adapter;

import com.fasterxml.jackson.databind.JsonNode;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawAddressInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawCustomerInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawOrderItemInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawSourceOrderInput;
import com.ordexa.order.entity.OrderSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.springframework.stereotype.Component;

/**
 * Parses WooCommerce REST API v3 (`wc/v3/orders`) and WooCommerce order webhook payloads
 * into the same canonical {@link RawSourceOrderInput} structure used by Shopify, CSV, Manual,
 * and WhatsApp orders.
 */
@Component
public class WooCommerceOrderAdapter implements OrderSourceAdapter<JsonNode> {

    @Override
    public OrderSource supportedSource() {
        return OrderSource.WOOCOMMERCE;
    }

    @Override
    public AdapterParseResult parse(AdapterContext context, JsonNode node) {
        if (node == null || node.isNull() || node.isMissingNode()) {
            return AdapterParseResult.failed(List.of(
                    new AdapterParseError("woocommerce.payload", "EMPTY_PAYLOAD", "WooCommerce order JSON payload is empty")));
        }

        String externalId = text(node, "id");
        if (externalId == null) {
            return AdapterParseResult.failed(List.of(
                    new AdapterParseError("woocommerce.id", "MISSING_ORDER_ID", "WooCommerce payload is missing order id")));
        }

        String orderNumber = firstNonBlank(text(node, "number"), externalId);
        String wcStatus = text(node, "status");
        String paymentMethodId = text(node, "payment_method");
        String paymentMethodTitle = text(node, "payment_method_title");
        boolean setPaid = node.path("set_paid").asBoolean(false)
                || firstNonBlank(text(node, "date_paid_gmt"), text(node, "date_paid")) != null;

        String rawPaymentMode = resolveWooPaymentMode(paymentMethodId, paymentMethodTitle, setPaid);
        String rawPaymentStatus = resolveWooPaymentStatus(wcStatus, setPaid);
        String rawFulfillmentStatus = "completed".equalsIgnoreCase(wcStatus) ? "FULFILLED" : "UNFULFILLED";
        String rawLifecycleStatus = resolveWooLifecycleStatus(wcStatus, rawPaymentMode, setPaid);

        JsonNode billNode = node.path("billing");
        JsonNode shipNode = node.path("shipping");

        String custName = firstNonBlank(
                joinNames(text(shipNode, "first_name"), text(shipNode, "last_name")),
                joinNames(text(billNode, "first_name"), text(billNode, "last_name")));
        String phone = firstNonBlank(text(shipNode, "phone"), text(billNode, "phone"));
        String email = text(billNode, "email");
        String customerId = text(node, "customer_id");
        if ("0".equals(customerId)) {
            customerId = null; // Guest checkout in WooCommerce
        }

        RawCustomerInput customer = new RawCustomerInput(
                null,
                customerId,
                custName,
                phone,
                email);

        // WooCommerce often leaves shipping blank when identical to billing
        boolean hasShippingAddr = text(shipNode, "address_1") != null || text(shipNode, "postcode") != null;
        RawAddressInput shipping = extractWooAddress(hasShippingAddr ? shipNode : billNode);
        RawAddressInput billing = extractWooAddress(billNode);

        List<RawOrderItemInput> items = new ArrayList<>();
        JsonNode lineItems = node.path("line_items");
        if (lineItems.isArray()) {
            for (JsonNode li : lineItems) {
                items.add(new RawOrderItemInput(
                        firstNonBlank(text(li, "product_id"), text(li, "id")),
                        text(li, "name"),
                        text(li, "sku"),
                        text(li, "quantity"),
                        text(li, "price"),
                        null,
                        text(li, "variation_id"),
                        null,
                        null,
                        text(li, "total")));
            }
        }

        RawSourceOrderInput raw = new RawSourceOrderInput(
                context.merchantId(),
                OrderSource.WOOCOMMERCE,
                context.storeConnectionId(),
                context.importJobId(),
                externalId,
                "WC-" + orderNumber,
                "WC-" + orderNumber,
                context.sourceEventId(),
                context.sourcePayloadRef(),
                firstNonBlank(text(node, "date_created_gmt"), text(node, "date_created")),
                text(node, "currency"),
                rawPaymentMode,
                rawPaymentStatus,
                rawFulfillmentStatus,
                rawLifecycleStatus,
                null,
                text(node, "discount_total"),
                text(node, "shipping_total"),
                text(node, "total_tax"),
                text(node, "total"),
                customer,
                shipping,
                billing,
                items,
                text(node, "customer_note"),
                text(node, "customer_note"),
                Map.of("wooStatus", wcStatus != null ? wcStatus : "unknown"));

        return AdapterParseResult.ok(raw);
    }

    private RawAddressInput extractWooAddress(JsonNode addr) {
        if (addr == null || addr.isMissingNode() || addr.isNull()) {
            return new RawAddressInput(null, null, null, null, null, null, null, null, null, null);
        }
        return new RawAddressInput(
                null,
                null,
                text(addr, "address_1"),
                text(addr, "address_2"),
                null,
                null,
                text(addr, "city"),
                text(addr, "state"),
                text(addr, "postcode"),
                text(addr, "country"));
    }

    private String resolveWooPaymentMode(String methodId, String methodTitle, boolean isPaid) {
        String combined = ((methodId != null ? methodId : "") + " " + (methodTitle != null ? methodTitle : ""))
                .toLowerCase(Locale.ROOT)
                .trim();
        if (combined.contains("cod") || combined.contains("cash on delivery") || combined.contains("pay on delivery")) {
            return "COD";
        }
        if (combined.contains("upi")) {
            return "UPI";
        }
        if (combined.contains("razorpay") || combined.contains("stripe") || combined.contains("paytm")
                || combined.contains("cashfree") || combined.contains("bacs") || combined.contains("card")) {
            return "PREPAID";
        }
        if (isPaid && !combined.isEmpty()) {
            return "PREPAID";
        }
        return !combined.isEmpty() ? combined : null;
    }

    private String resolveWooLifecycleStatus(String wcStatus, String rawPaymentMode, boolean isPaid) {
        if (wcStatus == null || wcStatus.isBlank()) {
            return "CREATED";
        }
        String s = wcStatus.trim().toLowerCase(Locale.ROOT).replaceAll("[\\s-]+", "_");
        // WooCommerce WC_Gateway_COD places newly submitted unpaid COD orders in "processing" or "on-hold".
        if ("COD".equals(rawPaymentMode) && !isPaid
                && ("pending".equals(s) || "processing".equals(s) || "on_hold".equals(s))) {
            return "CREATED";
        }
        if ("failed".equals(s)) {
            return "CANCELLED";
        }
        return wcStatus;
    }

    private String resolveWooPaymentStatus(String wcStatus, boolean isPaid) {
        if (wcStatus != null) {
            String s = wcStatus.toLowerCase(Locale.ROOT);
            if ("refunded".equals(s)) return "REFUNDED";
            if ("failed".equals(s)) return "FAILED";
        }
        return isPaid ? "PAID" : "PENDING";
    }

    private String joinNames(String first, String last) {
        String f = first != null ? first.trim() : "";
        String l = last != null ? last.trim() : "";
        String combined = (f + " " + l).trim();
        return combined.isEmpty() ? null : combined;
    }

    private String text(JsonNode node, String field) {
        if (node == null || node.isMissingNode() || node.isNull()) return null;
        JsonNode child = node.get(field);
        if (child == null || child.isNull()) return null;
        String val = child.asText();
        return val != null && !val.isBlank() ? val.trim() : null;
    }

    private String firstNonBlank(String a, String b) {
        if (a != null && !a.isBlank()) return a;
        if (b != null && !b.isBlank()) return b;
        return null;
    }
}
