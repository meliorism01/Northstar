package com.ordexa.intake.service;

import com.ordexa.auth.entity.AuditLog;
import com.ordexa.auth.token.AuditLogRepository;
import com.ordexa.calling.events.OrderCreatedForCallingEvent;
import com.ordexa.calling.service.CallingEnrollmentService;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.intelligence.entity.CustomerBehaviouralEvent;
import com.ordexa.customer.intelligence.entity.CustomerBehaviouralEventType;
import com.ordexa.customer.intelligence.repository.CustomerBehaviouralEventRepository;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.customer.service.CustomerService;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalAddressData;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderCandidate;
import com.ordexa.intake.canonical.CanonicalOrderModels.CanonicalOrderItemData;
import com.ordexa.intake.dedup.OrderDeduplicationService;
import com.ordexa.intake.dedup.OrderDeduplicationService.DeduplicationCheckResult;
import com.ordexa.intake.validation.OrderValidationEngine;
import com.ordexa.intake.validation.OrderValidationEngine.OrderValidationReport;
import com.ordexa.order.dto.OrderDetailDto;
import com.ordexa.order.entity.FulfillmentStatus;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderAddress;
import com.ordexa.order.entity.OrderAddressType;
import com.ordexa.order.entity.OrderItem;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.OrderStatusHistory;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.entity.PaymentStatus;
import com.ordexa.order.repository.OrderAddressRepository;
import com.ordexa.order.repository.OrderRepository;
import com.ordexa.order.service.OrderService;
import com.ordexa.risk.RtoRiskAssessmentDto;
import com.ordexa.risk.RtoRiskScoringService;
import com.ordexa.risk.service.RtoRiskAssessmentService;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Single canonical persistence boundary for all Unified Order Intake channels.
 *
 * Guarantees:
 *   1. Validates candidate via {@link OrderValidationEngine}.
 *   2. Enforces source-aware idempotency via {@link OrderDeduplicationService}.
 *   3. Associates or creates merchant-scoped {@link Customer} (shared across a merchant's
 *      connected stores, never across different merchants, never merged by fuzzy name).
 *   4. Persists canonical {@link Order}, {@link OrderItem}s, {@link OrderAddress}es,
 *      {@link OrderStatusHistory}, and {@link CustomerBehaviouralEvent}s.
 *   5. Evaluates {@link RtoRiskScoringService} safely (observable, non-corrupting) and enrolls
 *      eligible COD orders atomically into the durable calling outbox without making external
 *      provider calls during ingestion.
 */
@Service
public class CanonicalOrderIngestionService {

    private static final Logger log = LoggerFactory.getLogger(CanonicalOrderIngestionService.class);

    private final OrderValidationEngine validationEngine;
    private final OrderDeduplicationService deduplicationService;
    private final CustomerService customerService;
    private final CustomerRepository customerRepository;
    private final OrderRepository orderRepository;
    private final OrderAddressRepository orderAddressRepository;
    private final CustomerBehaviouralEventRepository behaviouralEventRepository;
    private final AuditLogRepository auditLogRepository;
    private final OrderService orderService;
    private final RtoRiskScoringService rtoRiskScoringService;
    private final CallingEnrollmentService callingEnrollmentService;
    private final org.springframework.context.ApplicationEventPublisher eventPublisher;
    private final Clock clock;

    @Autowired(required = false)
    private RtoRiskAssessmentService rtoRiskAssessmentService;

    public CanonicalOrderIngestionService(
            OrderValidationEngine validationEngine,
            OrderDeduplicationService deduplicationService,
            CustomerService customerService,
            CustomerRepository customerRepository,
            OrderRepository orderRepository,
            OrderAddressRepository orderAddressRepository,
            CustomerBehaviouralEventRepository behaviouralEventRepository,
            AuditLogRepository auditLogRepository,
            OrderService orderService,
            RtoRiskScoringService rtoRiskScoringService,
            CallingEnrollmentService callingEnrollmentService,
            org.springframework.context.ApplicationEventPublisher eventPublisher,
            Clock clock) {
        this.validationEngine = validationEngine;
        this.deduplicationService = deduplicationService;
        this.customerService = customerService;
        this.customerRepository = customerRepository;
        this.orderRepository = orderRepository;
        this.orderAddressRepository = orderAddressRepository;
        this.behaviouralEventRepository = behaviouralEventRepository;
        this.auditLogRepository = auditLogRepository;
        this.orderService = orderService;
        this.rtoRiskScoringService = rtoRiskScoringService;
        this.callingEnrollmentService = java.util.Objects.requireNonNull(callingEnrollmentService);
        this.eventPublisher = java.util.Objects.requireNonNull(eventPublisher);
        this.clock = clock;
    }

