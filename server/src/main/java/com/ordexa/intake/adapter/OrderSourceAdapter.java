package com.ordexa.intake.adapter;

import com.ordexa.intake.canonical.CanonicalOrderModels.RawSourceOrderInput;
import com.ordexa.order.entity.OrderSource;
import java.util.List;
import java.util.UUID;

/**
 * Shared modular source-adapter ingestion contract.
 *
 * Every order channel (Shopify, WooCommerce, CSV, Manual, WhatsApp Screenshots,
 * and future Marketplaces) converts its channel-specific payload into a
 * {@link RawSourceOrderInput} without duplicating Customer Intelligence or RTO scoring.
 */
public interface OrderSourceAdapter<T> {

    OrderSource supportedSource();

    default boolean supports(OrderSource source) {
        return supportedSource() == source;
    }

    AdapterParseResult parse(AdapterContext context, T sourcePayload);

    record AdapterContext(
            UUID merchantId,
            UUID storeConnectionId,
            UUID importJobId,
            String sourceEventId,
            String sourcePayloadRef
    ) {
    }

    record AdapterParseError(
            String field,
            String code,
            String message
    ) {
    }

    record AdapterParseResult(
            boolean parsed,
            RawSourceOrderInput rawOrder,
            List<AdapterParseError> errors
    ) {
        public static AdapterParseResult ok(RawSourceOrderInput rawOrder) {
            return new AdapterParseResult(true, rawOrder, List.of());
        }

        public static AdapterParseResult okWithWarnings(RawSourceOrderInput rawOrder, List<AdapterParseError> warnings) {
            return new AdapterParseResult(true, rawOrder, warnings != null ? List.copyOf(warnings) : List.of());
        }

        public static AdapterParseResult failed(List<AdapterParseError> errors) {
            return new AdapterParseResult(false, null, errors != null ? List.copyOf(errors) : List.of());
        }
    }
}
