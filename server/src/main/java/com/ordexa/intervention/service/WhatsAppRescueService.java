package com.ordexa.intervention.service;

import com.ordexa.calling.entity.CallBusinessAction;
import com.ordexa.calling.entity.CustomerCallingPreference;
import com.ordexa.calling.entity.OptOutScope;
import com.ordexa.calling.repository.CallBusinessActionRepository;
import com.ordexa.calling.repository.CustomerCallingPreferenceRepository;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.intervention.entity.InterventionCustomerConsent;
import com.ordexa.intervention.entity.WhatsAppRescueMessage;
import com.ordexa.intervention.model.InterventionEnums.ConsentStatus;
import com.ordexa.intervention.repository.InterventionCustomerConsentRepository;
import com.ordexa.intervention.repository.WhatsAppRescueMessageRepository;
import com.ordexa.order.entity.Order;
import com.ordexa.order.repository.OrderRepository;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Reusable multi-language WhatsApp rescue workflow service (Sandbox-safe).
 * Supports English (en), Hindi (hi), and Hinglish (hinglish).
 * Strictly enforces customer consent and DND opt-outs before dispatching.
 */
@Service
public class WhatsAppRescueService {

    public record SendWhatsAppRescueRequest(
            @jakarta.validation.constraints.NotNull(message = "orderId is required") UUID orderId,
            UUID recommendationId,
            String workflowType,
            String languageCode,
            String idempotencyKey
    ) {
    }

    public record WhatsAppResponseRequest(
            String customerResponse,
            boolean confirmed
    ) {
    }

    private static final Map<String, Map<String, String>> TEMPLATES = Map.of(
            "COD_CONFIRMATION", Map.of(
                    "en", "Hello! We received your order %s. Please confirm whether you would like us to proceed with this COD order.",
                    "hi", "नमस्ते! हमें आपका ऑर्डर %s प्राप्त हुआ है। कृपया पुष्टि करें कि क्या आप इस COD ऑर्डर को आगे बढ़ाना चाहते हैं।",
                    "hinglish", "Hello! Aapka order %s receive hua hai. Please confirm karein ki aap is COD order ko proceed karna chahte hain."
            ),
            "ADDRESS_CLARIFICATION", Map.of(
                    "en", "Could you please share a nearby landmark for order %s to help our delivery partner locate your address?",
                    "hi", "कृपया ऑर्डर %s के लिए अपने पते के पास का कोई लैंडमार्क साझा करें ताकि डिलीवरी पार्टनर आसानी से पहुँच सके।",
                    "hinglish", "Order %s ke liye please ek nearby landmark share karein taaki delivery partner aapka address easily locate kar sake."
            ),
            "PREPAID_CONVERSION", Map.of(
                    "en", "Would you prefer to complete payment online for order %s? We can share the available prepaid payment option.",
                    "hi", "क्या आप ऑर्डर %s का भुगतान ऑनलाइन करना पसंद करेंगे? हम उपलब्ध प्रीपेड विकल्प साझा कर सकते हैं।",
                    "hinglish", "Kya aap order %s ka payment online complete karna chahenge? Hum available prepaid option share kar sakte hain."
            )
    );

    private final WhatsAppRescueMessageRepository messageRepository;
    private final OrderRepository orderRepository;
    private final InterventionCustomerConsentRepository consentRepository;
    private final CustomerCallingPreferenceRepository callingPreferenceRepository;
    private final RescueAnalyticsService rescueAnalyticsService;
    private final Clock clock;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private CallBusinessActionRepository callBusinessActionRepository;

    public WhatsAppRescueService(
            WhatsAppRescueMessageRepository messageRepository,
            OrderRepository orderRepository,
            InterventionCustomerConsentRepository consentRepository,
            CustomerCallingPreferenceRepository callingPreferenceRepository,
            RescueAnalyticsService rescueAnalyticsService,
            Clock clock) {
        this.messageRepository = messageRepository;
        this.orderRepository = orderRepository;
        this.consentRepository = consentRepository;
        this.callingPreferenceRepository = callingPreferenceRepository;
        this.rescueAnalyticsService = rescueAnalyticsService;
        this.clock = clock;
    }

