package com.ordexa.intake;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.ai.dto.AiDtos.AiInferencePayloadDto;
import com.ordexa.ai.dto.AiDtos.AiValidationReportDto;
import com.ordexa.ai.dto.AiDtos.DetectedIntentDto;
import com.ordexa.ai.dto.AiDtos.ExtractedAddressDto;
import com.ordexa.ai.dto.AiDtos.ExtractedCustomerDto;
import com.ordexa.ai.dto.AiDtos.ExtractedOrderItemDto;
import com.ordexa.ai.dto.AiDtos.ExtractedOrderPayloadDto;
import com.ordexa.ai.dto.AiDtos.ReconstructedMessageDto;
import com.ordexa.ai.service.AiOutputValidationService;
import com.ordexa.intake.entity.OrderDraft;
import com.ordexa.intake.model.IntakeEnums.AiValidationOutcome;
import com.ordexa.intake.model.IntakeEnums.DraftLifecycleStatus;
import com.ordexa.intake.repository.OrderDraftRepository;
import com.ordexa.order.entity.OrderSource;
import java.util.List;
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
class CanonicalValidationEngineIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private OrderDraftRepository orderDraftRepository;

    @Autowired
    private AiOutputValidationService aiOutputValidationService;

    @Test
    void aiOutputValidationDetectsSellerOnlyConfirmationDuplicateIntentsAndInvalidBounds() {
        List<ReconstructedMessageDto> msgs = List.of(
                new ReconstructedMessageDto("MSG-001", 1, "SELLER", "Your order has been confirmed.", null, 0.95, null, List.of(), false, false));

        AiInferencePayloadDto payload = new AiInferencePayloadDto(
                "CONV-1", "COMPLETED", "Qwen/Qwen3-VL-2B-Instruct", "nf4_4bit", "cuda:0", "AI_ANALYSIS_V1",
                List.of(
                        new DetectedIntentDto("ORDER_CONFIRMATION", "CUSTOMER_CONFIRMED", 0.9, List.of("Your order has been confirmed."), List.of("MSG-001"), true),
                        new DetectedIntentDto("ORDER_CONFIRMATION", "DETECTED", 0.8, List.of("dup"), List.of("MSG-999"), true),
                        new DetectedIntentDto("ADDRESS_UPDATE", "VERIFIED", 0.9, List.of("addr"), List.of("MSG-001"), true)),
                new ExtractedOrderPayloadDto(
                        List.of(new ExtractedOrderItemDto("Shirt", null, 1, "M", "Blue", null, null, 0.9)),
                        "COD", "COD", null, null, null, null, null, List.of(), List.of(), null),
                new ExtractedCustomerDto("Aarav", "9876543210", null, List.of(), 0.9),
                new ExtractedAddressDto(null, null, null, "Sector 62", null, "Noida", "UP", "201301", "India", 0.9),
                Map.of(), List.of(), List.of(), List.of(), true, 0.9, 100L, 1500.0, 900.0, null, null, "2026-12-13T00:00:00Z");

        AiValidationReportDto report = aiOutputValidationService.validate(payload, null, msgs);
        assertThat(report.valid()).isTrue();
        assertThat(report.outcome()).isEqualTo(AiValidationOutcome.ACCEPTED_WITH_WARNINGS);
        assertThat(report.warnings()).anyMatch(w -> w.contains("SELLER"));
        assertThat(report.warnings()).anyMatch(w -> w.contains("Duplicate intent"));
        assertThat(report.warnings()).anyMatch(w -> w.contains("unknown messageId"));
        assertThat(report.warnings()).anyMatch(w -> w.contains("self-verify"));

        AiValidationReportDto failed = aiOutputValidationService.validate(null, null, msgs);
        assertThat(failed.valid()).isFalse();
        assertThat(failed.outcome()).isEqualTo(AiValidationOutcome.FAILED);
    }

    private record MerchantAuth(UUID merchantId, String accessToken) {
    }

    @Test
    void canonicalValidationDraftCorrectionClarificationApprovalAndTenantIsolation() throws Exception {
        MerchantAuth merchantA = registerMerchant("Canon Store A", "canon-a-" + UUID.randomUUID() + "@ordexa.in");
        MerchantAuth merchantB = registerMerchant("Canon Store B", "canon-b-" + UUID.randomUUID() + "@ordexa.in");

        OrderDraft draft = new OrderDraft(
                UUID.randomUUID(),
                merchantA.merchantId(),
                OrderSource.WHATSAPP_SCREENSHOT,
                null, null, null, null,
                DraftLifecycleStatus.REVIEW_REQUIRED,
                true, false, "Qwen/Qwen3-VL-2B-Instruct");
        draft.setCustomerData(Map.of("fullName", "Aarav Sharma", "phone", "9876543210"));
        draft.setShippingAddressData(Map.of(
                "addressLine1", "Flat 12, Sector 62",
                "city", "Noida",
                "state", "Uttar Pradesh",
                "pincode", "201301",
                "country", "India"));
        draft.setItemsData(List.of(Map.of("productName", "Cotton Kurta", "quantity", 2, "unitPrice", "799")));
        draft.setFinancialData(Map.of("paymentMode", "COD", "currency", "INR", "totalAmount", "1598"));
        draft.setFieldProvenance(Map.of("overallConfidence", 0.88));
        OrderDraft saved = orderDraftRepository.save(draft);

        // 1. Validate draft
        MvcResult valRes = mockMvc.perform(post("/api/v1/intake/drafts/{id}/validate", saved.getId())
                        .header("Authorization", "Bearer " + merchantA.accessToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("NEEDS_REVIEW"))
                .andExpect(jsonPath("$.data.completenessScore").value(95))
                .andReturn();
        assertThat(objectMapper.readTree(valRes.getResponse().getContentAsString())
                .path("data").path("fieldResults").size()).isGreaterThanOrEqualTo(4);

        // 2. Fetch validation
        mockMvc.perform(get("/api/v1/intake/drafts/{id}/validation", saved.getId())
                        .header("Authorization", "Bearer " + merchantA.accessToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.entityId").value(saved.getId().toString()));

        // 3. Correct fields & add landmark
        String patchBody = """
                {
                  "shippingAddress": {
                    "addressLine1": "Flat 12, Sector 62",
                    "landmark": "Near Metro Gate 2",
                    "city": "Noida",
                    "state": "Uttar Pradesh",
                    "pincode": "201301",
                    "country": "India"
                  },
                  "reason": "Added landmark for COD courier"
                }
                """;
        mockMvc.perform(patch("/api/v1/intake/drafts/{id}/fields", saved.getId())
                        .header("Authorization", "Bearer " + merchantA.accessToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(patchBody))
                .andExpect(status().isOk());

        // 4. Request clarification
        mockMvc.perform(post("/api/v1/intake/drafts/{id}/clarification", saved.getId())
                        .header("Authorization", "Bearer " + merchantA.accessToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"missingFields\":[\"email\"],\"message\":\"Confirm email if invoice needed\"}"))
                .andExpect(status().isOk());

        // 5. History recorded
        MvcResult histRes = mockMvc.perform(get("/api/v1/intake/drafts/{id}/history", saved.getId())
                        .header("Authorization", "Bearer " + merchantA.accessToken()))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode histData = objectMapper.readTree(histRes.getResponse().getContentAsString()).path("data");
        assertThat(histData.size()).isGreaterThanOrEqualTo(3);

        // 6. Cross-merchant tenant isolation
        mockMvc.perform(get("/api/v1/intake/drafts/{id}/validation", saved.getId())
                        .header("Authorization", "Bearer " + merchantB.accessToken()))
                .andExpect(status().isNotFound());

        // 7. Approve draft into canonical order + Customer Intelligence + RTO Engine
        mockMvc.perform(post("/api/v1/intake/drafts/{id}/approve", saved.getId())
                        .header("Authorization", "Bearer " + merchantA.accessToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reviewNote\":\"Verified and approved\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.draft.status").value("APPROVED"))
                .andExpect(jsonPath("$.data.createdOrder.order.orderNumber").isNotEmpty());
    }

    private MerchantAuth registerMerchant(String businessName, String email) throws Exception {
        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "businessName", businessName,
                                "ownerName", "Test Owner",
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
