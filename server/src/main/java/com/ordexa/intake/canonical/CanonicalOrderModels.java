package com.ordexa.intake.canonical;

import com.ordexa.intake.model.IntakeEnums.CanonicalPaymentMode;
import com.ordexa.order.entity.AddressCompletenessStatus;
import com.ordexa.order.entity.FulfillmentStatus;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentStatus;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Shared canonical data model across all order intake sources
 * (Shopify, WooCommerce, CSV, Manual, WhatsApp Screenshots, and future Marketplaces).
 */
public final class CanonicalOrderModels {

    private CanonicalOrderModels() {
    }

    public record RawSourceOrderInput(
            UUID merchantId,
            OrderSource source,
            UUID storeConnectionId,
            UUID importJobId,
            String externalOrderId,
            String externalOrderNumber,
            String requestedOrderNumber,
            String sourceEventId,
            String sourcePayloadRef,
            String rawCreatedAt,
            String rawCurrency,
            String rawPaymentMode,
            String rawPaymentStatus,
            String rawFulfillmentStatus,
            String rawLifecycleStatus,
            String rawSubtotal,
            String rawDiscount,
            String rawShippingFee,
            String rawTaxAmount,
            String rawTotalAmount,
            RawCustomerInput customer,
            RawAddressInput shippingAddress,
            RawAddressInput billingAddress,
            List<RawOrderItemInput> items,
            String orderNotes,
            String customerInstructions,
            Map<String, Object> extraAttributes
    ) {
    }

    public record RawCustomerInput(
            UUID existingCustomerId,
            String externalCustomerId,
            String fullName,
            String phone,
            String email
    ) {
    }

    public record RawAddressInput(
            String fullTextAddress,
            String houseFlatNumber,
            String addressLine1,
            String addressLine2,
            String locality,
            String landmark,
            String city,
            String state,
            String pincode,
            String country
    ) {
    }

    public record RawOrderItemInput(
            String externalProductId,
            String productName,
            String sku,
            String rawQuantity,
            String rawUnitPrice,
            String rawDiscount,
            String variant,
            String size,
            String color,
            String rawLineTotal
    ) {
    }

    // ── Normalized Canonical Structures ──────────────────────────────────────

    public record CanonicalCustomerData(
            UUID existingCustomerId,
            String externalCustomerId,
            String fullName,
            String rawPhone,
            String normalizedPhone,
            String email,
            OrderSource customerSource
    ) {
    }

    public record CanonicalAddressData(
            String houseFlatNumber,
            String addressLine1,
            String addressLine2,
            String locality,
            String landmark,
            String city,
            String state,
            String pincode,
            String country,
            String formattedAddress,
            AddressCompletenessStatus completenessStatus
    ) {
    }

    public record CanonicalOrderItemData(
            String externalProductId,
            String productName,
            String sku,
            Integer quantity,
            String rawQuantity,
            BigDecimal unitPrice,
            String rawUnitPrice,
            BigDecimal discount,
            String variant,
            String size,
            String color,
            BigDecimal totalLineAmount
    ) {
    }

    public record CanonicalFinancialData(
            String currency,
            BigDecimal subtotal,
            BigDecimal discount,
            BigDecimal shippingCharges,
            BigDecimal taxAmount,
            BigDecimal totalAmount,
            CanonicalPaymentMode paymentMode,
            String rawPaymentMode,
            PaymentStatus paymentStatus
    ) {
    }

    public record CanonicalSourceMetadata(
            OrderSource sourceType,
            UUID storeConnectionId,
            UUID importJobId,
            String externalOrderId,
            String externalOrderNumber,
            String requestedOrderNumber,
            String sourceEventId,
            String sourcePayloadRef,
            OffsetDateTime originalCreatedAt,
            OffsetDateTime receivedAt
    ) {
    }

    public record CanonicalOrderCandidate(
            UUID merchantId,
            CanonicalSourceMetadata sourceMetadata,
            CanonicalCustomerData customer,
            CanonicalAddressData shippingAddress,
            CanonicalAddressData billingAddress,
            List<CanonicalOrderItemData> items,
            CanonicalFinancialData financials,
            FulfillmentStatus fulfillmentStatus,
            OrderStatus lifecycleStatus,
            String orderNotes,
            String customerInstructions
    ) {
    }
}
