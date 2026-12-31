package com.ordexa.testing;

import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;

/**
 * Resolves native PostgreSQL integration-test connection settings from test-specific
 * environment variables without polluting H2 test contexts via global SPRING_DATASOURCE_*.
 *
 * <p>Local defaults preserve existing isolated developer PostgreSQL (:5433/ordexa_test_db,
 * role {@code ordexa_app}, empty password). CI sets {@code NORTHSTAR_TEST_PG_*} and
 * {@code NORTHSTAR_REQUIRE_NATIVE_PG=true} so unreachable databases or credential mismatches
 * fail loudly instead of silently skipping tests via JUnit assumptions.
 */
public final class PostgresTestEnv {

    public static final String DEFAULT_URL = "jdbc:postgresql://127.0.0.1:5433/ordexa_test_db";
    public static final String DEFAULT_USER = "ordexa_app";

    private PostgresTestEnv() {
    }

    public static String url() {
        return envOrDefault("NORTHSTAR_TEST_PG_URL", DEFAULT_URL);
    }

    public static String username() {
        return envOrDefault("NORTHSTAR_TEST_PG_USER", DEFAULT_USER);
    }

    public static String password() {
        String value = System.getenv("NORTHSTAR_TEST_PG_PASSWORD");
        return value != null ? value : "";
    }

    public static boolean isRequired() {
        return "true".equalsIgnoreCase(System.getenv("NORTHSTAR_REQUIRE_NATIVE_PG"));
    }

    public static void ensureReachable(String reason) {
        ensureReachable(url(), username(), password(), isRequired(), reason);
    }

    public static void ensureReachable(
            String jdbcUrl, String user, String pass, boolean required, String reason) {
        try (Connection conn = DriverManager.getConnection(jdbcUrl, user, pass)) {
            if (!conn.isValid(2)) {
                if (required) {
                    throw new AssertionError(reason + " (connection returned invalid for " + jdbcUrl + ")");
                }
                assumeTrue(false, reason);
            }
        } catch (SQLException ex) {
            if (required) {
                throw new AssertionError(
                        reason + " (failed connecting to " + jdbcUrl + " as " + user + ": " + ex.getMessage() + ")",
                        ex);
            }
            assumeTrue(false, reason);
        }
    }

    private static String envOrDefault(String key, String fallback) {
        String value = System.getenv(key);
        return (value != null && !value.isBlank()) ? value.trim() : fallback;
    }
}
