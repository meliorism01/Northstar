package com.ordexa.intake.adapter;

import com.fasterxml.jackson.databind.JsonNode;
import com.ordexa.order.entity.OrderSource;
import java.util.List;
import java.util.Set;
import org.springframework.stereotype.Component;

/**
 * Architectural extension boundary for upcoming marketplace & social-commerce connectors
 * (Instagram, WhatsApp Business Cloud API, Amazon SP-API, Flipkart Seller API).
 *
 * Ensures future connectors plug directly into the canonical Normalization -> Validation ->
 * Deduplication -> Canonical Order Store pipeline without structural changes.
 */
@Component
public class FutureMarketplaceAdapter implements OrderSourceAdapter<JsonNode> {

    private static final Set<OrderSource> PLANNED_MARKETPLACE_SOURCES = Set.of(
            OrderSource.INSTAGRAM,
            OrderSource.WHATSAPP_BUSINESS,
            OrderSource.AMAZON,
            OrderSource.FLIPKART,
            OrderSource.MARKETPLACE_OTHER);

    @Override
    public OrderSource supportedSource() {
        return OrderSource.MARKETPLACE_OTHER;
    }

    @Override
    public boolean supports(OrderSource source) {
        return source != null && PLANNED_MARKETPLACE_SOURCES.contains(source);
    }

    @Override
    public AdapterParseResult parse(AdapterContext context, JsonNode sourcePayload) {
        return AdapterParseResult.failed(List.of(new AdapterParseError(
                "source",
                "CONNECTOR_COMING_SOON",
                "Marketplace connector adapter is registered in the Unified Order Intake contract and scheduled for upcoming connector activation.")));
    }
}
