package com.ordexa.intake.adapter;

import com.ordexa.intake.canonical.CanonicalOrderModels.RawAddressInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawCustomerInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawOrderItemInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawSourceOrderInput;
import com.ordexa.intake.entity.OrderDraft;
import com.ordexa.order.entity.OrderSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Converts a merchant-reviewed {@link OrderDraft} (originating from WhatsApp screenshots
 * or manual draft staging) into a {@link RawSourceOrderInput} ready for canonical
 * normalization, validation, deduplication, and persistence.
 */
@Component
public class WhatsAppScreenshotAdapter implements OrderSourceAdapter<OrderDraft> {

    @Override
    public OrderSource supportedSource() {
        return OrderSource.WHATSAPP_SCREENSHOT;
    }

    @Override
    public AdapterParseResult parse(AdapterContext context, OrderDraft draft) {
        if (draft == null) {
            return AdapterParseResult.failed(List.of(
                    new AdapterParseError("draft", "MISSING_DRAFT", "OrderDraft is required")));
        }

        Map<String, Object> c = draft.getCustomerData() != null ? draft.getCustomerData() : Map.of();
        Map<String, Object> s = draft.getShippingAddressData() != null ? draft.getShippingAddressData() : Map.of();
        Map<String, Object> b = draft.getBillingAddressData();
        Map<String, Object> fin = draft.getFinancialData() != null ? draft.getFinancialData() : Map.of();

        UUID existingCustomerId = parseUuidOrNull(str(c.get("existingCustomerId")));
        RawCustomerInput customer = new RawCustomerInput(
                existingCustomerId,
                str(c.get("externalCustomerId")),
                str(c.get("fullName")),
                str(c.get("phone")),
                str(c.get("email")));

        RawAddressInput shipping = new RawAddressInput(
                str(s.get("fullTextAddress")),
                str(s.get("houseFlatNumber")),
                str(s.get("addressLine1")),
                str(s.get("addressLine2")),
                str(s.get("locality")),
                str(s.get("landmark")),
                str(s.get("city")),
                str(s.get("state")),
                str(s.get("pincode")),
                str(s.get("country")));

        RawAddressInput billing = b != null
                ? new RawAddressInput(
                        str(b.get("fullTextAddress")),
                        str(b.get("houseFlatNumber")),
                        str(b.get("addressLine1")),
                        str(b.get("addressLine2")),
                        str(b.get("locality")),
                        str(b.get("landmark")),
                        str(b.get("city")),
                        str(b.get("state")),
                        str(b.get("pincode")),
                        str(b.get("country")))
                : null;

        List<RawOrderItemInput> items = new ArrayList<>();
        if (draft.getItemsData() != null) {
            for (Map<String, Object> item : draft.getItemsData()) {
                if (item == null) continue;
                items.add(new RawOrderItemInput(
                        str(item.get("externalProductId")),
                        str(item.get("productName")),
                        str(item.get("sku")),
                        str(item.get("quantity")),
                        str(item.get("unitPrice")),
                        str(item.get("discount")),
                        str(item.get("variant")),
                        str(item.get("size")),
                        str(item.get("color")),
                        str(item.get("totalLineAmount"))));
            }
        }

        OrderSource effectiveSource = draft.getSourceType() != null
                ? draft.getSourceType()
                : OrderSource.WHATSAPP_SCREENSHOT;

        String externalId = draft.getExternalOrderId() != null && !draft.getExternalOrderId().isBlank()
                ? draft.getExternalOrderId()
                : "DRAFT-" + draft.getId();

        RawSourceOrderInput raw = new RawSourceOrderInput(
                context.merchantId(),
                effectiveSource,
                draft.getStoreConnectionId() != null ? draft.getStoreConnectionId() : context.storeConnectionId(),
                draft.getImportJobId() != null ? draft.getImportJobId() : context.importJobId(),
                externalId,
                str(fin.get("requestedOrderNumber")),
                str(fin.get("requestedOrderNumber")),
                context.sourceEventId(),
                context.sourcePayloadRef() != null ? context.sourcePayloadRef() : "draft:" + draft.getId(),
                draft.getCreatedAt() != null ? draft.getCreatedAt().toString() : null,
                str(fin.get("currency")),
                str(fin.get("paymentMode")),
                str(fin.get("paymentStatus")),
                "UNFULFILLED",
                "CREATED",
                str(fin.get("subtotal")),
                str(fin.get("discount")),
                str(fin.get("shippingCharges")),
                str(fin.get("taxAmount")),
                str(fin.get("totalAmount")),
                customer,
                shipping,
                billing,
                items,
                draft.getMerchantNotes(),
                draft.getCustomerInstructions(),
                Map.of("draftId", draft.getId().toString()));

        return AdapterParseResult.ok(raw);
    }

    private String str(Object value) {
        if (value == null) return null;
        String s = value.toString().trim();
        return s.isEmpty() ? null : s;
    }

    private UUID parseUuidOrNull(String val) {
        if (val == null) return null;
        try {
            return UUID.fromString(val);
        } catch (IllegalArgumentException ex) {
            return null;
        }
    }
}
