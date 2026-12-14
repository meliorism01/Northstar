package com.ordexa.ai.config;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

@Component
@ConfigurationProperties(prefix = "ordexa.ai")
public class AiProperties {

    private boolean enabled = true;
    private String baseUrl = "http://127.0.0.1:8092";
    private int connectTimeoutSeconds = 5;
    private int requestTimeoutSeconds = 150;
    private int maxRetries = 1;
    private long retryBackoffMs = 500L;
    private boolean includeScreenshotImages = false;
    private boolean fallbackToStubOnUnavailable = true;

    public boolean isEnabled() { return enabled; }
    public void setEnabled(boolean enabled) { this.enabled = enabled; }
    public String getBaseUrl() { return baseUrl; }
    public void setBaseUrl(String baseUrl) { this.baseUrl = baseUrl; }
    public int getConnectTimeoutSeconds() { return connectTimeoutSeconds; }
    public void setConnectTimeoutSeconds(int connectTimeoutSeconds) { this.connectTimeoutSeconds = connectTimeoutSeconds; }
    public int getRequestTimeoutSeconds() { return requestTimeoutSeconds; }
    public void setRequestTimeoutSeconds(int requestTimeoutSeconds) { this.requestTimeoutSeconds = requestTimeoutSeconds; }
    public int getMaxRetries() { return maxRetries; }
    public void setMaxRetries(int maxRetries) { this.maxRetries = maxRetries; }
    public long getRetryBackoffMs() { return retryBackoffMs; }
    public void setRetryBackoffMs(long retryBackoffMs) { this.retryBackoffMs = retryBackoffMs; }
    public boolean isIncludeScreenshotImages() { return includeScreenshotImages; }
    public void setIncludeScreenshotImages(boolean includeScreenshotImages) { this.includeScreenshotImages = includeScreenshotImages; }
    public boolean isFallbackToStubOnUnavailable() { return fallbackToStubOnUnavailable; }
    public void setFallbackToStubOnUnavailable(boolean fallbackToStubOnUnavailable) { this.fallbackToStubOnUnavailable = fallbackToStubOnUnavailable; }
}
