package com.ordexa.ocr.client;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.ocr.config.OcrProperties;
import com.ordexa.ocr.dto.OcrDtos.OcrHealthDto;
import com.ordexa.ocr.dto.OcrDtos.OcrResultDto;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * HTTP multipart client communicating with ORDEXA's independent Python OCR Microservice.
 * Never logs image payloads or extracted customer text.
 */
@Component
public class HttpOcrClient implements OcrClient {

    private static final Logger log = LoggerFactory.getLogger(HttpOcrClient.class);

    private final OcrProperties ocrProperties;
    private final ObjectMapper objectMapper;
    private volatile HttpClient cachedClient;
    private volatile int cachedConnectSeconds = -1;

    public HttpOcrClient(OcrProperties ocrProperties, ObjectMapper objectMapper) {
        this.ocrProperties = ocrProperties;
        this.objectMapper = objectMapper;
    }

    @Override
    public OcrResultDto extract(OcrClientRequest req) {
        String boundary = "----OrdexaOcrBoundary" + UUID.randomUUID().toString().replace("-", "");
        byte[] multipartBody = buildMultipartBody(boundary, req);
        String baseUrl = trimTrailingSlash(ocrProperties.getBaseUrl());

        HttpRequest httpRequest = HttpRequest.newBuilder(URI.create(baseUrl + "/extract"))
                .timeout(Duration.ofSeconds(Math.max(5, ocrProperties.getRequestTimeoutSeconds())))
                .header("Content-Type", "multipart/form-data; boundary=" + boundary)
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(multipartBody))
                .build();

        try {
            HttpResponse<String> response = client().send(
                    httpRequest, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));

            if (response.statusCode() >= 200 && response.statusCode() < 300) {
                return objectMapper.readValue(response.body(), OcrResultDto.class);
            }

