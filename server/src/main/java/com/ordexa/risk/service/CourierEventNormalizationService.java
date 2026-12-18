package com.ordexa.risk.service;

import com.ordexa.calling.service.CallingEnrollmentService;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.repository.OrderRepository;
import com.ordexa.risk.entity.CourierEvent;
import com.ordexa.risk.entity.NormalizedCourierEvent;
import com.ordexa.risk.repository.CourierEventRepository;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Extensible courier event normalization & idempotent webhook ingestion.
 */
@Service
public class CourierEventNormalizationService {

    public record IngestCourierEventRequest(
            @jakarta.validation.constraints.NotNull(message = "orderId is required") UUID orderId,
            String courierProvider,
            String trackingId,
            String externalEventId,
            String rawStatus,
            String pinCode,
            Boolean simulated,
            String payloadRef,
            OffsetDateTime eventTimestamp
    ) {
    }

    public record CourierIngestResult(boolean duplicate, CourierEvent event) {
    }

    private static final Map<String, NormalizedCourierEvent> STATUS_MAPPINGS = Map.ofEntries(
            Map.entry("DELIVERED", NormalizedCourierEvent.DELIVERED),
            Map.entry("DLVD", NormalizedCourierEvent.DELIVERED),
            Map.entry("OUT_FOR_DELIVERY", NormalizedCourierEvent.OUT_FOR_DELIVERY),
            Map.entry("OFD", NormalizedCourierEvent.OUT_FOR_DELIVERY),
            Map.entry("IN_TRANSIT", NormalizedCourierEvent.IN_TRANSIT),
            Map.entry("PICKED_UP", NormalizedCourierEvent.PICKED_UP),
            Map.entry("SHIPMENT_CREATED", NormalizedCourierEvent.SHIPMENT_CREATED),
            Map.entry("READY_TO_SHIP", NormalizedCourierEvent.READY_TO_SHIP),
            Map.entry("NDR", NormalizedCourierEvent.NDR_RAISED),
            Map.entry("NDR_RAISED", NormalizedCourierEvent.NDR_RAISED),
            Map.entry("UNDELIVERED", NormalizedCourierEvent.DELIVERY_ATTEMPT_FAILED),
            Map.entry("DELIVERY_ATTEMPT_FAILED", NormalizedCourierEvent.DELIVERY_ATTEMPT_FAILED),
            Map.entry("CUSTOMER_REFUSED", NormalizedCourierEvent.CUSTOMER_REFUSED),
            Map.entry("REFUSED_BY_BUYER", NormalizedCourierEvent.CUSTOMER_REFUSED),
            Map.entry("ADDRESS_ISSUE", NormalizedCourierEvent.ADDRESS_ISSUE),
            Map.entry("CUSTOMER_UNAVAILABLE", NormalizedCourierEvent.CUSTOMER_UNAVAILABLE),
            Map.entry("RTO_INITIATED", NormalizedCourierEvent.RTO_INITIATED),
            Map.entry("RTO_IN_TRANSIT", NormalizedCourierEvent.RTO_IN_TRANSIT),
            Map.entry("RTO_DELIVERED", NormalizedCourierEvent.RTO_DELIVERED),
            Map.entry("RTO", NormalizedCourierEvent.RTO_DELIVERED),
            Map.entry("CANCELLED", NormalizedCourierEvent.SHIPMENT_CANCELLED),
            Map.entry("SHIPMENT_CANCELLED", NormalizedCourierEvent.SHIPMENT_CANCELLED)
    );

    private final CourierEventRepository courierEventRepository;
    private final OrderRepository orderRepository;
    private final PinCodeIntelligenceService pinCodeService;
    private final CallingEnrollmentService callingEnrollmentService;
    private final Clock clock;

    public CourierEventNormalizationService(
            CourierEventRepository courierEventRepository,
            OrderRepository orderRepository,
            PinCodeIntelligenceService pinCodeService,
            CallingEnrollmentService callingEnrollmentService,
            Clock clock) {
        this.courierEventRepository = courierEventRepository;
        this.orderRepository = orderRepository;
        this.pinCodeService = pinCodeService;
        this.callingEnrollmentService = java.util.Objects.requireNonNull(callingEnrollmentService);
        this.clock = clock;
    }

