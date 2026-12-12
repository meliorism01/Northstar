package com.ordexa.ai.service;

import com.ordexa.ai.dto.AiDtos.ActiveOrderContextDto;
import com.ordexa.ai.dto.AiDtos.BusinessContextDto;
import com.ordexa.ai.dto.AiDtos.ReconstructedMessageDto;
import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.intake.normalization.OrderNormalizationService;
import com.ordexa.intervention.repository.InterventionPolicyRepository;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderAddressType;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.repository.OrderAddressRepository;
import com.ordexa.order.repository.OrderRepository;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Retrieves ONLY merchant-authorized business context relevant to the active conversation.
 *
 * Strict guarantees:
 *   - Never sends the entire merchant database to Qwen.
 *   - Never queries or exposes another merchant's customer or order data.
 *   - Looks up only reliably matched customer phone -> active orders & verified addresses.
 */
@Service
public class ConversationContextBuilder {

    private static final Pattern PHONE_IN_TEXT = Pattern.compile("(?:\\+?91[\\s\\-]?)?([6-9][0-9]{9})\\b");

    private final CustomerRepository customerRepository;
    private final OrderRepository orderRepository;
    private final OrderAddressRepository orderAddressRepository;
    private final InterventionPolicyRepository interventionPolicyRepository;

    public ConversationContextBuilder(
            CustomerRepository customerRepository,
            OrderRepository orderRepository,
            OrderAddressRepository orderAddressRepository,
            InterventionPolicyRepository interventionPolicyRepository) {
        this.customerRepository = customerRepository;
        this.orderRepository = orderRepository;
        this.orderAddressRepository = orderAddressRepository;
        this.interventionPolicyRepository = interventionPolicyRepository;
    }

    @Transactional(readOnly = true)
    public BusinessContextDto buildContext(
            UUID merchantId,
            String customerHintPhone,
            List<ReconstructedMessageDto> messages) {

        String candidatePhone = OrderNormalizationService.normalizePhoneNonThrowing(customerHintPhone);
        if (candidatePhone == null && messages != null) {
            for (ReconstructedMessageDto msg : messages) {
                if (msg.text() == null) continue;
                Matcher m = PHONE_IN_TEXT.matcher(msg.text());
                if (m.find()) {
                    candidatePhone = m.group(1);
                    break;
                }
            }
        }

        Customer matchedCustomer = candidatePhone != null
                ? customerRepository.findByMerchantIdAndPhoneNumber(merchantId, candidatePhone).orElse(null)
                : null;

        List<ActiveOrderContextDto> activeOrders = new ArrayList<>();
        Set<String> verifiedAddresses = new LinkedHashSet<>();

        if (matchedCustomer != null) {
            List<Order> customerOrders = orderRepository.findByMerchantIdAndCustomerIdOrderByCreatedAtDesc(
                    merchantId, matchedCustomer.getId());
            for (Order o : customerOrders) {
                if (o.getOrderStatus() != OrderStatus.CANCELLED && o.getOrderStatus() != OrderStatus.DELIVERED) {
                    activeOrders.add(new ActiveOrderContextDto(
                            o.getId().toString(),
                            o.getOrderNumber(),
                            o.getOrderStatus().name(),
                            o.getPaymentMethod() != null ? o.getPaymentMethod().name() : null,
                            o.getTotalAmount() != null ? o.getTotalAmount().toPlainString() : null,
                            o.getShippingAddress()));
                    if (activeOrders.size() >= 5) break;
                }
                orderAddressRepository.findByOrder_IdAndMerchantId(o.getId(), merchantId).stream()
                        .filter(a -> a.getAddressType() == OrderAddressType.SHIPPING)
                        .findFirst()
                        .ifPresent(addr -> {
                            String summary = String.join(", ",
                                    addr.getAddressLine1() != null ? addr.getAddressLine1() : "",
                                    addr.getCity() != null ? addr.getCity() : "",
                                    addr.getPincode() != null ? addr.getPincode() : "").replaceAll("^,\\s*|,\\s*$", "");
                            if (!summary.isBlank() && verifiedAddresses.size() < 3) {
                                verifiedAddresses.add(summary);
                            }
                        });
            }
        }

        Map<String, Object> policies = new LinkedHashMap<>();
        interventionPolicyRepository.findByMerchantId(merchantId).ifPresentOrElse(p -> {
            policies.put("codConfirmationEnabled", p.isCodConfirmationEnabled());
            policies.put("addressClarificationEnabled", p.isAddressClarificationEnabled());
            policies.put("partialAdvanceEnabled", p.isPartialAdvanceEnabled());
            policies.put("highValueCodThreshold", p.getPartialAdvanceMinOrderValue());
        }, () -> {
            policies.put("codConfirmationEnabled", true);
            policies.put("addressClarificationEnabled", true);
            policies.put("partialAdvanceEnabled", false);
        });

        return new BusinessContextDto(
                matchedCustomer != null ? matchedCustomer.getId().toString() : null,
                matchedCustomer != null ? matchedCustomer.getFullName() : null,
                new ArrayList<>(verifiedAddresses),
                activeOrders,
                policies);
    }
}