            String errCode = "OCR_UPSTREAM_HTTP_" + response.statusCode();
            String errMsg = "OCR microservice returned HTTP " + response.statusCode();
            try {
                var node = objectMapper.readTree(response.body());
                if (node.hasNonNull("errorCode")) errCode = node.get("errorCode").asText();
                if (node.hasNonNull("errorMessage")) errMsg = node.get("errorMessage").asText();
                else if (node.hasNonNull("detail")) errMsg = node.get("detail").asText();
            } catch (Exception ignored) {
            }
            log.warn("[ordexa-ocr] Extraction failed for document {}: {} ({})", req.documentId(), errCode, response.statusCode());
            throw new OrdexaException(
                    errMsg,
                    ErrorCode.OCR_PROCESSING_FAILED,
                    response.statusCode() >= 500 ? HttpStatus.BAD_GATEWAY : HttpStatus.UNPROCESSABLE_ENTITY);
        } catch (HttpConnectTimeoutException ex) {
            log.warn("[ordexa-ocr] Connection timeout reaching OCR microservice at {}", baseUrl);
            throw new OrdexaException(
                    "OCR microservice is unreachable (connection timeout)",
                    ErrorCode.OCR_SERVICE_UNAVAILABLE,
                    HttpStatus.SERVICE_UNAVAILABLE);
        } catch (HttpTimeoutException ex) {
            log.warn("[ordexa-ocr] Request timeout calling OCR microservice for document {}", req.documentId());
            throw new OrdexaException(
                    "OCR inference request timed out after " + ocrProperties.getRequestTimeoutSeconds() + "s",
                    ErrorCode.OCR_TIMEOUT,
                    HttpStatus.GATEWAY_TIMEOUT);
        } catch (IOException ex) {
            log.warn("[ordexa-ocr] I/O error reaching OCR microservice at {}: {}", baseUrl, ex.getMessage());
            throw new OrdexaException(
                    "OCR microservice is currently unavailable",
                    ErrorCode.OCR_SERVICE_UNAVAILABLE,
                    HttpStatus.SERVICE_UNAVAILABLE);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new OrdexaException(
                    "OCR extraction interrupted",
                    ErrorCode.OCR_PROCESSING_FAILED,
                    HttpStatus.SERVICE_UNAVAILABLE);
        }
    }

    @Override
    public OcrHealthDto checkHealth() {
        String baseUrl = trimTrailingSlash(ocrProperties.getBaseUrl());
        HttpRequest req = HttpRequest.newBuilder(URI.create(baseUrl + "/health"))
                .timeout(Duration.ofSeconds(Math.max(2, ocrProperties.getConnectTimeoutSeconds())))
                .header("Accept", "application/json")
                .GET()
                .build();
        try {
            HttpResponse<String> resp = client().send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (resp.statusCode() >= 200 && resp.statusCode() < 300) {
                OcrHealthDto health = objectMapper.readValue(resp.body(), OcrHealthDto.class);
                return new OcrHealthDto(
                        health.status(),
                        health.service(),
                        health.version(),
                        health.modelReady(),
                        health.modelVersion(),
                        health.deviceUsed(),
                        health.preprocessingEnabled(),
                        health.activeConcurrencyLimit(),
                        health.startupDurationMs(),
                        health.modelReady() ? "OCR engine online and ready" : "OCR engine initializing");
            }
            return new OcrHealthDto(
                    "DEGRADED", "ordexa-ocr-service", "unknown", false,
                    "unknown", "unknown", ocrProperties.isPreprocessingEnabled(),
                    0, 0L, "OCR service returned HTTP " + resp.statusCode());
        } catch (Exception ex) {
            return new OcrHealthDto(
                    "UNAVAILABLE", "ordexa-ocr-service", "unknown", false,
                    "unknown", "unknown", ocrProperties.isPreprocessingEnabled(),
                    0, 0L, "OCR microservice unreachable: " + ex.getMessage());
        }
    }

    private HttpClient client() {
        int connectSec = Math.max(2, ocrProperties.getConnectTimeoutSeconds());
        if (cachedClient == null || cachedConnectSeconds != connectSec) {
            cachedConnectSeconds = connectSec;
            cachedClient = HttpClient.newBuilder()
                    .version(HttpClient.Version.HTTP_1_1)
                    .connectTimeout(Duration.ofSeconds(connectSec))
                    .build();
        }
        return cachedClient;
    }

    private byte[] buildMultipartBody(String boundary, OcrClientRequest req) {
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            writeTextField(out, boundary, "documentId", req.documentId());
            writeTextField(out, boundary, "sourceType", req.sourceType());
            writeTextField(out, boundary, "language", req.language());
            writeTextField(out, boundary, "preprocessingEnabled", String.valueOf(req.preprocessingEnabled()));

            String safeName = req.filename() != null ? req.filename().replace("\"", "_") : "screenshot.png";
            String mime = req.mimeType() != null ? req.mimeType() : "image/png";
            out.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
            out.write(("Content-Disposition: form-data; name=\"file\"; filename=\"" + safeName + "\"\r\n").getBytes(StandardCharsets.UTF_8));
            out.write(("Content-Type: " + mime + "\r\n\r\n").getBytes(StandardCharsets.UTF_8));
            out.write(req.imageBytes());
            out.write("\r\n".getBytes(StandardCharsets.UTF_8));
            out.write(("--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
            return out.toByteArray();
        } catch (IOException ex) {
            throw new IllegalStateException("Failed to build OCR multipart payload", ex);
        }
    }

    private void writeTextField(ByteArrayOutputStream out, String boundary, String name, String value)
            throws IOException {
        if (value == null) return;
        out.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
        out.write(("Content-Disposition: form-data; name=\"" + name + "\"\r\n\r\n").getBytes(StandardCharsets.UTF_8));
        out.write(value.getBytes(StandardCharsets.UTF_8));
        out.write("\r\n".getBytes(StandardCharsets.UTF_8));
    }

    private String trimTrailingSlash(String url) {
        if (url == null) return "http://127.0.0.1:8091";
        return url.endsWith("/") ? url.substring(0, url.length() - 1) : url;
    }
}