    public NormalizedCourierEvent normalizeStatus(String rawStatus) {
        if (rawStatus == null || rawStatus.isBlank()) {
            return NormalizedCourierEvent.IN_TRANSIT;
        }
        String key = rawStatus.trim().toUpperCase(Locale.ROOT).replace(' ', '_').replace('-', '_');
        if (STATUS_MAPPINGS.containsKey(key)) {
            return STATUS_MAPPINGS.get(key);
        }
        if (key.contains("RTO") && key.contains("DELIVER")) return NormalizedCourierEvent.RTO_DELIVERED;
        if (key.contains("RTO")) return NormalizedCourierEvent.RTO_INITIATED;
        if (key.contains("REFUS")) return NormalizedCourierEvent.CUSTOMER_REFUSED;
        if (key.contains("ADDRESS")) return NormalizedCourierEvent.ADDRESS_ISSUE;
        if (key.contains("UNAVAILABLE") || key.contains("NOT_AVAILABLE")) return NormalizedCourierEvent.CUSTOMER_UNAVAILABLE;
        if (key.contains("NDR") || key.contains("FAILED")) return NormalizedCourierEvent.NDR_RAISED;
        if (key.contains("DELIVERED")) return NormalizedCourierEvent.DELIVERED;
        if (key.contains("CANCEL")) return NormalizedCourierEvent.SHIPMENT_CANCELLED;
        return NormalizedCourierEvent.IN_TRANSIT;
    }

    @Transactional
    public CourierIngestResult ingestEvent(UUID merchantId, IngestCourierEventRequest req) {
        Order order = orderRepository.findByIdAndMerchantIdWithCustomer(req.orderId(), merchantId)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found in merchant workspace"));

        String provider = req.courierProvider() != null ? req.courierProvider().trim().toUpperCase(Locale.ROOT) : "SANDBOX_COURIER";
        String extId = req.externalEventId() != null && !req.externalEventId().isBlank()
                ? req.externalEventId().trim()
                : UUID.randomUUID().toString();

        Optional<CourierEvent> existing = courierEventRepository
                .findByMerchantIdAndCourierProviderAndExternalEventId(merchantId, provider, extId);
        if (existing.isPresent()) {
            return new CourierIngestResult(true, existing.get());
        }

        NormalizedCourierEvent norm = normalizeStatus(req.rawStatus());
        OffsetDateTime now = OffsetDateTime.now(clock);
        OffsetDateTime evtTs = req.eventTimestamp() != null ? req.eventTimestamp() : now;

        CourierEvent saved = courierEventRepository.save(new CourierEvent(
                UUID.randomUUID(),
                merchantId,
                order.getId(),
                provider,
                req.trackingId(),
                extId,
                req.rawStatus() != null ? req.rawStatus() : norm.name(),
                norm,
                req.pinCode(),
                Boolean.TRUE.equals(req.simulated()),
                req.payloadRef(),
                evtTs,
                now));

        // Update order lifecycle safely for terminal delivery events
        if (norm == NormalizedCourierEvent.DELIVERED && order.getOrderStatus() != OrderStatus.DELIVERED) {
            order.setOrderStatus(OrderStatus.DELIVERED);
            Order savedOrder = orderRepository.save(order);
            callingEnrollmentService.reconcileOrderLifecycle(
                    savedOrder, "COURIER_EVENT", "Courier marked order DELIVERED");
        }

        pinCodeService.recordOutcome(merchantId, req.pinCode(), norm);
        return new CourierIngestResult(false, saved);
    }

    @Transactional(readOnly = true)
    public List<CourierEvent> getOrderEvents(UUID merchantId, UUID orderId) {
        return courierEventRepository.findByMerchantIdAndOrderIdOrderByEventTimestampDesc(merchantId, orderId);
    }
}
