package com.ordexa.integration.woocommerce;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Dedicated WooCommerce REST API v3 client (`wc/v3/orders`).
 *
 * Uses Basic Auth over HTTPS with decrypted consumer key & consumer secret at request time only,
 * supporting paginated order retrieval and structured error reporting.
 */
@Component
public class WooCommerceRestClient {

    private final ObjectMapper objectMapper;
    private final HttpClient httpClient;

    public WooCommerceRestClient(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(10))
                .build();
    }

    public List<JsonNode> fetchPaginatedOrders(
            String storeBaseUrl,
            String apiVersion,
            String consumerKey,
            String consumerSecret,
            int maxOrders) {

        String normalizedBase = storeBaseUrl.endsWith("/")
                ? storeBaseUrl.substring(0, storeBaseUrl.length() - 1)
                : storeBaseUrl;
        if (!normalizedBase.startsWith("http://") && !normalizedBase.startsWith("https://")) {
            normalizedBase = "https://" + normalizedBase;
        }

        List<JsonNode> orders = new ArrayList<>();
        int target = Math.max(1, Math.min(maxOrders, 200));
        int page = 1;
        int perPage = Math.min(50, target);
        String basicAuth = "Basic " + Base64.getEncoder()
                .encodeToString((consumerKey + ":" + consumerSecret).getBytes(StandardCharsets.UTF_8));

        while (orders.size() < target) {
            try {
                URI uri = URI.create(normalizedBase + "/wp-json/" + apiVersion
                        + "/orders?per_page=" + perPage + "&page=" + page + "&orderby=date&order=desc");
                HttpRequest req = HttpRequest.newBuilder(uri)
                        .timeout(Duration.ofSeconds(20))
                        .header("Accept", "application/json")
                        .header("Authorization", basicAuth)
                        .GET()
                        .build();

                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
                if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
                    throw new OrdexaException(
                            "WooCommerce REST API returned HTTP " + resp.statusCode(),
                            ErrorCode.STORE_CONNECTION_ERROR,
                            HttpStatus.BAD_GATEWAY);
                }
                JsonNode arr = objectMapper.readTree(resp.body());
                if (!arr.isArray() || arr.isEmpty()) {
                    break;
                }
                for (JsonNode item : arr) {
                    orders.add(item);
                    if (orders.size() >= target) break;
                }
                if (arr.size() < perPage) {
                    break;
                }
                page++;
            } catch (OrdexaException ex) {
                throw ex;
            } catch (Exception ex) {
                throw new OrdexaException(
                        "WooCommerce REST synchronization request failed: " + ex.getMessage(),
                        ErrorCode.STORE_CONNECTION_ERROR,
                        HttpStatus.BAD_GATEWAY);
            }
        }
        return orders;
    }
}
