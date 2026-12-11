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
 * Parses Shopify Admin webhook payloads (REST JSON format) and Shopify Admin GraphQL
 * order nodes (2025-01 schema) into {@link RawSourceOrderInput}.
 */
@Component
public class ShopifyOrderAdapter implements OrderSourceAdapter<JsonNode> {

    @Override
    public OrderSource supportedSource() {
        return OrderSource.SHOPIFY;
    }

    @Override
    public AdapterParseResult parse(AdapterContext context, JsonNode node) {
        if (node == null || node.isNull() || node.isMissingNode()) {
            return AdapterParseResult.failed(List.of(
                    new AdapterParseError("shopify.payload", "EMPTY_PAYLOAD", "Shopify order JSON payload is empty")));
        }

        // Detect GraphQL Order node vs REST webhook order JSON
        boolean isGraphQl = node.has("legacyResourceId") || (text(node, "id") != null && text(node, "id").startsWith("gid://shopify/"));
        return isGraphQl ? parseGraphQlOrder(context, node) : parseWebhookOrder(context, node);
    }

    private AdapterParseResult parseWebhookOrder(AdapterContext context, JsonNode node) {
        String externalId = text(node, "id");
        if (externalId == null) {
            return AdapterParseResult.failed(List.of(
                    new AdapterParseError("shopify.id", "MISSING_ORDER_ID", "Shopify payload is missing order id")));
        }

        String orderName = firstNonBlank(text(node, "name"), text(node, "order_number"));
        String createdAt = text(node, "created_at");
        String cancelledAt = text(node, "cancelled_at");
        String currency = firstNonBlank(text(node, "currency"), text(node, "presentment_currency"));
        String financialStatus = text(node, "financial_status");
        String fulfillmentStatus = text(node, "fulfillment_status");

        String rawPaymentMode = resolveShopifyPaymentMode(node, financialStatus);
        String rawLifecycleStatus = cancelledAt != null ? "CANCELLED"
                : ("fulfilled".equalsIgnoreCase(fulfillmentStatus) ? "SHIPPED" : "CREATED");

        JsonNode custNode = node.path("customer");
        JsonNode shipNode = node.path("shipping_address");
        JsonNode billNode = node.path("billing_address");

        String custName = joinNames(text(custNode, "first_name"), text(custNode, "last_name"));
        if (custName == null) {
            custName = firstNonBlank(
                    text(shipNode, "name"),
                    joinNames(text(shipNode, "first_name"), text(shipNode, "last_name")));
        }
        String phone = firstNonBlank(
                text(node, "phone"),
                firstNonBlank(text(shipNode, "phone"), text(custNode, "phone")));
        String email = firstNonBlank(text(node, "email"), text(custNode, "email"));

        RawCustomerInput customer = new RawCustomerInput(
                null,
                text(custNode, "id"),
                custName,
                phone,
                email);

        RawAddressInput shipping = extractShopifyWebhookAddress(shipNode);
        RawAddressInput billing = billNode.isMissingNode() || billNode.isNull() ? null : extractShopifyWebhookAddress(billNode);

        List<RawOrderItemInput> items = new ArrayList<>();
        JsonNode lineItems = node.path("line_items");
        if (lineItems.isArray()) {
            for (JsonNode li : lineItems) {
                items.add(new RawOrderItemInput(
                        firstNonBlank(text(li, "product_id"), text(li, "id")),
                        firstNonBlank(text(li, "title"), text(li, "name")),
                        text(li, "sku"),
                        text(li, "quantity"),
                        text(li, "price"),
                        text(li, "total_discount"),
                        text(li, "variant_title"),
                        null,
                        null,
                        null));
            }
        }

        String shippingFee = extractWebhookShippingFee(node);

        RawSourceOrderInput raw = new RawSourceOrderInput(
                context.merchantId(),
                OrderSource.SHOPIFY,
                context.storeConnectionId(),
                context.importJobId(),
                externalId,
                orderName,
                orderName,
                context.sourceEventId(),
                context.sourcePayloadRef(),
                createdAt,
                currency,
                rawPaymentMode,
                financialStatus,
                fulfillmentStatus != null ? fulfillmentStatus : "UNFULFILLED",
                rawLifecycleStatus,
                firstNonBlank(text(node, "subtotal_price"), text(node, "current_subtotal_price")),
                firstNonBlank(text(node, "total_discounts"), text(node, "current_total_discounts")),
                shippingFee,
                firstNonBlank(text(node, "total_tax"), text(node, "current_total_tax")),
                firstNonBlank(text(node, "total_price"), text(node, "current_total_price")),
                customer,
                shipping,
                billing,
                items,
                text(node, "note"),
                null,
                Map.of("shopifyFormat", "REST_WEBHOOK"));

        return AdapterParseResult.ok(raw);
    }

