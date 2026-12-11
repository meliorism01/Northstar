package com.ordexa.integration.shopify;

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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Dedicated Shopify Admin GraphQL API client using supported official API versions (default {@code 2025-01}).
 *
 * Supports cursor-paginated order synchronization, customer & line-item retrieval,
 * OAuth authorization code exchange, and explicit rate-limit/error reporting.
 * Never fabricates live Shopify responses when credentials or network connectivity are absent.
 */
@Component
public class ShopifyGraphQlClient {

    private static final String ORDERS_PAGINATED_QUERY = """
            query FetchOrders($first: Int!, $after: String) {
              orders(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) {
                pageInfo {
                  hasNextPage
                  endCursor
                }
                edges {
                  node {
                    id
                    legacyResourceId
                    name
                    createdAt
                    updatedAt
                    cancelledAt
                    currencyCode
                    displayFinancialStatus
                    displayFulfillmentStatus
                    paymentGatewayNames
                    email
                    phone
                    note
                    subtotalPriceSet { shopMoney { amount currencyCode } }
                    totalDiscountsSet { shopMoney { amount currencyCode } }
                    totalShippingPriceSet { shopMoney { amount currencyCode } }
                    totalTaxSet { shopMoney { amount currencyCode } }
                    totalPriceSet { shopMoney { amount currencyCode } }
                    customer {
                      id
                      legacyResourceId
                      displayName
                      firstName
                      lastName
                      email
                      phone
                    }
                    shippingAddress {
                      name
                      firstName
                      lastName
                      address1
                      address2
                      city
                      province
                      provinceCode
                      zip
                      country
                      countryCodeV2
                      phone
                    }
                    billingAddress {
                      name
                      firstName
                      lastName
                      address1
                      address2
                      city
                      province
                      provinceCode
                      zip
                      country
                      countryCodeV2
                      phone
                    }
                    lineItems(first: 50) {
                      edges {
                        node {
                          id
                          title
                          name
                          sku
                          quantity
                          variantTitle
                          product { id }
                          originalUnitPriceSet { shopMoney { amount currencyCode } }
                          totalDiscountSet { shopMoney { amount currencyCode } }
                        }
                      }
                    }
                  }
                }
              }
            }
            """;

    private final ObjectMapper objectMapper;
    private final HttpClient httpClient;

    public ShopifyGraphQlClient(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(10))
                .build();
    }

    public record OAuthTokenExchangeResult(
            String accessToken,
            String grantedScopes
    ) {
    }

    public OAuthTokenExchangeResult exchangeAuthorizationCode(
            String shopDomain,
            String clientId,
            String clientSecret,
            String code) {
        try {
            URI uri = URI.create("https://" + shopDomain + "/admin/oauth/access_token");
            String payload = objectMapper.writeValueAsString(Map.of(
                    "client_id", clientId,
                    "client_secret", clientSecret,
                    "code", code));

            HttpRequest req = HttpRequest.newBuilder(uri)
                    .timeout(Duration.ofSeconds(15))
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(payload, StandardCharsets.UTF_8))
                    .build();

            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
                throw new OrdexaException(
                        "Shopify OAuth token exchange returned HTTP " + resp.statusCode(),
                        ErrorCode.STORE_CONNECTION_ERROR,
                        HttpStatus.BAD_GATEWAY);
            }
            JsonNode json = objectMapper.readTree(resp.body());
            String accessToken = json.path("access_token").asText(null);
            String scope = json.path("scope").asText("");
            if (accessToken == null || accessToken.isBlank()) {
                throw new OrdexaException(
                        "Shopify OAuth response did not include an access_token",
                        ErrorCode.STORE_CONNECTION_ERROR,
                        HttpStatus.BAD_GATEWAY);
            }
            return new OAuthTokenExchangeResult(accessToken, scope);
        } catch (OrdexaException ex) {
            throw ex;
        } catch (Exception ex) {
            throw new OrdexaException(
                    "Failed to exchange Shopify OAuth authorization code: " + ex.getMessage(),
                    ErrorCode.STORE_CONNECTION_ERROR,
                    HttpStatus.BAD_GATEWAY);
        }
    }

    public List<JsonNode> fetchPaginatedOrders(
            String shopDomain,
            String apiVersion,
            String accessToken,
            int maxOrders) {
        List<JsonNode> collected = new ArrayList<>();
        String afterCursor = null;
        int target = Math.max(1, Math.min(maxOrders, 250));

        while (collected.size() < target) {
            int pageSize = Math.min(50, target - collected.size());
            Map<String, Object> variables = new LinkedHashMap<>();
            variables.put("first", pageSize);
            if (afterCursor != null) {
                variables.put("after", afterCursor);
            }

            JsonNode root = executeGraphQl(shopDomain, apiVersion, accessToken, ORDERS_PAGINATED_QUERY, variables);
            JsonNode ordersConn = root.path("data").path("orders");
            JsonNode edges = ordersConn.path("edges");
            if (!edges.isArray() || edges.isEmpty()) {
                break;
            }
            for (JsonNode edge : edges) {
                JsonNode node = edge.path("node");
                if (!node.isMissingNode() && !node.isNull()) {
                    collected.add(node);
                }
            }
            boolean hasNext = ordersConn.path("pageInfo").path("hasNextPage").asBoolean(false);
            afterCursor = ordersConn.path("pageInfo").path("endCursor").asText(null);
            if (!hasNext || afterCursor == null || afterCursor.isBlank()) {
                break;
            }
        }
        return collected;
    }

    private JsonNode executeGraphQl(
            String shopDomain,
            String apiVersion,
            String accessToken,
            String query,
            Map<String, Object> variables) {
        try {
            URI uri = URI.create("https://" + shopDomain + "/admin/api/" + apiVersion + "/graphql.json");
            String body = objectMapper.writeValueAsString(Map.of(
                    "query", query,
                    "variables", variables));

            HttpRequest req = HttpRequest.newBuilder(uri)
                    .timeout(Duration.ofSeconds(20))
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .header("X-Shopify-Access-Token", accessToken)
                    .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8))
                    .build();

            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (resp.statusCode() == 429) {
                throw new OrdexaException(
                        "Shopify GraphQL API rate limit reached (HTTP 429); retry after backoff",
                        ErrorCode.STORE_CONNECTION_ERROR,
                        HttpStatus.TOO_MANY_REQUESTS);
            }
            if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
                throw new OrdexaException(
                        "Shopify GraphQL API returned HTTP " + resp.statusCode(),
                        ErrorCode.STORE_CONNECTION_ERROR,
                        HttpStatus.BAD_GATEWAY);
            }
            JsonNode json = objectMapper.readTree(resp.body());
            if (json.has("errors") && json.path("errors").isArray() && !json.path("errors").isEmpty()) {
                String msg = json.path("errors").get(0).path("message").asText("GraphQL execution error");
                throw new OrdexaException(
                        "Shopify GraphQL error: " + msg,
                        ErrorCode.STORE_CONNECTION_ERROR,
                        HttpStatus.BAD_GATEWAY);
            }
            return json;
        } catch (OrdexaException ex) {
            throw ex;
        } catch (Exception ex) {
            throw new OrdexaException(
                    "Shopify GraphQL request failed: " + ex.getMessage(),
                    ErrorCode.STORE_CONNECTION_ERROR,
                    HttpStatus.BAD_GATEWAY);
        }
    }
}
