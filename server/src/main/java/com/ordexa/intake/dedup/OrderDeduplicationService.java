package com.ordexa.intake.dedup;

import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.order.repository.OrderRepository;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Source-aware deduplication and idempotency resolver for Unified Order Intake.
 *
 * Rules:
 *   - External store orders use {@code merchant_id + source + store_connection_id + external_order_id}.
 *   - Explicit order numbers are deduplicated per merchant ({@code uq_orders_merchant_order_number}).
 *   - Repeat legitimate purchases by the same customer are NEVER falsely merged; customer name
 *     or phone alone is never treated as an order deduplication key.
 */
@Service
public class OrderDeduplicationService {

    private final OrderRepository orderRepository;

    public OrderDeduplicationService(OrderRepository orderRepository) {
        this.orderRepository = orderRepository;
    }

    public record DeduplicationCheckResult(
            boolean duplicateDetected,
            String computedDeduplicationKey,
            Order existingOrder,
            String reason
    ) {
    }

    @Transactional(readOnly = true)
    public DeduplicationCheckResult checkDuplicate(CanonicalOrderCandidate candidate, String explicitDedupOverride) {
        UUID merchantId = candidate.merchantId();
        var meta = candidate.sourceMetadata();
        OrderSource source = meta.sourceType();

        // 1. Explicit override key (e.g., WA_DRAFT:<draftId>)
        String dedupKey = explicitDedupOverride;
        if (dedupKey == null || dedupKey.isBlank()) {
            dedupKey = buildDeterministicDeduplicationKey(candidate);
        }

        if (dedupKey != null) {
            Optional<Order> byDedupKey =
                    orderRepository.findByMerchantIdAndDeduplicationKeyWithCustomer(merchantId, dedupKey);
            if (byDedupKey.isPresent()) {
                return new DeduplicationCheckResult(
                        true,
                        dedupKey,
                        byDedupKey.get(),
                        "Duplicate order matched by deduplication key: " + dedupKey);
            }
        }

        // 2. Store connection + external order ID check
        if (meta.storeConnectionId() != null && meta.externalOrderId() != null && !meta.externalOrderId().isBlank()) {
            Optional<Order> byStoreExt = orderRepository.findByMerchantAndStoreExternalOrderId(
                    merchantId, source, meta.storeConnectionId(), meta.externalOrderId().trim());
            if (byStoreExt.isPresent()) {
                return new DeduplicationCheckResult(
                        true,
                        dedupKey,
                        byStoreExt.get(),
                        "Duplicate external store order (" + source + " #" + meta.externalOrderId() + ")");
            }
        }

        // 3. Explicit requested orderNumber check within merchant workspace
        String reqOrderNum = meta.requestedOrderNumber() != null
                ? meta.requestedOrderNumber()
                : meta.externalOrderNumber();
        if (reqOrderNum != null && !reqOrderNum.isBlank()) {
            String normalizedNum = reqOrderNum.trim().toUpperCase(Locale.ROOT);
            if (orderRepository.existsByMerchantIdAndOrderNumberIgnoreCase(merchantId, normalizedNum)) {
                return new DeduplicationCheckResult(
                        true,
                        dedupKey,
                        null,
                        "Order number '" + normalizedNum + "' already exists in this merchant workspace");
            }
        }

        return new DeduplicationCheckResult(false, dedupKey, null, null);
    }

    public static String buildDeterministicDeduplicationKey(CanonicalOrderCandidate candidate) {
        var meta = candidate.sourceMetadata();
        if (meta == null || meta.sourceType() == null) {
            return null;
        }
        OrderSource source = meta.sourceType();
        if (meta.storeConnectionId() != null && meta.externalOrderId() != null && !meta.externalOrderId().isBlank()) {
            return source.name() + ":" + meta.storeConnectionId() + ":" + meta.externalOrderId().trim();
        }
        if (meta.externalOrderId() != null && !meta.externalOrderId().isBlank()) {
            return source.name() + ":EXT:" + meta.externalOrderId().trim().toUpperCase(Locale.ROOT);
        }
        if (source == OrderSource.CSV && meta.requestedOrderNumber() != null && !meta.requestedOrderNumber().isBlank()) {
            return "CSV:ORDNUM:" + meta.requestedOrderNumber().trim().toUpperCase(Locale.ROOT);
        }
        return null;
    }
}