    private AdapterParseResult parseGraphQlOrder(AdapterContext context, JsonNode node) {
        String externalId = firstNonBlank(text(node, "legacyResourceId"), stripShopifyGid(text(node, "id")));
        if (externalId == null) {
            return AdapterParseResult.failed(List.of(
                    new AdapterParseError("shopify.id", "MISSING_ORDER_ID", "Shopify GraphQL node is missing id")));
        }

        String orderName = text(node, "name");
        String createdAt = text(node, "createdAt");
        String cancelledAt = text(node, "cancelledAt");
        String currency = firstNonBlank(
                text(node, "currencyCode"),
                moneyCurrency(node.path("totalPriceSet")));
        String financialStatus = text(node, "displayFinancialStatus");
        String fulfillmentStatus = text(node, "displayFulfillmentStatus");

        String rawPaymentMode = resolveGraphQlPaymentMode(node, financialStatus);
        String rawLifecycleStatus = cancelledAt != null ? "CANCELLED"
                : ("FULFILLED".equalsIgnoreCase(fulfillmentStatus) ? "SHIPPED" : "CREATED");

        JsonNode custNode = node.path("customer");
        JsonNode shipNode = node.path("shippingAddress");
        JsonNode billNode = node.path("billingAddress");

        String custName = firstNonBlank(
                text(custNode, "displayName"),
                joinNames(text(custNode, "firstName"), text(custNode, "lastName")));
        if (custName == null) {
            custName = firstNonBlank(
                    text(shipNode, "name"),
                    joinNames(text(shipNode, "firstName"), text(shipNode, "lastName")));
        }
        String phone = firstNonBlank(
                text(node, "phone"),
                firstNonBlank(text(shipNode, "phone"), text(custNode, "phone")));
        String email = firstNonBlank(text(node, "email"), text(custNode, "email"));

        RawCustomerInput customer = new RawCustomerInput(
                null,
                firstNonBlank(text(custNode, "legacyResourceId"), stripShopifyGid(text(custNode, "id"))),
                custName,
                phone,
                email);

        RawAddressInput shipping = extractShopifyGraphQlAddress(shipNode);
        RawAddressInput billing = billNode.isMissingNode() || billNode.isNull() ? null : extractShopifyGraphQlAddress(billNode);

        List<RawOrderItemInput> items = new ArrayList<>();
        JsonNode edges = node.path("lineItems").path("edges");
        if (edges.isArray()) {
            for (JsonNode edge : edges) {
                JsonNode li = edge.has("node") ? edge.path("node") : edge;
                items.add(new RawOrderItemInput(
                        stripShopifyGid(text(li.path("product"), "id")),
                        firstNonBlank(text(li, "title"), text(li, "name")),
                        text(li, "sku"),
                        text(li, "quantity"),
                        moneyAmount(li.path("originalUnitPriceSet")),
                        moneyAmount(li.path("totalDiscountSet")),
                        text(li, "variantTitle"),
                        null,
                        null,
                        null));
            }
        }

        RawSourceOrderInput raw = new RawSourceOrderInput(
                context.merchantId(),
                OrderSource.SHOPIFY,
                context.storeConnectionId(),
                context.importJobId(),
                externalId,
                orderName,
                orderName,
                context.sourceEventId(),
                context.sourcePayloadRef(),
                createdAt,
                currency,
                rawPaymentMode,
                financialStatus,
                fulfillmentStatus != null ? fulfillmentStatus : "UNFULFILLED",
                rawLifecycleStatus,
                moneyAmount(node.path("subtotalPriceSet")),
                moneyAmount(node.path("totalDiscountsSet")),
                moneyAmount(node.path("totalShippingPriceSet")),
                moneyAmount(node.path("totalTaxSet")),
                moneyAmount(node.path("totalPriceSet")),
                customer,
                shipping,
                billing,
                items,
                text(node, "note"),
                null,
                Map.of("shopifyFormat", "GRAPHQL_2025_01"));

        return AdapterParseResult.ok(raw);
    }