    @Transactional
    public WhatsAppRescueMessage sendRescueMessage(UUID merchantId, SendWhatsAppRescueRequest req) {
        Order order = orderRepository.findByIdAndMerchantIdWithCustomer(req.orderId(), merchantId)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found in merchant workspace"));

        String workflow = req.workflowType() != null ? req.workflowType().trim().toUpperCase(Locale.ROOT) : "COD_CONFIRMATION";
        String lang = req.languageCode() != null ? req.languageCode().trim().toLowerCase(Locale.ROOT) : "en";
        if (!List.of("en", "hi", "hinglish").contains(lang)) {
            lang = "en";
        }

        String idemp = (req.idempotencyKey() != null && !req.idempotencyKey().isBlank())
                ? req.idempotencyKey().trim()
                : "WA:" + merchantId + ":" + order.getId() + ":" + workflow + ":" + lang;

        Optional<WhatsAppRescueMessage> existing = messageRepository.findByIdempotencyKey(idemp);
        if (existing.isPresent()) {
            return existing.get();
        }

        // Enforce consent & DND opt-out
        Optional<InterventionCustomerConsent> consentOpt = consentRepository
                .findByMerchantIdAndCustomerId(merchantId, order.getCustomer().getId());
        if (consentOpt.isEmpty() || consentOpt.get().getConsentStatus() != ConsentStatus.GRANTED) {
            throw new OrdexaException(
                    "WhatsApp rescue blocked: customer communication consent is not GRANTED.",
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.CONFLICT);
        }

        Optional<CustomerCallingPreference> prefOpt = callingPreferenceRepository
                .findByMerchantIdAndCustomerId(merchantId, order.getCustomer().getId());
        boolean provisionalAllChannel = callBusinessActionRepository != null
                && callBusinessActionRepository
                        .findByMerchantIdAndCustomerIdAndProvisionalOptOutActiveTrue(merchantId, order.getCustomer().getId())
                        .stream()
                        .anyMatch(a -> a.getOptOutScope() == OptOutScope.ALL_CHANNELS);
        if ((prefOpt.isPresent() && prefOpt.get().blocksNonVoiceOutreach()) || provisionalAllChannel) {
            throw new OrdexaException(
                    "WhatsApp rescue blocked: customer opted out of all outreach channels.",
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.CONFLICT);
        }

        Map<String, String> langMap = TEMPLATES.getOrDefault(workflow, TEMPLATES.get("COD_CONFIRMATION"));
        String templateBody = String.format(langMap.getOrDefault(lang, langMap.get("en")), order.getOrderNumber());

        WhatsAppRescueMessage saved = messageRepository.save(new WhatsAppRescueMessage(
                UUID.randomUUID(),
                merchantId,
                order.getId(),
                order.getCustomer().getId(),
                req.recommendationId(),
                workflow,
                lang,
                "ORDEXA_" + workflow + "_" + lang.toUpperCase(Locale.ROOT),
                templateBody,
                "SENT",
                true,
                idemp,
                OffsetDateTime.now(clock)));

        rescueAnalyticsService.recordAttempt(
                merchantId, order, req.recommendationId(), workflow, "WHATSAPP_SANDBOX");
        return saved;
    }

    @Transactional
    public WhatsAppRescueMessage recordCustomerResponse(UUID merchantId, UUID messageId, WhatsAppResponseRequest req) {
        WhatsAppRescueMessage msg = messageRepository.findById(messageId)
                .filter(m -> m.getMerchantId().equals(merchantId))
                .orElseThrow(() -> new ResourceNotFoundException("WhatsApp rescue message not found"));

        msg.setDeliveryStatus(req.confirmed() ? "CONFIRMED" : "RESPONDED");
        msg.setCustomerResponse(req.customerResponse());
        msg.setRespondedAt(OffsetDateTime.now(clock));
        WhatsAppRescueMessage saved = messageRepository.save(msg);

        rescueAnalyticsService.recordCustomerResponse(merchantId, msg.getOrderId(), req.confirmed());
        return saved;
    }

    @Transactional(readOnly = true)
    public List<WhatsAppRescueMessage> listOrderMessages(UUID merchantId, UUID orderId) {
        return messageRepository.findByMerchantIdAndOrderIdOrderBySentAtDesc(merchantId, orderId);
    }
}
