package com.ordexa.intake.validation;

import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.dedup.OrderDeduplicationService;
import com.ordexa.intake.dedup.OrderDeduplicationService.DeduplicationCheckResult;
import com.ordexa.intake.validation.CanonicalValidationDtos.DuplicateWarningItem;
import com.ordexa.order.entity.Order;
import com.ordexa.order.repository.OrderRepository;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;

/**
 * Source-aware duplicate detection:
 *   - Strong deterministic deduplication on external store order IDs / dedup keys.
 *   - Weak similarity warnings (same phone + similar total within 24h) flagged for merchant review
 *     WITHOUT ever auto-merging legitimate repeat purchases.
 */
@Service
public class DuplicateDetectionService {

    private final OrderDeduplicationService deduplicationService;
    private final CustomerRepository customerRepository;
    private final OrderRepository orderRepository;
    private final Clock clock;

    public DuplicateDetectionService(
            OrderDeduplicationService deduplicationService,
            CustomerRepository customerRepository,
            OrderRepository orderRepository,
            Clock clock) {
        this.deduplicationService = deduplicationService;
        this.customerRepository = customerRepository;
        this.orderRepository = orderRepository;
        this.clock = clock;
    }

    public List<DuplicateWarningItem> detect(CanonicalOrderCandidate candidate, UUID merchantId) {
        List<DuplicateWarningItem> warnings = new ArrayList<>();

        DeduplicationCheckResult strong = deduplicationService.checkDuplicate(candidate, null);
        if (strong.duplicateDetected() && strong.existingOrder() != null) {
            Order existing = strong.existingOrder();
            warnings.add(new DuplicateWarningItem(
                    "EXACT_EXTERNAL_OR_DEDUP_KEY",
                    existing.getId(),
                    existing.getOrderNumber(),
                    strong.reason(),
                    "HIGH"));
            return warnings;
        }

        String normPhone = candidate.customer() != null ? candidate.customer().normalizedPhone() : null;
        BigDecimal total = candidate.financials() != null ? candidate.financials().totalAmount() : null;
        if (normPhone != null) {
            Optional<Customer> custOpt = customerRepository.findByMerchantIdAndPhoneNumber(merchantId, normPhone);
            if (custOpt.isPresent()) {
                OffsetDateTime cutoff = OffsetDateTime.now(clock).minusHours(24);
                List<Order> recent = orderRepository.findByMerchantIdAndCustomerIdOrderByCreatedAtDesc(
                        merchantId, custOpt.get().getId());
                for (Order o : recent) {
                    if (o.getCreatedAt() != null && o.getCreatedAt().isAfter(cutoff)) {
                        boolean sameTotal = total != null
                                && o.getTotalAmount() != null
                                && total.compareTo(o.getTotalAmount()) == 0;
                        if (sameTotal) {
                            warnings.add(new DuplicateWarningItem(
                                    "RECENT_SIMILAR_ORDER",
                                    o.getId(),
                                    o.getOrderNumber(),
                                    "Same customer phone and matching total (" + o.getTotalAmount()
                                            + ") placed within last 24h. Review before confirming.",
                                    "MEDIUM"));
                            break;
                        }
                    }
                }
            }
        }
        return warnings;
    }
}