    public record IngestionOutcome(
            boolean createdNew,
            boolean duplicateSkipped,
            OrderDetailDto orderDetail,
            RtoRiskAssessmentDto rtoAssessment,
            OrderValidationReport validationReport,
            String deduplicationKey
    ) {
    }

    @Transactional
    public IngestionOutcome ingestValidatedOrder(
            CanonicalOrderCandidate candidate,
            UUID expectedMerchantId,
            UUID actorUserId,
            String actorName,
            String explicitDedupKey,
            boolean returnExistingOnDuplicate,
            String clientIp) {

        OrderValidationReport report = validationEngine.validate(candidate, expectedMerchantId);
        if (!report.canCreateCanonicalOrder()) {
            String summary = report.nonValidIssues().stream()
                    .map(i -> i.field() + ": " + i.message())
                    .findFirst()
                    .orElse("Order candidate failed canonical validation");
            throw new OrdexaException(summary, ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }

        DeduplicationCheckResult dedup = deduplicationService.checkDuplicate(candidate, explicitDedupKey);
        if (dedup.duplicateDetected()) {
            if (returnExistingOnDuplicate && dedup.existingOrder() != null) {
                Order existing = dedup.existingOrder();
                OrderDetailDto dto = orderService.toDetailDto(
                        existing, existing.getItems(), existing.getStatusHistory());
                RtoRiskAssessmentDto rto = assessRtoNonBlocking(existing, existing.getCustomer());
                return new IngestionOutcome(false, true, dto, rto, report, dedup.computedDeduplicationKey());
            }
            throw new OrdexaException(
                    dedup.reason() != null ? dedup.reason() : "Duplicate order rejected",
                    ErrorCode.DUPLICATE_EXTERNAL_ORDER,
                    HttpStatus.CONFLICT);
        }

        OffsetDateTime now = OffsetDateTime.now(clock);
        Customer customer = resolveMerchantCustomer(expectedMerchantId, candidate);

        BigDecimal totalAmount = candidate.financials().totalAmount().setScale(2, RoundingMode.HALF_UP);
        OffsetDateTime effectiveOrderTime = candidate.sourceMetadata().originalCreatedAt() != null
                ? candidate.sourceMetadata().originalCreatedAt()
                : now;

        if (candidate.lifecycleStatus() != OrderStatus.CANCELLED) {
            customer.recordNewOrder(totalAmount, effectiveOrderTime);
            customerRepository.save(customer);
        }

        String resolvedOrderNumber = resolveOrderNumber(expectedMerchantId, candidate);
        PaymentMethod confirmedPaymentMethod = candidate.financials().paymentMode().toConfirmedPaymentMethodOrNull();
        PaymentStatus paymentStatus = candidate.financials().paymentStatus() != null
                ? candidate.financials().paymentStatus()
                : (confirmedPaymentMethod == PaymentMethod.COD ? PaymentStatus.PENDING : PaymentStatus.PAID);

        String shippingFormatted = candidate.shippingAddress().formattedAddress();
        String billingFormatted = (candidate.billingAddress() != null && candidate.billingAddress().formattedAddress() != null)
                ? candidate.billingAddress().formattedAddress()
                : shippingFormatted;

        Order order = new Order(
                UUID.randomUUID(),
                expectedMerchantId,
                resolvedOrderNumber,
                customer,
                candidate.sourceMetadata().sourceType(),
                candidate.lifecycleStatus() != null ? candidate.lifecycleStatus() : OrderStatus.CREATED,
                paymentStatus,
                confirmedPaymentMethod,
                candidate.financials().subtotal().setScale(2, RoundingMode.HALF_UP),
                candidate.financials().discount().setScale(2, RoundingMode.HALF_UP),
                candidate.financials().shippingCharges().setScale(2, RoundingMode.HALF_UP),
                totalAmount,
                candidate.financials().currency(),
                shippingFormatted,
                billingFormatted,
                candidate.orderNotes());

        order.setExternalOrderId(candidate.sourceMetadata().externalOrderId());
        order.setExternalOrderNumber(candidate.sourceMetadata().externalOrderNumber());
        order.setStoreConnectionId(candidate.sourceMetadata().storeConnectionId());
        order.setImportJobId(candidate.sourceMetadata().importJobId());
        order.setSourceEventId(candidate.sourceMetadata().sourceEventId());
        order.setSourcePayloadRef(candidate.sourceMetadata().sourcePayloadRef());
        order.setSourceCreatedAt(candidate.sourceMetadata().originalCreatedAt());
        order.setReceivedAt(now);
        order.setTaxAmount(candidate.financials().taxAmount().setScale(2, RoundingMode.HALF_UP));
        order.setFulfillmentStatus(candidate.fulfillmentStatus() != null
                ? candidate.fulfillmentStatus()
                : FulfillmentStatus.UNFULFILLED);
        order.setCustomerInstructions(candidate.customerInstructions());
        order.setDeduplicationKey(dedup.computedDeduplicationKey());

        for (CanonicalOrderItemData itemData : candidate.items()) {
            BigDecimal unitPrice = itemData.unitPrice().setScale(2, RoundingMode.HALF_UP);
            BigDecimal lineTotal = itemData.totalLineAmount().setScale(2, RoundingMode.HALF_UP);
            OrderItem entityItem = new OrderItem(
                    UUID.randomUUID(),
                    expectedMerchantId,
                    order,
                    itemData.productName(),
                    itemData.sku(),
                    itemData.quantity(),
                    unitPrice,
                    lineTotal);
            entityItem.setExternalProductId(itemData.externalProductId());
            entityItem.setDiscount(itemData.discount().setScale(2, RoundingMode.HALF_UP));
            entityItem.setVariantTitle(itemData.variant());
            entityItem.setSize(itemData.size());
            entityItem.setColor(itemData.color());
            order.addItem(entityItem);
        }

        String actor = (actorName != null && !actorName.isBlank())
                ? actorName
                : "INTAKE_" + candidate.sourceMetadata().sourceType().name();
        order.addStatusHistory(new OrderStatusHistory(
                UUID.randomUUID(),
                expectedMerchantId,
                order,
                null,
                order.getOrderStatus(),
                actor,
                "Ingested via Unified Order Intake (" + candidate.sourceMetadata().sourceType().name() + ")"));

        Order saved = orderRepository.save(order);

        // Persist normalized structured shipping & billing addresses
        persistOrderAddress(expectedMerchantId, saved, OrderAddressType.SHIPPING, candidate.shippingAddress());
        if (candidate.billingAddress() != null && candidate.billingAddress().formattedAddress() != null) {
            persistOrderAddress(expectedMerchantId, saved, OrderAddressType.BILLING, candidate.billingAddress());
        }

        // Customer Intelligence behavioural events
        if (customer.getTotalOrders() >= 2 && saved.getOrderStatus() != OrderStatus.CANCELLED) {
            behaviouralEventRepository.save(new CustomerBehaviouralEvent(
                    UUID.randomUUID(),
                    expectedMerchantId,
                    customer.getId(),
                    saved.getId(),
                    CustomerBehaviouralEventType.REPEAT_PURCHASE,
                    "Repeat purchase ingested (" + saved.getOrderNumber() + ")",
                    "Customer placed order #" + customer.getTotalOrders() + " via " + saved.getSource().name(),
                    now));
        }
        if (paymentStatus == PaymentStatus.PAID && saved.getOrderStatus() != OrderStatus.CANCELLED) {
            behaviouralEventRepository.save(new CustomerBehaviouralEvent(
                    UUID.randomUUID(),
                    expectedMerchantId,
                    customer.getId(),
                    saved.getId(),
                    CustomerBehaviouralEventType.PAYMENT_COMPLETED,
                    "Payment recorded for " + saved.getOrderNumber(),
                    "Payment of " + totalAmount + " " + saved.getCurrency() + " via " + confirmedPaymentMethod.name(),
                    now));
        }

        auditLogRepository.save(new AuditLog(
                expectedMerchantId,
                actorUserId,
                "ORDER_INGESTED_" + saved.getSource().name(),
                "ORDER",
                saved.getId().toString(),
                "Ingested canonical order " + saved.getOrderNumber() + " via " + saved.getSource().name(),
                clientIp));

        // Evaluate 4-pillar RTO assessment observably, then durably enroll eligible COD orders in-transaction
        RtoRiskAssessmentDto rtoAssessment = assessRtoNonBlocking(saved, customer);
        callingEnrollmentService.enrollCanonicalOrder(expectedMerchantId, saved.getId(), true);
        eventPublisher.publishEvent(new OrderCreatedForCallingEvent(expectedMerchantId, saved.getId()));

        OrderDetailDto detailDto = orderService.toDetailDto(saved, saved.getItems(), saved.getStatusHistory());
        return new IngestionOutcome(true, false, detailDto, rtoAssessment, report, dedup.computedDeduplicationKey());
    }

    private Customer resolveMerchantCustomer(UUID merchantId, CanonicalOrderCandidate candidate) {
        var c = candidate.customer();
        if (c.existingCustomerId() != null) {
            Customer existing = customerRepository.findByIdAndMerchantId(c.existingCustomerId(), merchantId)
                    .orElseThrow(() -> new ResourceNotFoundException("Selected customer not found in active merchant workspace"));
            return existing;
        }
        Customer resolved = customerService.resolveOrCreateCustomer(
                merchantId,
                c.fullName(),
                c.normalizedPhone(),
                c.email());
        boolean dirty = false;
        if (c.externalCustomerId() != null && resolved.getExternalCustomerId() == null) {
            resolved.setExternalCustomerId(c.externalCustomerId());
            dirty = true;
        }
        if (resolved.getAcquisitionSource() == null && c.customerSource() != null) {
            resolved.setAcquisitionSource(c.customerSource().name());
            dirty = true;
        }
        return dirty ? customerRepository.save(resolved) : resolved;
    }

    private void persistOrderAddress(
            UUID merchantId,
            Order savedOrder,
            OrderAddressType type,
            CanonicalAddressData addr) {
        if (addr == null) return;
        orderAddressRepository.save(new OrderAddress(
                UUID.randomUUID(),
                merchantId,
                savedOrder,
                type,
                addr.houseFlatNumber(),
                addr.addressLine1(),
                addr.addressLine2(),
                addr.locality(),
                addr.landmark(),
                addr.city(),
                addr.state(),
                addr.pincode(),
                addr.country(),
                addr.completenessStatus()));
    }

    private String resolveOrderNumber(UUID merchantId, CanonicalOrderCandidate candidate) {
        String candidateNum = candidate.sourceMetadata().requestedOrderNumber();
        if (candidateNum == null || candidateNum.isBlank()) {
            candidateNum = candidate.sourceMetadata().externalOrderNumber();
        }
        if (candidateNum != null && !candidateNum.isBlank()) {
            String clean = candidateNum.trim().toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9#_-]", "");
            if (clean.length() > 60) {
                clean = clean.substring(0, 60);
            }
            if (!clean.isEmpty() && !orderRepository.existsByMerchantIdAndOrderNumberIgnoreCase(merchantId, clean)) {
                return clean;
            }
        }
        String prefix = switch (candidate.sourceMetadata().sourceType()) {
            case SHOPIFY -> "SHP-";
            case WOOCOMMERCE -> "WOO-";
            case CSV -> "CSV-";
            case WHATSAPP_SCREENSHOT -> "WA-";
            default -> "ORD-";
        };
        String generated;
        do {
            generated = prefix + ThreadLocalRandom.current().nextInt(10000, 99999);
        } while (orderRepository.existsByMerchantIdAndOrderNumberIgnoreCase(merchantId, generated));
        return generated;
    }

    private RtoRiskAssessmentDto assessRtoNonBlocking(Order order, Customer customer) {
        try {
            if (rtoRiskAssessmentService != null) {
                rtoRiskAssessmentService.assessAndPersist(order.getMerchantId(), order.getId());
            }
            return rtoRiskScoringService.assessOrder(order, customer, null);
        } catch (Exception ex) {
            log.warn("[intake-rto] Non-fatal RTO assessment error after ingesting order {}: {}",
                    order.getOrderNumber(), ex.getMessage());
            return null;
        }
    }
}
