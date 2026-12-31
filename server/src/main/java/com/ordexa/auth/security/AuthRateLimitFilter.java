package com.ordexa.auth.security;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.response.ApiResponse;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Clock;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
public class AuthRateLimitFilter extends OncePerRequestFilter {

    private static final int MAX_REQUESTS_PER_MINUTE = 60;
    private static final long WINDOW_MILLIS = 60_000L;
    static final int MAX_TRACKED_KEYS = 10_000;

    private final Clock clock;
    private final ObjectMapper objectMapper;
    private final Map<String, WindowCounter> counters = new ConcurrentHashMap<>();

    public AuthRateLimitFilter(Clock clock, ObjectMapper objectMapper) {
        this.clock = clock;
        this.objectMapper = objectMapper;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String path = request.getRequestURI();
        return path == null || (!path.equals("/api/v1/auth/login") && !path.equals("/api/v1/auth/register"));
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain) throws ServletException, IOException {

        long now = clock.millis();
        evictIfNeeded(now);

        String clientKey = resolveClientIp(request) + ":" + request.getRequestURI();

        WindowCounter counter = counters.compute(clientKey, (key, existing) -> {
            if (existing == null || now - existing.windowStartMillis >= WINDOW_MILLIS) {
                return new WindowCounter(now, new AtomicInteger(1));
            }
            existing.count.incrementAndGet();
            return existing;
        });

        if (counter.count.get() > MAX_REQUESTS_PER_MINUTE) {
            response.setStatus(HttpStatus.TOO_MANY_REQUESTS.value());
            response.setContentType(MediaType.APPLICATION_JSON_VALUE);
            ApiResponse<Void> body = ApiResponse.error(
                    "Too many authentication attempts. Please wait a minute and try again.",
                    ErrorCode.RATE_LIMIT_EXCEEDED.name(),
                    clock);
            objectMapper.writeValue(response.getWriter(), body);
            return;
        }

        filterChain.doFilter(request, response);
    }

    private void evictIfNeeded(long now) {
        if (counters.size() < MAX_TRACKED_KEYS) {
            return;
        }
        Iterator<Map.Entry<String, WindowCounter>> it = counters.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, WindowCounter> entry = it.next();
            if (now - entry.getValue().windowStartMillis >= WINDOW_MILLIS) {
                it.remove();
            }
        }
        if (counters.size() >= MAX_TRACKED_KEYS) {
            Iterator<String> keyIt = counters.keySet().iterator();
            if (keyIt.hasNext()) {
                keyIt.next();
                keyIt.remove();
            }
        }
    }

    public int trackedKeyCount() {
        return counters.size();
    }

    public void resetCounters() {
        counters.clear();
    }

    private String resolveClientIp(HttpServletRequest request) {
        String remoteAddr = request.getRemoteAddr();
        return (remoteAddr != null && !remoteAddr.isBlank()) ? remoteAddr : "unknown";
    }

    private record WindowCounter(long windowStartMillis, AtomicInteger count) {
    }
}
