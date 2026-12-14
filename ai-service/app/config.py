from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class AiServiceSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="ORDEXA_AI_",
        env_file=".env",
        extra="ignore",
    )

    service_name: str = "ordexa-ai-intelligence-service"
    service_version: str = "1.0.0"
    host: str = "127.0.0.1"
    port: int = 8092
    log_level: str = "INFO"

    # Model & quantization configuration
    model_id: str = "Qwen/Qwen3-VL-2B-Instruct"
    model_dir: str = "./models"
    quantization_mode: str = "auto"   # auto | nf4_4bit | fp16 | bf16 | cpu_fp32
    device_preference: str = "auto"   # auto | cuda | cpu
    local_files_only: bool = False

    # Memory & inference parameters
    max_concurrency: int = 1
    max_new_tokens: int = 640
    temperature: float = 0.05
    request_timeout_seconds: int = 180
    max_context_messages: int = 28
    min_image_pixels: int = 256 * 28 * 28
    max_image_pixels: int = 768 * 28 * 28


@lru_cache
def get_settings() -> AiServiceSettings:
    return AiServiceSettings()
