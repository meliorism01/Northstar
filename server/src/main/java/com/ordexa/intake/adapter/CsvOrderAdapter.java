package com.ordexa.intake.adapter;

import com.ordexa.intake.canonical.CanonicalOrderModels.RawAddressInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawCustomerInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawOrderItemInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawSourceOrderInput;
import com.ordexa.order.entity.OrderSource;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;

/**
 * Converts one or more grouped CSV rows (sharing an Order ID or representing a single-line CSV row)
 * into a {@link RawSourceOrderInput} using the merchant's column-to-canonical-field mapping.
 */
@Component
public class CsvOrderAdapter implements OrderSourceAdapter<CsvOrderAdapter.CsvMappedOrderGroup> {

    public record CsvMappedRow(
            int rowNumber,
            Map<String, String> canonicalFieldValues
    ) {
    }

    public record CsvMappedOrderGroup(
            String groupingKey,
            List<CsvMappedRow> rows
    ) {
    }

    @Override
    public OrderSource supportedSource() {
        return OrderSource.CSV;
    }

    @Override
    public AdapterParseResult parse(AdapterContext context, CsvMappedOrderGroup group) {
        if (group == null || group.rows() == null || group.rows().isEmpty()) {
            return AdapterParseResult.failed(List.of(
                    new AdapterParseError("csv.row", "EMPTY_CSV_GROUP", "CSV row group contains no records")));
        }

        CsvMappedRow primary = group.rows().get(0);
        Map<String, String> f = primary.canonicalFieldValues() != null
                ? primary.canonicalFieldValues()
                : Map.of();

        String externalOrderId = firstNonBlank(f.get("order.externalOrderId"), f.get("order.orderNumber"));
        String orderNumber = firstNonBlank(f.get("order.orderNumber"), externalOrderId);

        RawCustomerInput customer = new RawCustomerInput(
                null,
                f.get("customer.externalCustomerId"),
                f.get("customer.fullName"),
                f.get("customer.phone"),
                f.get("customer.email"));

        RawAddressInput shipping = new RawAddressInput(
                f.get("shippingAddress.fullAddress"),
                f.get("shippingAddress.houseFlatNumber"),
                firstNonBlank(f.get("shippingAddress.addressLine1"), f.get("shippingAddress.fullAddress")),
                f.get("shippingAddress.addressLine2"),
                f.get("shippingAddress.locality"),
                f.get("shippingAddress.landmark"),
                f.get("shippingAddress.city"),
                f.get("shippingAddress.state"),
                f.get("shippingAddress.pincode"),
                f.get("shippingAddress.country"));

        List<RawOrderItemInput> items = new ArrayList<>();
        for (CsvMappedRow row : group.rows()) {
            Map<String, String> rf = row.canonicalFieldValues() != null ? row.canonicalFieldValues() : Map.of();
            String productName = rf.get("item.productName");
            String qty = rf.get("item.quantity");
            String unitPrice = firstNonBlank(rf.get("item.unitPrice"), rf.get("order.totalAmount"));
            items.add(new RawOrderItemInput(
                    rf.get("item.externalProductId"),
                    productName,
                    rf.get("item.sku"),
                    qty != null && !qty.isBlank() ? qty : "1",
                    unitPrice,
                    rf.get("item.discount"),
                    rf.get("item.variant"),
                    rf.get("item.size"),
                    rf.get("item.color"),
                    rf.get("item.lineTotal")));
        }

        Map<String, Object> extras = new LinkedHashMap<>();
        extras.put("primaryRowNumber", primary.rowNumber());
        extras.put("groupedRowCount", group.rows().size());

        RawSourceOrderInput raw = new RawSourceOrderInput(
                context.merchantId(),
                OrderSource.CSV,
                context.storeConnectionId(),
                context.importJobId(),
                externalOrderId,
                orderNumber,
                orderNumber,
                context.sourceEventId(),
                context.sourcePayloadRef(),
                f.get("order.createdAt"),
                f.get("order.currency"),
                f.get("payment.mode"),
                f.get("payment.status"),
                f.get("order.fulfillmentStatus"),
                f.get("order.lifecycleStatus"),
                f.get("order.subtotal"),
                f.get("order.discount"),
                f.get("order.shippingCharges"),
                f.get("order.taxAmount"),
                f.get("order.totalAmount"),
                customer,
                shipping,
                null,
                items,
                f.get("order.notes"),
                f.get("order.customerInstructions"),
                extras);

        return AdapterParseResult.ok(raw);
    }

    private String firstNonBlank(String a, String b) {
        if (a != null && !a.isBlank()) return a;
        if (b != null && !b.isBlank()) return b;
        return null;
    }
}
