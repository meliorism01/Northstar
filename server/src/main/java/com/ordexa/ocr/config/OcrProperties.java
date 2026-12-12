package com.ordexa.ocr.config;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

@Component
@ConfigurationProperties(prefix = "ordexa.ocr")
public class OcrProperties {

    private boolean enabled = true;
    private String baseUrl = "http://127.0.0.1:8091";
    private int connectTimeoutSeconds = 5;
    private int requestTimeoutSeconds = 35;
    private long maxFileBytes = 8_388_608L; // 8 MB
    private long asyncThresholdBytes = 1_572_864L; // 1.5 MB
    private int maxRetries = 2;
    private long retryBackoffMs = 350L;
    private String defaultLanguage = "en";
    private boolean preprocessingEnabled = true;
    private int retentionDays = 30;
    private boolean fallbackToStubOnUnavailable = false;

    public boolean isEnabled() { return enabled; }
    public void setEnabled(boolean enabled) { this.enabled = enabled; }
    public String getBaseUrl() { return baseUrl; }
    public void setBaseUrl(String baseUrl) { this.baseUrl = baseUrl; }
    public int getConnectTimeoutSeconds() { return connectTimeoutSeconds; }
    public void setConnectTimeoutSeconds(int connectTimeoutSeconds) { this.connectTimeoutSeconds = connectTimeoutSeconds; }
    public int getRequestTimeoutSeconds() { return requestTimeoutSeconds; }
    public void setRequestTimeoutSeconds(int requestTimeoutSeconds) { this.requestTimeoutSeconds = requestTimeoutSeconds; }
    public long getMaxFileBytes() { return maxFileBytes; }
    public void setMaxFileBytes(long maxFileBytes) { this.maxFileBytes = maxFileBytes; }
    public long getAsyncThresholdBytes() { return asyncThresholdBytes; }
    public void setAsyncThresholdBytes(long asyncThresholdBytes) { this.asyncThresholdBytes = asyncThresholdBytes; }
    public int getMaxRetries() { return maxRetries; }
    public void setMaxRetries(int maxRetries) { this.maxRetries = maxRetries; }
    public long getRetryBackoffMs() { return retryBackoffMs; }
    public void setRetryBackoffMs(long retryBackoffMs) { this.retryBackoffMs = retryBackoffMs; }
    public String getDefaultLanguage() { return defaultLanguage; }
    public void setDefaultLanguage(String defaultLanguage) { this.defaultLanguage = defaultLanguage; }
    public boolean isPreprocessingEnabled() { return preprocessingEnabled; }
    public void setPreprocessingEnabled(boolean preprocessingEnabled) { this.preprocessingEnabled = preprocessingEnabled; }
    public int getRetentionDays() { return retentionDays; }
    public void setRetentionDays(int retentionDays) { this.retentionDays = retentionDays; }
    public boolean isFallbackToStubOnUnavailable() { return fallbackToStubOnUnavailable; }
    public void setFallbackToStubOnUnavailable(boolean fallbackToStubOnUnavailable) { this.fallbackToStubOnUnavailable = fallbackToStubOnUnavailable; }
}
