package com.ordexa.ai;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.ai.client.QwenAiClient;
import com.ordexa.ai.dto.AiDtos.AiAnalyzeRequestDto;
import com.ordexa.ai.dto.AiDtos.AiHealthDto;
import com.ordexa.ai.dto.AiDtos.AiInferencePayloadDto;
import com.ordexa.ai.dto.AiDtos.ContradictionRecordDto;
import com.ordexa.ai.dto.AiDtos.DetectedIntentDto;
import com.ordexa.ai.dto.AiDtos.ExtractedAddressDto;
import com.ordexa.ai.dto.AiDtos.ExtractedCustomerDto;
import com.ordexa.ai.dto.AiDtos.ExtractedOrderItemDto;
import com.ordexa.ai.dto.AiDtos.ExtractedOrderPayloadDto;
import com.ordexa.ai.repository.AiConversationAnalysisRepository;
import com.ordexa.ai.service.AiOutputValidationService;
import com.ordexa.order.repository.OrderRepository;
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
class AiIntelligenceIntegrationAndSecurityTest {

    private static final byte[] PNG_BYTES = new byte[] {
        (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00
    };

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private AiOutputValidationService validationService;

    @Autowired
    private AiConversationAnalysisRepository analysisRepository;

    @Autowired
    private OrderRepository orderRepository;

    @MockBean
    private QwenAiClient qwenAiClient;

    private record TenantAuth(String ownerToken, String viewerToken, UUID merchantId) {}

    private TenantAuth createWorkspace(String prefix) throws Exception {
        String uid = UUID.randomUUID().toString().substring(0, 6);
        String ownerEmail = prefix + ".owner." + uid + "@ordexa.test";
        String viewerEmail = prefix + ".viewer." + uid + "@ordexa.test";

        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "businessName", "AI Workspace " + prefix + " " + uid,
                                "ownerName", "Owner " + prefix,
                                "email", ownerEmail,
                                "password", "Password@123!"))))
                .andExpect(status().isCreated());

        JsonNode ownerLogin = login(ownerEmail);
        String ownerToken = ownerLogin.path("accessToken").asText();
        String merchantId = ownerLogin.path("activeWorkspace").path("merchantId").asText();

        mockMvc.perform(post("/api/v1/merchants/" + merchantId + "/members")
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "fullName", "Viewer " + prefix,
                                "email", viewerEmail,
                                "initialPassword", "Password@123!",
                                "role", "VIEWER"))))
                .andExpect(status().isCreated());

        String viewerInitial = login(viewerEmail).path("accessToken").asText();
        MvcResult sw = mockMvc.perform(post("/api/v1/auth/select-workspace")
                        .header("Authorization", "Bearer " + viewerInitial)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("merchantId", merchantId))))
                .andExpect(status().isOk())
                .andReturn();
        String viewerToken = objectMapper.readTree(sw.getResponse().getContentAsString())
                .path("data").path("accessToken").asText();

        return new TenantAuth(ownerToken, viewerToken, UUID.fromString(merchantId));
    }

    private JsonNode login(String email) throws Exception {
        MvcResult res = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", email,
                                "password", "Password@123!"))))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(res.getResponse().getContentAsString()).path("data");
    }

    private AiInferencePayloadDto sampleQwenExtraction(String conversationId) {
        return new AiInferencePayloadDto(
                conversationId,
                "COMPLETED",
                "Qwen/Qwen3-VL-2B-Instruct",
                "nf4_4bit",
                "cuda:0 (RTX 4050)",
                "AI_ANALYSIS_V1",
                List.of(
                        new DetectedIntentDto(
                                "ORDER_INTENT",
                                "DETECTED",
                                0.96,
                                List.of("I want two black shirts"),
                                List.of("MSG-001"),
                                true),
                        new DetectedIntentDto(
                                "QUANTITY_UPDATE",
                                "CUSTOMER_CONFIRMED",
                                0.95,
                                List.of("Actually, make it three"),
                                List.of("MSG-006"),
                                true),
                        new DetectedIntentDto(
                                "ADDRESS_UPDATE",
                                "MERCHANT_REVIEW_REQUIRED",
                                0.92,
                                List.of("Change my address to Sector 62 Noida 201301"),
                                List.of("MSG-007"),
                                true),
                        new DetectedIntentDto(
                                "ORDER_CONFIRMATION",
                                "CUSTOMER_CONFIRMED",
                                0.94,
                                List.of("Yes"),
                                List.of("MSG-005"),
                                true)),
                new ExtractedOrderPayloadDto(
                        List.of(new ExtractedOrderItemDto(
                                "Black Shirt", null, 3, "XL", "Black", "XL / Black", null, 0.95)),
                        "COD",
                        "COD",
                        null,
                        null,
                        null,
                        "ORDER_INTENT",
                        "CONFIRMED",
                        List.of("Quantity updated from 2 to 3"),
                        List.of(),
                        "Deliver to Sector 62"),
                new ExtractedCustomerDto("Aarav Mehta", "9876543210", null, List.of(), 0.91),
                new ExtractedAddressDto(
                        null, null, "Sector 62", "Sector 62", "Near Metro", "Noida", "Uttar Pradesh", "201301", "India", 0.90),
                Map.of("order.items", 0.95, "order.paymentPreference", 0.93),
                List.of(),
                List.of(),
                List.of(new ContradictionRecordDto(
                        "order.items[0].quantity",
                        "2",
                        "3",
                        "MSG-001",
                        "MSG-006",
                        "Updated to latest customer instruction (3)")),
                true,
                0.94,
                420L,
                1980.0,
                1420.0,
                null,
                null,
                "2026-12-12T17:45:00Z");
    }

    @Test
    void fullAiPipelineReconstructsTracksIntentsHandlesContradictionsDeduplicatesAndSyncsDraftWithoutAutoOrder() throws Exception {
        TenantAuth tenant = createWorkspace("ai_e2e");
        when(qwenAiClient.checkHealth()).thenReturn(new AiHealthDto(
                "UP", "ordexa-ai-intelligence-service", "1.0.0", true,
                "Qwen/Qwen3-VL-2B-Instruct", "nf4_4bit", "cuda:0", 2800L, 1980.0, "Online"));
        doAnswer(inv -> {
            AiAnalyzeRequestDto req = inv.getArgument(0);
            return sampleQwenExtraction(req.conversationId());
        }).when(qwenAiClient).analyze(any());

        mockMvc.perform(get("/api/v1/ai/health")
                        .header("Authorization", "Bearer " + tenant.viewerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.modelReady").value(true))
                .andExpect(jsonPath("$.data.quantizationMode").value("nf4_4bit"));

        // Stage WhatsApp conversation + draft
        MockMultipartFile shot = new MockMultipartFile("files", "chat.png", "image/png", PNG_BYTES);
        MvcResult waRes = mockMvc.perform(multipart("/api/v1/intake/whatsapp/screenshots")
                        .file(shot)
                        .param("conversationLabel", "Aarav Shirt Order")
                        .param("customerHintName", "Aarav Mehta")
                        .param("customerHintPhone", "9876543210")
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isCreated())
                .andReturn();
        String convId = objectMapper.readTree(waRes.getResponse().getContentAsString())
                .path("data").path("conversation").path("id").asText();
        String draftId = objectMapper.readTree(waRes.getResponse().getContentAsString())
                .path("data").path("draft").path("id").asText();

        long orderCountBefore = orderRepository.countByMerchantId(tenant.merchantId());

        // Analyze reconstructed Hinglish/English follow-up conversation
        Map<String, Object> analyzePayload = Map.of(
                "sourceType", "WHATSAPP_TEXT_EXPORT",
                "textMessages", List.of(
                        "Customer: I want two black shirts",
                        "Seller: Which size?",
                        "Customer: XL",
                        "Seller: COD available",
                        "Customer: Yes",
                        "Customer: Actually, make it three",
                        "Customer: Change my address to Sector 62 Noida 201301"),
                "includeImages", false);

        MvcResult aiRes = mockMvc.perform(post("/api/v1/ai/conversations/" + convId + "/analyze")
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(analyzePayload)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.processingStatus").value("COMPLETED"))
                .andExpect(jsonPath("$.data.duplicateReused").value(false))
                .andExpect(jsonPath("$.data.intents.length()").value(4))
                .andExpect(jsonPath("$.data.structuredExtraction.order.items[0].quantity").value(3))
                .andExpect(jsonPath("$.data.structuredExtraction.contradictions[0].earlierValue").value("2"))
                .andExpect(jsonPath("$.data.structuredExtraction.contradictions[0].latestValue").value("3"))
                .andReturn();

        JsonNode aiData = objectMapper.readTree(aiRes.getResponse().getContentAsString()).path("data");
        String analysisId = aiData.path("id").asText();
        String firstIntentId = aiData.path("intents").get(0).path("id").asText();

        // Duplicate analysis request returns idempotently without re-invoking Qwen
        mockMvc.perform(post("/api/v1/ai/conversations/" + convId + "/analyze")
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(analyzePayload)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.duplicateReused").value(true));
        verify(qwenAiClient, times(1)).analyze(any());

        // Intent lifecycle update (VERIFY)
        mockMvc.perform(patch("/api/v1/ai/intents/" + firstIntentId)
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "lifecycleStatus", "VERIFIED",
                                "resolutionNote", "Confirmed by merchant"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.lifecycleStatus").value("VERIFIED"));

        // Merchant reviews and syncs into OrderDraft — STILL NEVER auto-creates a confirmed Order!
        mockMvc.perform(post("/api/v1/ai/analyses/" + analysisId + "/review")
                        .header("Authorization", "Bearer " + tenant.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "reviewStatus", "APPROVED",
                                "reviewNote", "Verified quantity=3 and address",
                                "syncToOrderDraft", true))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.reviewStatus").value("APPROVED"));

        assertThat(orderRepository.countByMerchantId(tenant.merchantId())).isEqualTo(orderCountBefore);

        mockMvc.perform(get("/api/v1/intake/whatsapp/drafts/" + draftId)
                        .header("Authorization", "Bearer " + tenant.viewerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.itemsData[0].quantity").value(3))
                .andExpect(jsonPath("$.data.shippingAddressData.pincode").value("201301"))
                .andExpect(jsonPath("$.data.financialData.paymentMode").value("COD"));
    }

    @Test
    void enforcesCrossMerchantIsolationAndDeterministicValidationOnBadModelOutput() throws Exception {
        TenantAuth merchantA = createWorkspace("ai_iso_a");
        TenantAuth merchantB = createWorkspace("ai_iso_b");

        doAnswer(inv -> {
            AiAnalyzeRequestDto req = inv.getArgument(0);
            return sampleQwenExtraction(req.conversationId());
        }).when(qwenAiClient).analyze(any());

        MockMultipartFile shot = new MockMultipartFile("files", "a.png", "image/png", PNG_BYTES);
        MvcResult waRes = mockMvc.perform(multipart("/api/v1/intake/whatsapp/screenshots")
                        .file(shot)
                        .header("Authorization", "Bearer " + merchantA.ownerToken()))
                .andExpect(status().isCreated())
                .andReturn();
        String convIdA = objectMapper.readTree(waRes.getResponse().getContentAsString())
                .path("data").path("conversation").path("id").asText();

        MvcResult aiResA = mockMvc.perform(post("/api/v1/ai/conversations/" + convIdA + "/analyze")
                        .header("Authorization", "Bearer " + merchantA.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "textMessages", List.of("Customer: Send 1 kurta 411001")))))
                .andExpect(status().isCreated())
                .andReturn();
        String analysisIdA = objectMapper.readTree(aiResA.getResponse().getContentAsString())
                .path("data").path("id").asText();

        // Merchant B blocked from accessing or reviewing Merchant A's conversation analysis
        mockMvc.perform(get("/api/v1/ai/conversations/" + convIdA + "/analysis")
                        .header("Authorization", "Bearer " + merchantB.ownerToken()))
                .andExpect(status().isNotFound());

        mockMvc.perform(post("/api/v1/ai/analyses/" + analysisIdA + "/review")
                        .header("Authorization", "Bearer " + merchantB.ownerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("reviewStatus", "APPROVED"))))
                .andExpect(status().isNotFound());

        // VIEWER cannot trigger AI inference
        mockMvc.perform(post("/api/v1/ai/conversations/" + convIdA + "/analyze")
                        .header("Authorization", "Bearer " + merchantA.viewerToken())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "textMessages", List.of("Customer: hello")))))
                .andExpect(status().isForbidden());

        // Deterministic validator rejects negative item quantity & invalid PIN
        AiInferencePayloadDto invalidOutput = new AiInferencePayloadDto(
                convIdA, "COMPLETED", "Qwen/Qwen3-VL-2B-Instruct", "nf4_4bit", "cuda:0", "AI_ANALYSIS_V1",
                List.of(),
                new ExtractedOrderPayloadDto(
                        List.of(new ExtractedOrderItemDto("Shirt", null, -2, null, null, null, null, 0.5)),
                        null, null, null, null, null, null, null, List.of(), List.of(), null),
                new ExtractedCustomerDto("Test", "123", null, List.of(), 0.4),
                new ExtractedAddressDto(null, null, null, null, null, null, null, "000123", null, 0.4),
                Map.of(), List.of(), List.of(), List.of(), true, 0.4, 100L, 0.0, 0.0, null, null, null);
        var valReport = validationService.validate(invalidOutput, null);
        assertThat(valReport.valid()).isFalse();
        assertThat(valReport.errors()).anyMatch(e -> e.contains("non-positive quantity"));
        assertThat(valReport.warnings()).anyMatch(w -> w.contains("PIN code"));
    }
}
