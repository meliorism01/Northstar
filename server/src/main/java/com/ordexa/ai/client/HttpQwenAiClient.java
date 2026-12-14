package com.ordexa.ai.client;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.ai.config.AiProperties;
import com.ordexa.ai.dto.AiDtos.AiAnalyzeRequestDto;
import com.ordexa.ai.dto.AiDtos.AiHealthDto;
import com.ordexa.ai.dto.AiDtos.AiInferencePayloadDto;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

@Component
public class HttpQwenAiClient implements QwenAiClient {

    private static final Logger log = LoggerFactory.getLogger(HttpQwenAiClient.class);

    private final AiProperties aiProperties;
    private final ObjectMapper objectMapper;
    private volatile HttpClient cachedClient;
    private volatile int cachedConnectSec = -1;

    public HttpQwenAiClient(AiProperties aiProperties, ObjectMapper objectMapper) {
        this.aiProperties = aiProperties;
        this.objectMapper = objectMapper;
    }

    @Override
    public AiInferencePayloadDto analyze(AiAnalyzeRequestDto request) {
        String baseUrl = trimTrailingSlash(aiProperties.getBaseUrl());
        try {
            String jsonBody = objectMapper.writeValueAsString(request);
            HttpRequest httpReq = HttpRequest.newBuilder(URI.create(baseUrl + "/analyze"))
                    .timeout(Duration.ofSeconds(Math.max(10, aiProperties.getRequestTimeoutSeconds())))
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(jsonBody, StandardCharsets.UTF_8))
                    .build();

            HttpResponse<String> resp = client().send(
                    httpReq, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));

            if (resp.statusCode() >= 200 && resp.statusCode() < 300) {
                return objectMapper.readValue(resp.body(), AiInferencePayloadDto.class);
            }

            String errMsg = "AI inference service returned HTTP " + resp.statusCode();
            try {
                var node = objectMapper.readTree(resp.body());
                if (node.hasNonNull("errorMessage")) {
                    errMsg = node.get("errorMessage").asText();
                }
            } catch (Exception ignored) {
            }
            log.warn("[ordexa-ai] Qwen inference failed for conversation {}: HTTP {}",
                    request.conversationId(), resp.statusCode());
            throw new OrdexaException(
                    errMsg,
                    ErrorCode.INTERNAL_ERROR,
                    resp.statusCode() >= 500 ? HttpStatus.BAD_GATEWAY : HttpStatus.UNPROCESSABLE_ENTITY);
        } catch (HttpConnectTimeoutException ex) {
            log.warn("[ordexa-ai] Connection timeout reaching AI microservice at {}", baseUrl);
            throw new OrdexaException(
                    "AI inference microservice is unreachable (connection timeout)",
                    ErrorCode.OCR_SERVICE_UNAVAILABLE,
                    HttpStatus.SERVICE_UNAVAILABLE);
        } catch (HttpTimeoutException ex) {
            log.warn("[ordexa-ai] Inference timeout for conversation {}", request.conversationId());
            throw new OrdexaException(
                    "AI inference request timed out after " + aiProperties.getRequestTimeoutSeconds() + "s",
                    ErrorCode.OCR_TIMEOUT,
                    HttpStatus.GATEWAY_TIMEOUT);
        } catch (IOException ex) {
            log.warn("[ordexa-ai] I/O error reaching AI microservice at {}: {}", baseUrl, ex.getMessage());
            throw new OrdexaException(
                    "AI inference microservice is currently unavailable",
                    ErrorCode.OCR_SERVICE_UNAVAILABLE,
                    HttpStatus.SERVICE_UNAVAILABLE);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new OrdexaException(
                    "AI inference request interrupted",
                    ErrorCode.INTERNAL_ERROR,
                    HttpStatus.SERVICE_UNAVAILABLE);
        }
    }

    @Override
    public AiHealthDto checkHealth() {
        String baseUrl = trimTrailingSlash(aiProperties.getBaseUrl());
        HttpRequest req = HttpRequest.newBuilder(URI.create(baseUrl + "/health"))
                .timeout(Duration.ofSeconds(Math.max(2, aiProperties.getConnectTimeoutSeconds())))
                .header("Accept", "application/json")
                .GET()
                .build();
        try {
            HttpResponse<String> resp = client().send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (resp.statusCode() >= 200 && resp.statusCode() < 300) {
                AiHealthDto dto = objectMapper.readValue(resp.body(), AiHealthDto.class);
                return new AiHealthDto(
                        dto.status(),
                        dto.service(),
                        dto.version(),
                        dto.modelReady(),
                        dto.modelId(),
                        dto.quantizationMode(),
                        dto.deviceUsed(),
                        dto.startupDurationMs(),
                        dto.gpuMemoryAllocatedMb(),
                        dto.modelReady() ? "Qwen3-VL intelligence engine online" : "Model initializing");
            }
            return new AiHealthDto(
                    "DEGRADED", "ordexa-ai-intelligence-service", "1.0.0", false,
                    "Qwen/Qwen3-VL-2B-Instruct", "unknown", "unknown", 0L, 0.0,
                    "AI service returned HTTP " + resp.statusCode());
        } catch (Exception ex) {
            return new AiHealthDto(
                    "UNAVAILABLE", "ordexa-ai-intelligence-service", "1.0.0", false,
                    "Qwen/Qwen3-VL-2B-Instruct", "unknown", "unknown", 0L, 0.0,
                    "AI microservice unreachable: " + ex.getMessage());
        }
    }

    private HttpClient client() {
        int sec = Math.max(2, aiProperties.getConnectTimeoutSeconds());
        if (cachedClient == null || cachedConnectSec != sec) {
            cachedConnectSec = sec;
            cachedClient = HttpClient.newBuilder()
                    .version(HttpClient.Version.HTTP_1_1)
                    .connectTimeout(Duration.ofSeconds(sec))
                    .build();
        }
        return cachedClient;
    }

    private String trimTrailingSlash(String url) {
        if (url == null) return "http://127.0.0.1:8092";
        return url.endsWith("/") ? url.substring(0, url.length() - 1) : url;
    }
}
