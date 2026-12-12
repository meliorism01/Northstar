package com.ordexa.ocr;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.ocr.client.OcrClient;
import com.ordexa.ocr.dto.OcrDtos.OcrBoundingBoxDto;
import com.ordexa.ocr.dto.OcrDtos.OcrExtractedTextRegionDto;
import com.ordexa.ocr.dto.OcrDtos.OcrHealthDto;
import com.ordexa.ocr.dto.OcrDtos.OcrImageQualityDto;
import com.ordexa.ocr.dto.OcrDtos.OcrResultDto;
import com.ordexa.ocr.repository.OcrDocumentRepository;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class OcrIntegrationAndSecurityTest {

    private static final byte[] PNG_A = new byte[] {
        (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00
    };

    private static final byte[] PNG_B = new byte[] {
        (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x00
    };

    private static final byte[] PNG_C = new byte[] {
        (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x03, 0x00, 0x00, 0x00, 0x03, 0x00
    };

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private OcrDocumentRepository ocrDocumentRepository;

    @MockBean
    private OcrClient ocrClient;

    private record TenantAuth(String ownerToken, String viewerToken, UUID merchantId) {}

    private TenantAuth createWorkspace(String prefix) throws Exception {
        String uid = UUID.randomUUID().toString().substring(0, 6);
        String ownerEmail = prefix + ".owner." + uid + "@ordexa.test";
        String viewerEmail = prefix + ".viewer." + uid + "@ordexa.test";

        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "businessName", "OCR Workspace " + prefix + " " + uid,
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

    private OcrResultDto sampleOcrResult(String docId) {
        return new OcrResultDto(
                docId,
                "WHATSAPP_SCREENSHOT",
                "COMPLETED",
                "en",
                "PP-OCRv5-en",
                "cpu",
                640,
                480,
                List.of(
                        new OcrExtractedTextRegionDto(
                                "I want 2 black kurtas COD",
                                0.96,
                                null,
                                0.96,
                                new OcrBoundingBoxDto(24, 40, 290, 32),
                                1,
                                "TEXT_LINE",
                                "LEFT_ALIGNED_INCOMING",
                                null,
                                false),
                        new OcrExtractedTextRegionDto(
                                "Near MG Road Pune 411001",
                                0.94,
                                null,
                                0.94,
                                new OcrBoundingBoxDto(24, 96, 260, 30),
                                2,
                                "ADDRESS_OR_PIN_CANDIDATE",
                                "LEFT_ALIGNED_INCOMING",
                                null,
                                false)),
                "I want 2 black kurtas COD\nNear MG Road Pune 411001",
                0.95,
                false,
                142L,
                true,
                new OcrImageQualityDto(640, 480, 120.5, 45.2, 220.0, false, false, false, List.of()),
                null,
                null,
                "2026-12-12T16:00:00Z");
    }

    @Test
    void uploadExtractRetrieveDeduplicateAndSignedImageAccessWorkEndToEnd() throws Exception {
        TenantAuth tenant = createWorkspace("ocr_ok");
        when(ocrClient.checkHealth()).thenReturn(new OcrHealthDto(
                "UP", "ordexa-ocr-service", "1.0.0", true, "PP-OCRv5-en", "cpu", true, 2, 1200L, "Ready"));
        when(ocrClient.extract(any())).thenAnswer(inv -> {
            OcrClient.OcrClientRequest req = inv.getArgument(0);
            return sampleOcrResult(req.documentId());
        });

        mockMvc.perform(get("/api/v1/ocr/health")
                        .header("Authorization", "Bearer " + tenant.viewerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("UP"))
                .andExpect(jsonPath("$.data.modelReady").value(true));

        MockMultipartFile file = new MockMultipartFile("file", "wa_order.png", "image/png", PNG_A);
        MvcResult upRes = mockMvc.perform(multipart("/api/v1/ocr/documents")
                        .file(file)
                        .param("language", "en")
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.duplicateReused").value(false))
                .andExpect(jsonPath("$.data.document.processingStatus").value("COMPLETED"))
                .andExpect(jsonPath("$.data.document.blockCount").value(2))
                .andExpect(jsonPath("$.data.result.overallConfidence").value(0.95))
                .andReturn();

        JsonNode data = objectMapper.readTree(upRes.getResponse().getContentAsString()).path("data");
        String docId = data.path("document").path("id").asText();
        String signedUrl = data.path("signedImageUrl").asText();

        // Duplicate upload returns idempotently (200 OK) without calling OcrClient a second time
        mockMvc.perform(multipart("/api/v1/ocr/documents")
                        .file(file)
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.duplicateReused").value(true))
                .andExpect(jsonPath("$.data.document.id").value(docId));
        verify(ocrClient, times(1)).extract(any());

        // Document detail & result retrieval
        mockMvc.perform(get("/api/v1/ocr/documents/" + docId)
                        .header("Authorization", "Bearer " + tenant.viewerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.document.modelVersion").value("PP-OCRv5-en"));

        mockMvc.perform(get("/api/v1/ocr/documents/" + docId + "/result")
                        .header("Authorization", "Bearer " + tenant.viewerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.extractedText[0].text").value("I want 2 black kurtas COD"));

        // Signed private image URL works; tampered signature returns 403
        mockMvc.perform(get(signedUrl)).andExpect(status().isOk());
        mockMvc.perform(get(signedUrl + "bad")).andExpect(status().isForbidden());
    }

    @Test
    void enforcesAuthRbacCrossMerchantIsolationAndFileValidation() throws Exception {
        TenantAuth merchantA = createWorkspace("ocr_iso_a");
        TenantAuth merchantB = createWorkspace("ocr_iso_b");

        when(ocrClient.extract(any())).thenAnswer(inv -> {
            OcrClient.OcrClientRequest req = inv.getArgument(0);
            return sampleOcrResult(req.documentId());
        });

        // Unauthenticated upload rejected
        MockMultipartFile validFile = new MockMultipartFile("file", "chat.png", "image/png", PNG_B);
        mockMvc.perform(multipart("/api/v1/ocr/documents").file(validFile))
                .andExpect(status().isUnauthorized());

        // VIEWER upload rejected (403)
        mockMvc.perform(multipart("/api/v1/ocr/documents")
                        .file(validFile)
                        .header("Authorization", "Bearer " + merchantA.viewerToken()))
                .andExpect(status().isForbidden());

        // Unsupported spoofed file rejected (400)
        MockMultipartFile spoofed = new MockMultipartFile(
                "file", "bad.png", "image/png", "<html>not_png</html>".getBytes(StandardCharsets.UTF_8));
        mockMvc.perform(multipart("/api/v1/ocr/documents")
                        .file(spoofed)
                        .header("Authorization", "Bearer " + merchantA.ownerToken()))
                .andExpect(status().isBadRequest());

        // Merchant A uploads valid document
        MvcResult resA = mockMvc.perform(multipart("/api/v1/ocr/documents")
                        .file(validFile)
                        .header("Authorization", "Bearer " + merchantA.ownerToken()))
                .andExpect(status().isCreated())
                .andReturn();
        String docIdA = objectMapper.readTree(resA.getResponse().getContentAsString())
                .path("data").path("document").path("id").asText();

        // Merchant B cannot access or retry Merchant A's OCR document
        mockMvc.perform(get("/api/v1/ocr/documents/" + docIdA)
                        .header("Authorization", "Bearer " + merchantB.ownerToken()))
                .andExpect(status().isNotFound());

        mockMvc.perform(get("/api/v1/ocr/documents/" + docIdA + "/result")
                        .header("Authorization", "Bearer " + merchantB.ownerToken()))
                .andExpect(status().isNotFound());

        mockMvc.perform(post("/api/v1/ocr/documents/" + docIdA + "/retry")
                        .header("Authorization", "Bearer " + merchantB.ownerToken()))
                .andExpect(status().isNotFound());
    }

    @Test
    void handlesServiceUnavailableTimeoutAndAllowsSuccessfulRetry() throws Exception {
        TenantAuth tenant = createWorkspace("ocr_retry");

        // Simulate transient unavailability across initial call + retries -> marks FAILED cleanly
        when(ocrClient.extract(any()))
                .thenThrow(new OrdexaException(
                        "OCR microservice is currently unavailable",
                        ErrorCode.OCR_SERVICE_UNAVAILABLE,
                        HttpStatus.SERVICE_UNAVAILABLE));

        MockMultipartFile file = new MockMultipartFile("file", "retry_chat.png", "image/png", PNG_C);
        MvcResult failRes = mockMvc.perform(multipart("/api/v1/ocr/documents")
                        .file(file)
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.document.processingStatus").value("FAILED"))
                .andExpect(jsonPath("$.data.document.errorCode").value("OCR_SERVICE_UNAVAILABLE"))
                .andReturn();

        String docId = objectMapper.readTree(failRes.getResponse().getContentAsString())
                .path("data").path("document").path("id").asText();

        // Getting result on FAILED document returns 422 cleanly
        mockMvc.perform(get("/api/v1/ocr/documents/" + docId + "/result")
                        .header("Authorization", "Bearer " + tenant.viewerToken()))
                .andExpect(status().isUnprocessableEntity());

        // Now OCR microservice recovers -> retry succeeds!
        doAnswer(inv -> {
            OcrClient.OcrClientRequest req = inv.getArgument(0);
            return sampleOcrResult(req.documentId());
        }).when(ocrClient).extract(any());

        mockMvc.perform(post("/api/v1/ocr/documents/" + docId + "/retry")
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.document.processingStatus").value("COMPLETED"))
                .andExpect(jsonPath("$.data.result.extractedText[1].text").value("Near MG Road Pune 411001"));

        var saved = ocrDocumentRepository.findByIdAndMerchantId(UUID.fromString(docId), tenant.merchantId()).orElseThrow();
        assertThat(saved.getAttemptCount()).isGreaterThanOrEqualTo(4);
    }

    @Test
    void whatsappScreenshotUploadInvokesOcrProviderAndPersistsLinkedOcrDocument() throws Exception {
        TenantAuth tenant = createWorkspace("ocr_wa");
        when(ocrClient.extract(any())).thenAnswer(inv -> {
            OcrClient.OcrClientRequest req = inv.getArgument(0);
            return sampleOcrResult(req.documentId());
        });

        MockMultipartFile shot = new MockMultipartFile("files", "wa_live_ocr.png", "image/png", PNG_A);
        MvcResult waRes = mockMvc.perform(multipart("/api/v1/intake/whatsapp/screenshots")
                        .file(shot)
                        .param("conversationLabel", "Live OCR WhatsApp Chat")
                        .header("Authorization", "Bearer " + tenant.ownerToken()))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.screenshots[0].ocrSummary.stubImplementation").value(false))
                .andExpect(jsonPath("$.data.screenshots[0].ocrSummary.blockCount").value(2))
                .andExpect(jsonPath("$.data.screenshots[0].ocrSummary.overallConfidence").value(0.95))
                .andExpect(jsonPath("$.data.draft.status").value("REVIEW_REQUIRED"))
                .andReturn();

        UUID screenshotId = UUID.fromString(objectMapper.readTree(waRes.getResponse().getContentAsString())
                .path("data").path("screenshots").get(0).path("id").asText());
        var linkedOcrDoc = ocrDocumentRepository.findByScreenshotIdAndMerchantId(screenshotId, tenant.merchantId());
        assertThat(linkedOcrDoc).isPresent();
        assertThat(linkedOcrDoc.get().getBlockCount()).isEqualTo(2);
    }
}
