package com.ordexa.ai.client;

import com.ordexa.ai.dto.AiDtos.AiAnalyzeRequestDto;
import com.ordexa.ai.dto.AiDtos.AiHealthDto;
import com.ordexa.ai.dto.AiDtos.AiInferencePayloadDto;

/**
 * Transport boundary between Spring Boot and ORDEXA's independent Qwen3-VL Python microservice.
 */
public interface QwenAiClient {

    AiInferencePayloadDto analyze(AiAnalyzeRequestDto request);

    AiHealthDto checkHealth();
}
