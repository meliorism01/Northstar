package com.ordexa.intake.adapter;

import com.ordexa.intake.canonical.CanonicalOrderModels.RawAddressInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawCustomerInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawOrderItemInput;
import com.ordexa.intake.canonical.CanonicalOrderModels.RawSourceOrderInput;
import com.ordexa.intake.dto.IntakeDtos.ManualOrderIntakeRequest;
import com.ordexa.intake.dto.IntakeDtos.ManualOrderItemInput;
import com.ordexa.order.entity.OrderSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;

@Component
public class ManualOrderAdapter implements OrderSourceAdapter<ManualOrderIntakeRequest> {

    @Override
    public OrderSource supportedSource() {
        return OrderSource.MANUAL;
    }

    @Override
    public AdapterParseResult parse(AdapterContext context, ManualOrderIntakeRequest req) {
        if (req == null) {
            return AdapterParseResult.failed(List.of(
                    new AdapterParseError("request", "EMPTY_PAYLOAD", "Manual order request payload is required")));
        }

        RawCustomerInput customer = new RawCustomerInput(
                req.existingCustomerId(),
                null,
                req.customerName(),
                req.customerPhone(),
                req.customerEmail());

        RawAddressInput shipping = req.shippingAddress() != null
                ? new RawAddressInput(
                        req.shippingAddress().fullTextAddress(),
                        req.shippingAddress().houseFlatNumber(),
                        req.shippingAddress().addressLine1(),
                        req.shippingAddress().addressLine2(),
                        req.shippingAddress().locality(),
                        req.shippingAddress().landmark(),
                        req.shippingAddress().city(),
                        req.shippingAddress().state(),
                        req.shippingAddress().pincode(),
                        req.shippingAddress().country())
                : new RawAddressInput(null, null, null, null, null, null, null, null, null, null);

        RawAddressInput billing = req.billingAddress() != null
                ? new RawAddressInput(
                        req.billingAddress().fullTextAddress(),
                        req.billingAddress().houseFlatNumber(),
                        req.billingAddress().addressLine1(),
                        req.billingAddress().addressLine2(),
                        req.billingAddress().locality(),
                        req.billingAddress().landmark(),
                        req.billingAddress().city(),
                        req.billingAddress().state(),
                        req.billingAddress().pincode(),
                        req.billingAddress().country())
                : null;

        List<RawOrderItemInput> items = new ArrayList<>();
        if (req.items() != null) {
            for (ManualOrderItemInput item : req.items()) {
                if (item == null) continue;
                items.add(new RawOrderItemInput(
                        item.externalProductId(),
                        item.productName(),
                        item.sku(),
                        item.quantity() != null ? item.quantity().toString() : null,
                        item.unitPrice() != null ? item.unitPrice().toPlainString() : null,
                        item.discount() != null ? item.discount().toPlainString() : null,
                        item.variant(),
                        item.size(),
                        item.color(),
                        null));
            }
        }

        RawSourceOrderInput raw = new RawSourceOrderInput(
                context.merchantId(),
                OrderSource.MANUAL,
                null,
                context.importJobId(),
                null,
                req.orderNumber(),
                req.orderNumber(),
                context.sourceEventId(),
                context.sourcePayloadRef(),
                null,
                req.currency(),
                req.paymentMode(),
                req.paymentStatus(),
                "UNFULFILLED",
                "CREATED",
                null,
                req.discount() != null ? req.discount().toPlainString() : null,
                req.shippingCharges() != null ? req.shippingCharges().toPlainString() : null,
                req.taxAmount() != null ? req.taxAmount().toPlainString() : null,
                null,
                customer,
                shipping,
                billing,
                items,
                req.notes(),
                req.customerInstructions(),
                Map.of("saveAsDraft", Boolean.TRUE.equals(req.saveAsDraft())));

        return AdapterParseResult.ok(raw);
    }
}
