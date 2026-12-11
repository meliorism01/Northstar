package com.ordexa.integration.config;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

@Component
@ConfigurationProperties(prefix = "ordexa.integrations")
public class IntegrationProperties {

    private final Shopify shopify = new Shopify();
    private final Woocommerce woocommerce = new Woocommerce();

    public Shopify getShopify() {
        return shopify;
    }

    public Woocommerce getWoocommerce() {
        return woocommerce;
    }

    public static class Shopify {
        private String apiVersion = "2025-01";
        private String clientId = "";
        private String clientSecret = "";
        private String scopes = "read_orders,read_customers,read_products,read_fulfillments";
        private String redirectUri = "http://localhost:8080/api/v1/integrations/shopify/callback";

        public String getApiVersion() { return apiVersion; }
        public void setApiVersion(String apiVersion) { this.apiVersion = apiVersion; }
        public String getClientId() { return clientId; }
        public void setClientId(String clientId) { this.clientId = clientId; }
        public String getClientSecret() { return clientSecret; }
        public void setClientSecret(String clientSecret) { this.clientSecret = clientSecret; }
        public String getScopes() { return scopes; }
        public void setScopes(String scopes) { this.scopes = scopes; }
        public String getRedirectUri() { return redirectUri; }
        public void setRedirectUri(String redirectUri) { this.redirectUri = redirectUri; }
    }

    public static class Woocommerce {
        private String apiVersion = "wc/v3";

        public String getApiVersion() { return apiVersion; }
        public void setApiVersion(String apiVersion) { this.apiVersion = apiVersion; }
    }
}
