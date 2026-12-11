package com.ordexa.intake.storage;

import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.intake.config.IntakeProperties;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Duration;
import java.util.HexFormat;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * Private merchant-scoped object storage implementation supporting:
 *   1. Supabase Storage Private Bucket REST API when {@code SUPABASE_URL} and
 *      {@code SUPABASE_SERVICE_ROLE_KEY} are configured with {@code mode=SUPABASE}.
 *   2. Merchant-isolated private local filesystem storage ({@code mode=PRIVATE_LOCAL})
 *      for local development and automated test suites.
 *
 * Enforces strict path traversal protection and merchant prefix verification on every read/write.
 */
@Service
public class SupabaseAndLocalPrivateStorageService implements IntakeObjectStorageService {

    private static final Logger log = LoggerFactory.getLogger(SupabaseAndLocalPrivateStorageService.class);

    private final IntakeProperties intakeProperties;
    private final byte[] signingKeyBytes;
    private final Clock clock;
    private final HttpClient httpClient;

    public SupabaseAndLocalPrivateStorageService(
            IntakeProperties intakeProperties,
            @Value("${ordexa.integrations.encryption-secret:ordexa-dev-integration-aes256-master-key-change-in-prod}")
            String signingSecret,
            Clock clock) {
        this.intakeProperties = intakeProperties;
        this.signingKeyBytes = signingSecret.getBytes(StandardCharsets.UTF_8);
        this.clock = clock;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(10))
                .build();
    }

    @Override
    public StoredObject putMerchantObject(
            UUID merchantId,
            String category,
            String relativeObjectName,
            String contentType,
            byte[] bytes) {
        if (merchantId == null || bytes == null) {
            throw new OrdexaException("Invalid storage object request", ErrorCode.INVALID_FILE_UPLOAD, HttpStatus.BAD_REQUEST);
        }
        String cleanCategory = sanitizeSegment(category);
        String cleanName = sanitizeRelativePath(relativeObjectName);
        String objectKey = "merchants/" + merchantId + "/" + cleanCategory + "/" + cleanName;
        String sha256 = sha256Hex(bytes);
        String bucket = intakeProperties.getStorage().getBucketName();

        if (isSupabaseModeConfigured()) {
            uploadToSupabaseStorage(bucket, objectKey, contentType, bytes);
        } else {
            writeToPrivateLocalRoot(objectKey, bytes);
        }

        return new StoredObject(bucket, objectKey, bytes.length, sha256);
    }

    @Override
    public InputStream openMerchantObjectStream(UUID merchantId, String objectKey) {
        verifyMerchantPrefix(merchantId, objectKey);
        if (isSupabaseModeConfigured()) {
            return new ByteArrayInputStream(downloadFromSupabaseStorage(intakeProperties.getStorage().getBucketName(), objectKey));
        }
        Path target = resolveSafeLocalPath(objectKey);
        if (!Files.exists(target)) {
            throw new ResourceNotFoundException("Stored intake object not found");
        }
        try {
            return Files.newInputStream(target);
        } catch (IOException ex) {
            throw new OrdexaException("Unable to stream stored intake object", ErrorCode.INTERNAL_ERROR, HttpStatus.INTERNAL_SERVER_ERROR);
        }
    }

    @Override
    public byte[] readMerchantObjectBytes(UUID merchantId, String objectKey) {
        verifyMerchantPrefix(merchantId, objectKey);
        if (isSupabaseModeConfigured()) {
            return downloadFromSupabaseStorage(intakeProperties.getStorage().getBucketName(), objectKey);
        }
        Path target = resolveSafeLocalPath(objectKey);
        if (!Files.exists(target)) {
            throw new ResourceNotFoundException("Stored intake object not found");
        }
        try {
            return Files.readAllBytes(target);
        } catch (IOException ex) {
            throw new OrdexaException("Unable to read stored intake object", ErrorCode.INTERNAL_ERROR, HttpStatus.INTERNAL_SERVER_ERROR);
        }
    }

    @Override
    public String createExpiringSignedAccessToken(UUID merchantId, UUID resourceId) {
        long expires = clock.instant().getEpochSecond()
                + Math.max(30L, intakeProperties.getStorage().getSignedUrlTtlSeconds());
        String sig = computeHmacHex(merchantId + ":" + resourceId + ":" + expires);
        return expires + "." + sig;
    }

    @Override
    public boolean verifySignedAccessToken(UUID merchantId, UUID resourceId, long expiresEpochSeconds, String signatureHex) {
        if (merchantId == null || resourceId == null || signatureHex == null || signatureHex.isBlank()) {
            return false;
        }
        long nowEpoch = clock.instant().getEpochSecond();
        if (nowEpoch > expiresEpochSeconds) {
            return false;
        }
        String expected = computeHmacHex(merchantId + ":" + resourceId + ":" + expiresEpochSeconds);
        return MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8),
                signatureHex.trim().getBytes(StandardCharsets.UTF_8));
    }

    private boolean isSupabaseModeConfigured() {
        var st = intakeProperties.getStorage();
        return "SUPABASE".equalsIgnoreCase(st.getMode())
                && st.getSupabaseUrl() != null && !st.getSupabaseUrl().isBlank()
                && st.getSupabaseServiceRoleKey() != null && !st.getSupabaseServiceRoleKey().isBlank();
    }

    private void uploadToSupabaseStorage(String bucket, String objectKey, String contentType, byte[] bytes) {
        var st = intakeProperties.getStorage();
        String baseUrl = st.getSupabaseUrl().replaceAll("/+$", "");
        URI uri = URI.create(baseUrl + "/storage/v1/object/" + bucket + "/" + objectKey);
        try {
            HttpRequest req = HttpRequest.newBuilder(uri)
                    .header("Authorization", "Bearer " + st.getSupabaseServiceRoleKey())
                    .header("apikey", st.getSupabaseServiceRoleKey())
                    .header("Content-Type", contentType != null ? contentType : "application/octet-stream")
                    .header("x-upsert", "true")
                    .POST(HttpRequest.BodyPublishers.ofByteArray(bytes))
                    .build();
            HttpResponse<String> res = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            if (res.statusCode() < 200 || res.statusCode() >= 300) {
                log.error("[intake-storage] Supabase Storage upload returned HTTP {}", res.statusCode());
                throw new OrdexaException("Private storage upload failed", ErrorCode.INTERNAL_ERROR, HttpStatus.BAD_GATEWAY);
            }
        } catch (OrdexaException ex) {
            throw ex;
        } catch (Exception ex) {
            throw new OrdexaException("Private cloud storage upload error", ErrorCode.INTERNAL_ERROR, HttpStatus.BAD_GATEWAY);
        }
    }

    private byte[] downloadFromSupabaseStorage(String bucket, String objectKey) {
        var st = intakeProperties.getStorage();
        String baseUrl = st.getSupabaseUrl().replaceAll("/+$", "");
        URI uri = URI.create(baseUrl + "/storage/v1/object/authenticated/" + bucket + "/" + objectKey);
        try {
            HttpRequest req = HttpRequest.newBuilder(uri)
                    .header("Authorization", "Bearer " + st.getSupabaseServiceRoleKey())
                    .header("apikey", st.getSupabaseServiceRoleKey())
                    .GET()
                    .build();
            HttpResponse<byte[]> res = httpClient.send(req, HttpResponse.BodyHandlers.ofByteArray());
            if (res.statusCode() == 404) {
                throw new ResourceNotFoundException("Stored intake object not found");
            }
            if (res.statusCode() < 200 || res.statusCode() >= 300) {
                throw new OrdexaException("Private cloud storage read failed", ErrorCode.INTERNAL_ERROR, HttpStatus.BAD_GATEWAY);
            }
            return res.body();
        } catch (OrdexaException ex) {
            throw ex;
        } catch (Exception ex) {
            throw new OrdexaException("Private cloud storage download error", ErrorCode.INTERNAL_ERROR, HttpStatus.BAD_GATEWAY);
        }
    }

    private void writeToPrivateLocalRoot(String objectKey, byte[] bytes) {
        Path target = resolveSafeLocalPath(objectKey);
        try {
            Files.createDirectories(target.getParent());
            Files.write(target, bytes);
        } catch (IOException ex) {
            throw new OrdexaException("Failed to persist private intake file", ErrorCode.INTERNAL_ERROR, HttpStatus.INTERNAL_SERVER_ERROR);
        }
    }

    private Path resolveSafeLocalPath(String objectKey) {
        Path root = Paths.get(intakeProperties.getStorage().getLocalRootDir()).toAbsolutePath().normalize();
        Path resolved = root.resolve(objectKey).normalize();
        if (!resolved.startsWith(root)) {
            throw new OrdexaException("Invalid storage object path", ErrorCode.ACCESS_DENIED, HttpStatus.FORBIDDEN);
        }
        return resolved;
    }

    private void verifyMerchantPrefix(UUID merchantId, String objectKey) {
        String expectedPrefix = "merchants/" + merchantId + "/";
        if (merchantId == null || objectKey == null || !objectKey.startsWith(expectedPrefix) || objectKey.contains("..")) {
            throw new ResourceNotFoundException("Stored object not found in active merchant workspace");
        }
    }

    private static String sanitizeSegment(String s) {
        if (s == null || s.isBlank()) return "misc";
        return s.trim().replaceAll("[^a-zA-Z0-9_-]", "_");
    }

    private static String sanitizeRelativePath(String s) {
        if (s == null || s.isBlank()) return UUID.randomUUID().toString();
        String cleaned = s.replace("\\", "/").replaceAll("\\.\\.+", "");
        return cleaned.replaceAll("[^a-zA-Z0-9._/-]", "_").replaceAll("^/+", "");
    }

    public static String sha256Hex(byte[] bytes) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(md.digest(bytes));
        } catch (Exception ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    private String computeHmacHex(String payload) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(signingKeyBytes, "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(payload.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception ex) {
            throw new IllegalStateException("HmacSHA256 unavailable", ex);
        }
    }
}
