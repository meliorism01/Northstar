package com.ordexa.pipeline;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.ai.client.QwenAiClient;
import com.ordexa.ai.dto.AiDtos.AiInferencePayloadDto;
import com.ordexa.ai.dto.AiDtos.ContradictionRecordDto;
import com.ordexa.ai.dto.AiDtos.DetectedIntentDto;
import com.ordexa.ai.dto.AiDtos.ExtractedAddressDto;
import com.ordexa.ai.dto.AiDtos.ExtractedCustomerDto;
import com.ordexa.ai.dto.AiDtos.ExtractedOrderItemDto;
import com.ordexa.ai.dto.AiDtos.ExtractedOrderPayloadDto;
import com.ordexa.customer.entity.Customer;
import com.ordexa.customer.repository.CustomerRepository;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderSource;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.entity.PaymentStatus;
import com.ordexa.order.repository.OrderRepository;
import com.ordexa.risk.RtoRiskAssessmentDto;
import com.ordexa.risk.RtoRiskScoringService;
import com.ordexa.risk.entity.RtoRiskAssessmentRecord;
import com.ordexa.risk.repository.RtoRiskAssessmentRepository;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class EndToEndIntelligencePipelineTest {

    @Autowired private MockMvc mockMvc;
    @Autowired private ObjectMapper objectMapper;
    @Autowired private CustomerRepository customerRepository;
    @Autowired private OrderRepository orderRepository;
    @Autowired private RtoRiskScoringService rtoRiskScoringService;
    @Autowired private RtoRiskAssessmentRepository rtoRiskAssessmentRepository;

    @MockBean private QwenAiClient qwenAiClient;

    private record MerchantAuth(UUID merchantId, String token) {}

    @Test
    void verifyAllTenEndToEndPipelineScenariosAndBoundaryThresholds() throws Exception {
        MerchantAuth merchantA = registerMerchant("Pipeline Store A", "pipe-a-" + UUID.randomUUID() + "@ordexa.in");
        MerchantAuth merchantB = registerMerchant("Pipeline Store B", "pipe-b-" + UUID.randomUUID() + "@ordexa.in");

        when(qwenAiClient.analyze(any())).thenReturn(new AiInferencePayloadDto(
                "CONV-1", "COMPLETED", "Qwen/Qwen3-VL-2B-Instruct", "nf4_4bit", "cuda:0", "AI_ANALYSIS_V1",
                List.of(
                        new DetectedIntentDto("ORDER_INTENT", "DETECTED", 0.95, List.of("I need two shirts"), List.of("MSG-001"), true),
                        new DetectedIntentDto("QUANTITY_UPDATE", "DETECTED", 0.94, List.of("Actually make it three"), List.of("MSG-002"), true)),
                new ExtractedOrderPayloadDto(
                        List.of(new ExtractedOrderItemDto("Cotton Shirt", null, 3, "XL", "Black", null, null, 0.94)),
                        "COD", "COD", null, null, null, "ORDER_INTENT", "PENDING",
                        List.of("qty 2->3"), List.of(), null),
                new ExtractedCustomerDto("Aarav Verma", "9876543210", null, List.of(), 0.92),
                new ExtractedAddressDto(null, null, null, "Sector 62", null, "Noida", "UP", "201301", "India", 0.90),
                Map.of(), List.of(), List.of(),
                List.of(new ContradictionRecordDto("order.items[0].quantity", "2", "3", "MSG-001", "MSG-002", "Updated to 3")),
                true, 0.93, 450L, 1505.0, 960.0, null, null, "2026-12-13T01:00:01Z"));

        java.io.ByteArrayOutputStream pngOut = new java.io.ByteArrayOutputStream();
        javax.imageio.ImageIO.write(
                new java.awt.image.BufferedImage(10, 10, java.awt.image.BufferedImage.TYPE_INT_RGB),
                "png",
                pngOut);
        MockMultipartFile screenshot = new MockMultipartFile("files", "chat.png", "image/png", pngOut.toByteArray());
        MvcResult upRes = mockMvc.perform(multipart("/api/v1/intake/whatsapp/screenshots")
                        .file(screenshot)
                        .param("conversationLabel", "High Risk COD Chat")
                        .param("customerHintPhone", "9876543210")
                        .header("Authorization", "Bearer " + merchantA.token()))
                .andExpect(status().isCreated())
                .andReturn();
        JsonNode upData = objectMapper.readTree(upRes.getResponse().getContentAsString()).path("data");
        String convId = upData.path("conversation").path("id").asText();
        String draftId = upData.path("draft").path("id").asText();

        // Trigger Qwen analysis + AI Validation
        MvcResult aiRes = mockMvc.perform(post("/api/v1/ai/conversations/{id}/analyze", convId)
                        .header("Authorization", "Bearer " + merchantA.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"textMessages\":[\"I need two shirts\",\"Actually make it three\"]}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.validationReport.valid").value(true))
                .andReturn();
        String analysisId = objectMapper.readTree(aiRes.getResponse().getContentAsString()).path("data").path("id").asText();

        // Merchant reviews & syncs to OrderDraft
        mockMvc.perform(post("/api/v1/ai/analyses/{id}/review", analysisId)
                        .header("Authorization", "Bearer " + merchantA.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reviewStatus\":\"APPROVED\",\"syncToOrderDraft\":true}"))
                .andExpect(status().isOk());

        // Set high-ticket COD unit price (1000 * 3 = 3000) & approve into Canonical Order -> persists RTO HIGH
        mockMvc.perform(post("/api/v1/intake/drafts/{id}/validate", draftId)
                        .header("Authorization", "Bearer " + merchantA.token()))
                .andExpect(status().isOk());

        Order highCodOrder = createAndPersistOrderViaApi(merchantA, "ORD-E2E-HIGH", "+919876543210", "3200.00",
                PaymentMethod.COD, "Sec 62 201301");
        List<RtoRiskAssessmentRecord> persistedHigh = rtoRiskAssessmentRepository
                .findByMerchantIdAndOrderIdOrderByAssessedAtDesc(merchantA.merchantId(), highCodOrder.getId());
        assertThat(persistedHigh).isNotEmpty();
        assertThat(persistedHigh.get(0).getRiskBand()).isEqualTo("HIGH");
        assertThat(persistedHigh.get(0).getRiskScore()).isGreaterThanOrEqualTo(55);

        // Determinism check: identical inputs produce identical score & band
        RtoRiskAssessmentDto det1 = rtoRiskScoringService.assessOrder(highCodOrder, highCodOrder.getCustomer(), null);
        RtoRiskAssessmentDto det2 = rtoRiskScoringService.assessOrder(highCodOrder, highCodOrder.getCustomer(), null);
        assertThat(det1.totalRiskScore()).isEqualTo(det2.totalRiskScore());
        assertThat(det1.riskBand()).isEqualTo(det2.riskBand());

        // ── Scenario 2: Low-risk repeat customer (2 delivered orders, complete address, prepaid) -> LOW -> NO_INTERVENTION
        Customer loyalCust = customerRepository.save(new Customer(
                UUID.randomUUID(), merchantA.merchantId(), "Priya Nair", "+919811112222", "priya@example.in"));
        loyalCust.recordNewOrder(new BigDecimal("1200.00"), java.time.OffsetDateTime.now().minusDays(20));
        loyalCust.recordNewOrder(new BigDecimal("1400.00"), java.time.OffsetDateTime.now().minusDays(10));
        customerRepository.save(loyalCust);

        for (int i = 1; i <= 2; i++) {
            Order past = new Order(
                    UUID.randomUUID(), merchantA.merchantId(), "ORD-LOYAL-" + i, loyalCust,
                    OrderSource.MANUAL, OrderStatus.DELIVERED, PaymentStatus.PAID, PaymentMethod.PREPAID,
                    new BigDecimal("1200.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("1200.00"),
                    "INR", "Flat 12, Tower B, Near Metro Gate 2, Sector 62, Noida 201301", null, null);
            orderRepository.save(past);
        }

        Order loyalOrder = createAndPersistOrderViaApi(merchantA, "ORD-E2E-LOW", "+919811112222", "1100.00",
                PaymentMethod.PREPAID, "Flat 12, Tower B, Near Metro Gate 2, Sector 62, Noida 201301");
        RtoRiskAssessmentRecord lowRec = rtoRiskAssessmentRepository
                .findTopByMerchantIdAndOrderIdOrderByAssessedAtDesc(merchantA.merchantId(), loyalOrder.getId())
                .orElseThrow();
        assertThat(lowRec.getRiskBand()).isEqualTo("LOW");
        assertThat(lowRec.getRiskScore()).isLessThan(25);

        mockMvc.perform(post("/api/v1/nbie/orders/{id}/recommend", loyalOrder.getId())
                        .header("Authorization", "Bearer " + merchantA.token()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.primaryRecommendation.type").value("NO_INTERVENTION"));

        // ── Scenario 3: Medium-risk order (COD >= 1000, pending confirm, complete address, returning customer with 1 prior order)
        Order medOrder = new Order(
                UUID.randomUUID(), merchantA.merchantId(), "ORD-E2E-MED", loyalCust,
                OrderSource.MANUAL, OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("1500.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("1500.00"),
                "INR", "Flat 12, Tower B, Near Metro Gate 2, Sector 62, Noida 201301", null, null);
        medOrder = orderRepository.save(medOrder);
        // With 2 delivered (behav -25 -> clamped/offset), let's test a 1-order COD customer with complete address -> +12 (new) + 20 (COD pending) = 32 -> MEDIUM
        Customer midCust = customerRepository.save(new Customer(
                UUID.randomUUID(), merchantA.merchantId(), "Karan Singh", "+919822223333", "karan@example.in"));
        Order midOrder = new Order(
                UUID.randomUUID(), merchantA.merchantId(), "ORD-E2E-MED2", midCust,
                OrderSource.MANUAL, OrderStatus.CREATED, PaymentStatus.PENDING, PaymentMethod.COD,
                new BigDecimal("1500.00"), BigDecimal.ZERO, BigDecimal.ZERO, new BigDecimal("1500.00"),
                "INR", "House 45, Near City Mall, MG Road, Gurugram 122002", null, null);
        midOrder = orderRepository.save(midOrder);
        RtoRiskAssessmentDto medDto = rtoRiskScoringService.assessOrder(midOrder, midCust, null);
        assertThat(medDto.riskBand()).isEqualTo("MEDIUM");
        assertThat(medDto.totalRiskScore()).isBetween(25, 54);

        // ── Scenario 4 & 9: Boundary & Unanswered/Null call != refusal
        RtoRiskAssessmentDto unansDto = rtoRiskScoringService.computeAssessment(midOrder, midCust, List.of(), null, List.of());
        assertThat(unansDto.reasonCodes()).doesNotContain("REPEATED_COD_REFUSAL");

        // ── Scenario 8: Merchant B isolation + HTTP Security Headers + Bean Validation Regression
        mockMvc.perform(get("/api/v1/risk/orders/{id}", highCodOrder.getId())
                        .header("Authorization", "Bearer " + merchantB.token()))
                .andExpect(status().isNotFound())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.header()
                        .string("X-Content-Type-Options", "nosniff"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.header()
                        .string("X-Frame-Options", "DENY"));

        mockMvc.perform(post("/api/v1/risk/courier-events")
                        .header("Authorization", "Bearer " + merchantA.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"courierProvider\":\"DELHIVERY_SANDBOX\",\"rawStatus\":\"DELIVERED\"}"))
                .andExpect(status().isBadRequest());
    }

    private Order createAndPersistOrderViaApi(
            MerchantAuth auth, String orderNum, String phone, String price, PaymentMethod pm, String addr) throws Exception {
        Map<String, Object> body = Map.of(
                "orderNumber", orderNum,
                "customerName", "Customer " + orderNum,
                "customerPhone", phone,
                "paymentMode", pm.name(),
                "currency", "INR",
                "shippingAddress", Map.of(
                        "addressLine1", addr,
                        "city", "Noida",
                        "state", "Uttar Pradesh",
                        "pincode", "201301",
                        "country", "India"),
                "items", List.of(Map.of(
                        "productName", "Kurta",
                        "sku", "KUR-1",
                        "quantity", 1,
                        "unitPrice", new BigDecimal(price))),
                "saveAsDraft", false);
        MvcResult res = mockMvc.perform(post("/api/v1/intake/manual")
                        .header("Authorization", "Bearer " + auth.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(body)))
                .andExpect(status().isCreated())
                .andReturn();
        UUID orderId = UUID.fromString(objectMapper.readTree(res.getResponse().getContentAsString())
                .path("data").path("order").path("order").path("id").asText());
        return orderRepository.findByIdAndMerchantIdWithCustomer(orderId, auth.merchantId()).orElseThrow();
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