    private RawAddressInput extractShopifyWebhookAddress(JsonNode addr) {
        if (addr == null || addr.isMissingNode() || addr.isNull()) {
            return new RawAddressInput(null, null, null, null, null, null, null, null, null, null);
        }
        return new RawAddressInput(
                null,
                null,
                text(addr, "address1"),
                text(addr, "address2"),
                null,
                null,
                text(addr, "city"),
                firstNonBlank(text(addr, "province"), text(addr, "province_code")),
                text(addr, "zip"),
                firstNonBlank(text(addr, "country"), text(addr, "country_code")));
    }

    private RawAddressInput extractShopifyGraphQlAddress(JsonNode addr) {
        if (addr == null || addr.isMissingNode() || addr.isNull()) {
            return new RawAddressInput(null, null, null, null, null, null, null, null, null, null);
        }
        return new RawAddressInput(
                null,
                null,
                text(addr, "address1"),
                text(addr, "address2"),
                null,
                null,
                text(addr, "city"),
                firstNonBlank(text(addr, "province"), text(addr, "provinceCode")),
                text(addr, "zip"),
                firstNonBlank(text(addr, "country"), text(addr, "countryCodeV2")));
    }

    private String resolveShopifyPaymentMode(JsonNode node, String financialStatus) {
        StringBuilder gateways = new StringBuilder();
        JsonNode gwArr = node.path("payment_gateway_names");
        if (gwArr.isArray()) {
            for (JsonNode g : gwArr) {
                if (g.isTextual()) {
                    gateways.append(g.asText()).append(' ');
                }
            }
        }
        String gatewaySingle = text(node, "gateway");
        if (gatewaySingle != null) {
            gateways.append(gatewaySingle);
        }
        return mapGatewayAndStatus(gateways.toString(), financialStatus);
    }

    private String resolveGraphQlPaymentMode(JsonNode node, String financialStatus) {
        StringBuilder gateways = new StringBuilder();
        JsonNode gwArr = node.path("paymentGatewayNames");
        if (gwArr.isArray()) {
            for (JsonNode g : gwArr) {
                if (g.isTextual()) {
                    gateways.append(g.asText()).append(' ');
                }
            }
        }
        return mapGatewayAndStatus(gateways.toString(), financialStatus);
    }

    private String mapGatewayAndStatus(String gatewaysRaw, String financialStatus) {
        String g = gatewaysRaw != null ? gatewaysRaw.toLowerCase(Locale.ROOT) : "";
        if (g.contains("cash on delivery") || g.contains("cod") || g.contains("pay on delivery")) {
            return "COD";
        }
        if (g.contains("upi") || g.contains("phonepe") || g.contains("gpay")) {
            return "UPI";
        }
        if (!g.isBlank() && (g.contains("razorpay") || g.contains("cashfree") || g.contains("stripe")
                || g.contains("paytm") || g.contains("shopify_payments") || g.contains("card"))) {
            return "PREPAID";
        }
        if (financialStatus != null && "paid".equalsIgnoreCase(financialStatus.trim())) {
            return "PREPAID";
        }
        // Do NOT assume COD when gateway is missing/pending!
        return gatewaysRaw != null && !gatewaysRaw.isBlank() ? gatewaysRaw.trim() : null;
    }

    private String extractWebhookShippingFee(JsonNode node) {
        String direct = moneyAmount(node.path("total_shipping_price_set"));
        if (direct != null) return direct;
        JsonNode lines = node.path("shipping_lines");
        if (lines.isArray() && !lines.isEmpty()) {
            return text(lines.get(0), "price");
        }
        return null;
    }

    private String moneyAmount(JsonNode moneyBag) {
        if (moneyBag == null || moneyBag.isMissingNode()) return null;
        String shopAmount = text(moneyBag.path("shopMoney"), "amount");
        if (shopAmount != null) return shopAmount;
        return text(moneyBag.path("shop_money"), "amount");
    }

    private String moneyCurrency(JsonNode moneyBag) {
        if (moneyBag == null || moneyBag.isMissingNode()) return null;
        String c = text(moneyBag.path("shopMoney"), "currencyCode");
        if (c != null) return c;
        return text(moneyBag.path("shop_money"), "currency_code");
    }

    private String stripShopifyGid(String gid) {
        if (gid == null) return null;
        int slash = gid.lastIndexOf('/');
        return slash >= 0 && slash + 1 < gid.length() ? gid.substring(slash + 1) : gid;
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
