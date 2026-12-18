package com.ordexa.calling.service;

import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.order.entity.FulfillmentStatus;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.entity.PaymentStatus;
import jakarta.persistence.EntityManager;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Single authoritative boundary for initial COD verification enrollment and order-lifecycle
 * reconciliation across all canonical order creation and mutation paths.
 *
 * Runs inside the caller's database transaction so canonical order persistence, session creation,
 * and durable outbox reservation commit or roll back atomically without invoking external providers.
 */
@Service
public class CallingEnrollmentService {

    private final CallingProperties callingProperties;
    private final CallingWorkflowService callingWorkflowService;
    private final EntityManager entityManager;

    public CallingEnrollmentService(
            CallingProperties callingProperties,
            CallingWorkflowService callingWorkflowService,
            EntityManager entityManager) {
        this.callingProperties = callingProperties;
        this.callingWorkflowService = callingWorkflowService;
        this.entityManager = entityManager;
    }

    public static boolean isEligibleForInitialVerification(Order order) {
        return order != null
                && order.getPaymentMethod() == PaymentMethod.COD
                && order.getOrderStatus() == OrderStatus.CREATED
                && order.getPaymentStatus() == PaymentStatus.PENDING
                && order.getFulfillmentStatus() == FulfillmentStatus.UNFULFILLED;
    }

    @Transactional
    public Optional<CallSession> enrollCanonicalOrder(
            UUID merchantId,
            UUID orderId,
            boolean autoAdmitIfPermittedWindow) {
        if (merchantId == null || orderId == null || !Boolean.TRUE.equals(callingProperties.enabled())) {
            return Optional.empty();
        }
        entityManager.flush();
        return callingWorkflowService.enrollLockedCanonicalOrder(merchantId, orderId, autoAdmitIfPermittedWindow);
    }

    @Transactional
    public void reconcileOrderLifecycle(Order order, String actor, String reason) {
        if (order == null || order.getMerchantId() == null || order.getId() == null
                || !Boolean.TRUE.equals(callingProperties.enabled())) {
            return;
        }
        if (isEligibleForInitialVerification(order)) {
            enrollCanonicalOrder(order.getMerchantId(), order.getId(), true);
            return;
        }
        entityManager.flush();
        callingWorkflowService.revokePendingVerificationForOrder(
                order.getMerchantId(), order.getId(), actor, reason);
    }

    @Transactional
    public void revokeBeforeDelete(UUID merchantId, UUID orderId, String actor) {
        if (merchantId == null || orderId == null || !Boolean.TRUE.equals(callingProperties.enabled())) {
            return;
        }
        callingWorkflowService.revokeAndDetachBeforeOrderDelete(merchantId, orderId, actor);
    }
}
