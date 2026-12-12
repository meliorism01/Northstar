package com.ordexa.risk;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.intervention.entity.InterventionCustomerConsent;
import com.ordexa.intervention.model.InterventionEnums.ConsentStatus;
import com.ordexa.intervention.repository.InterventionCustomerConsentRepository;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.entity.PaymentStatus;
import com.ordexa.order.repository.OrderRepository;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class Phase4And5RtoNbieIntegrationTest {

    @Autowired private MockMvc mockMvc;
    @Autowired private ObjectMapper objectMapper;
    @Autowired private CustomerRepository customerRepository;
    @Autowired private OrderRepository orderRepository;
    @Autowired private InterventionCustomerConsentRepository consentRepository;

    private record MerchantAuth(UUID merchantId, String token) {}

    @Test
    void endToEndPhase4RtoAndPhase5NbieRescueScenariosAndTenantIsolation() throws Exception {
        MerchantAuth merchantA = registerMerchant("Phase45 Store A", "p45-a-" + UUID.randomUUID() + "@ordexa.in");
        MerchantAuth merchantB = registerMerchant("Phase45 Store B", "p45-b-" + UUID.randomUUID() + "@ordexa.in");

        // Update Merchant A risk configuration (versioned)
        mockMvc.perform(put("/api/v1/risk/configuration")
                        .header("Authorization", "Bearer " + merchantA.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"highTicketCodThreshold\":2000.00,\"minHistoricalSampleSize\":2}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.configVersion").value(2));

        // Create high-ticket COD customer & order with short address + granted consent
        Customer custA = customerRepository.save(new Customer(
                UUID.randomUUID(), merchantA.merchantId(), "Rohan Mehta", "+919876543210", "rohan@example.in"));
        consentRepository.save(new InterventionCustomerConsent(
                merchantA.merchantId(), custA.getId(),
                ConsentStatus.GRANTED, "WHATSAPP_SANDBOX,VOICE_SANDBOX", "CHECKOUT_OPT_IN", null, OffsetDateTime.now()));

        Order highCodOrder = new Order(
                UUID.randomUUID(), merchantA.merchantId(), "ORD-P45-001", custA,
                OrderSource.MANUAL, OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("2850.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("2850.00"),
                "INR", "Sector 62 201301", null, null);
        highCodOrder = orderRepository.save(highCodOrder);

        // Scenario 1 & 2: Assess RTO risk -> persistent record + reason codes
        MvcResult riskRes = mockMvc.perform(post("/api/v1/risk/orders/{id}/assess", highCodOrder.getId())
                        .header("Authorization", "Bearer " + merchantA.token()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.riskBand").value("HIGH"))
                .andExpect(jsonPath("$.data.engineVersion").value("RTO_ENGINE_V2"))
                .andReturn();
        assertThat(objectMapper.readTree(riskRes.getResponse().getContentAsString())
                .path("data").path("riskScore").asInt()).isGreaterThanOrEqualTo(60);

        // Risk assessment history persisted
        mockMvc.perform(get("/api/v1/risk/orders/{id}/history", highCodOrder.getId())
                        .header("Authorization", "Bearer " + merchantA.token()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1));

        // Scenario 1 & 2: NBIE recommends rescue action
        MvcResult recRes = mockMvc.perform(post("/api/v1/nbie/orders/{id}/recommend", highCodOrder.getId())
                        .header("Authorization", "Bearer " + merchantA.token()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.evaluationStatus").value("COMPLETED"))
                .andReturn();
        JsonNode recData = objectMapper.readTree(recRes.getResponse().getContentAsString()).path("data");
        String recId = recData.path("recommendationId").asText();
        String itemId = recData.path("primaryRecommendation").path("itemId").asText();

        // Approve & execute NBIE intervention
        mockMvc.perform(post("/api/v1/nbie/interventions/{id}/approve", itemId)
                        .header("Authorization", "Bearer " + merchantA.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"note\":\"Approved for WhatsApp rescue\"}"))
                .andExpect(status().isOk());

        // Send WhatsApp rescue message in Hinglish + record response
        MvcResult waRes = mockMvc.perform(post("/api/v1/nbie/whatsapp/send")
                        .header("Authorization", "Bearer " + merchantA.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "orderId", highCodOrder.getId().toString(),
                                "recommendationId", recId,
                                "workflowType", "ADDRESS_CLARIFICATION",
                                "languageCode", "hinglish"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.sandboxMode").value(true))
                .andReturn();
        String waMsgId = objectMapper.readTree(waRes.getResponse().getContentAsString()).path("data").path("id").asText();

        mockMvc.perform(post("/api/v1/nbie/whatsapp/{id}/respond", waMsgId)
                        .header("Authorization", "Bearer " + merchantA.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"customerResponse\":\"Near Metro Gate 2, confirmed\",\"confirmed\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.deliveryStatus").value("CONFIRMED"));

        // Scenario 6: Courier webhook normalization + idempotent duplicate prevention
        String courierBody = objectMapper.writeValueAsString(Map.of(
                "orderId", highCodOrder.getId().toString(),
                "courierProvider", "DELHIVERY_SANDBOX",
                "trackingId", "TRK-991",
                "externalEventId", "EVT-DLV-001",
                "rawStatus", "DELIVERED",
                "pinCode", "201301",
                "simulated", true));
        mockMvc.perform(post("/api/v1/risk/courier-events")
                        .header("Authorization", "Bearer " + merchantA.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(courierBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.duplicate").value(false));

        mockMvc.perform(post("/api/v1/risk/courier-events")
                        .header("Authorization", "Bearer " + merchantA.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(courierBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.duplicate").value(true));

        // Scenario 7: Closed-loop outcome sync + rescue analytics
        mockMvc.perform(post("/api/v1/nbie/outcomes/{orderId}", highCodOrder.getId())
                        .header("Authorization", "Bearer " + merchantA.token()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.attributionStatus").value("CONFIRMED_INTERVENTION_ASSISTED_DELIVERY"));

        mockMvc.perform(get("/api/v1/nbie/analytics")
                        .header("Authorization", "Bearer " + merchantA.token()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalInterventions").value(1))
                .andExpect(jsonPath("$.data.deliveredAfterInterventionCount").value(1));

        // PIN intelligence insufficient data threshold check (only 1 order vs minSample=2)
        mockMvc.perform(get("/api/v1/risk/pincodes/201301")
                        .header("Authorization", "Bearer " + merchantA.token()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.dataCoverage").value("INSUFFICIENT_DATA"));

        // Calibration pending check
        mockMvc.perform(get("/api/v1/risk/calibration")
                        .header("Authorization", "Bearer " + merchantA.token()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("CALIBRATION_PENDING"));

        // Scenario 8: Tenant isolation
        mockMvc.perform(get("/api/v1/risk/orders/{id}", highCodOrder.getId())
                        .header("Authorization", "Bearer " + merchantB.token()))
                .andExpect(status().isNotFound());
    }

    private MerchantAuth registerMerchant(String businessName, String email) throws Exception {
        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "businessName", businessName,
                                "ownerName", "Owner",
                                "email", email,
                                "password", "Password@123!"))))
                .andExpect(status().isCreated());

        MvcResult loginRes = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", email,
                                "password", "Password@123!"))))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode data = objectMapper.readTree(loginRes.getResponse().getContentAsString()).path("data");
        return new MerchantAuth(
                UUID.fromString(data.path("activeWorkspace").path("merchantId").asText()),
                data.path("accessToken").asText());
    }
}
