package com.ordexa.intake.adapter;

import com.ordexa.order.entity.OrderSource;
import java.util.List;
import java.util.Optional;
import org.springframework.stereotype.Component;

@Component
public class OrderSourceAdapterRegistry {

    private final List<OrderSourceAdapter<?>> adapters;

    public OrderSourceAdapterRegistry(List<OrderSourceAdapter<?>> adapters) {
        this.adapters = adapters;
    }

    public Optional<OrderSourceAdapter<?>> findAdapter(OrderSource source) {
        if (source == null) {
            return Optional.empty();
        }
        return adapters.stream()
                .filter(adapter -> adapter.supports(source))
                .findFirst();
    }

    public List<OrderSourceAdapter<?>> allAdapters() {
        return List.copyOf(adapters);
    }
}
