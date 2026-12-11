package com.ordexa.intake.config;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

@Component
@ConfigurationProperties(prefix = "ordexa.intake")
public class IntakeProperties {

    private final Storage storage = new Storage();
    private long maxScreenshotBytes = 8_388_608L; // 8 MB
    private int csvBatchSize = 100;

    public Storage getStorage() {
        return storage;
    }

    public long getMaxScreenshotBytes() {
        return maxScreenshotBytes;
    }

    public void setMaxScreenshotBytes(long maxScreenshotBytes) {
        this.maxScreenshotBytes = maxScreenshotBytes;
    }

    public int getCsvBatchSize() {
        return csvBatchSize;
    }

    public void setCsvBatchSize(int csvBatchSize) {
        this.csvBatchSize = csvBatchSize;
    }

    public static class Storage {
        private String mode = "PRIVATE_LOCAL";
        private String localRootDir = "./.intake-private-storage";
        private String supabaseUrl = "";
        private String supabaseServiceRoleKey = "";
        private String bucketName = "ordexa-private-intake";
        private long signedUrlTtlSeconds = 300L;

        public String getMode() { return mode; }
        public void setMode(String mode) { this.mode = mode; }
        public String getLocalRootDir() { return localRootDir; }
        public void setLocalRootDir(String localRootDir) { this.localRootDir = localRootDir; }
        public String getSupabaseUrl() { return supabaseUrl; }
        public void setSupabaseUrl(String supabaseUrl) { this.supabaseUrl = supabaseUrl; }
        public String getSupabaseServiceRoleKey() { return supabaseServiceRoleKey; }
        public void setSupabaseServiceRoleKey(String supabaseServiceRoleKey) { this.supabaseServiceRoleKey = supabaseServiceRoleKey; }
        public String getBucketName() { return bucketName; }
        public void setBucketName(String bucketName) { this.bucketName = bucketName; }
        public long getSignedUrlTtlSeconds() { return signedUrlTtlSeconds; }
        public void setSignedUrlTtlSeconds(long signedUrlTtlSeconds) { this.signedUrlTtlSeconds = signedUrlTtlSeconds; }
    }
}
