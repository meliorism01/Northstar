from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class OcrServiceSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="ORDEXA_OCR_",
        env_file=".env",
        extra="ignore",
    )

    service_name: str = "ordexa-ocr-service"
    service_version: str = "1.0.0"
    host: str = "127.0.0.1"
    port: int = 8091
    log_level: str = "INFO"

    # Model & inference configuration
    model_dir: str = "./models"
    model_profile: str = "mobile_v5"  # mobile_v5 | server_v5 | mobile_v4
    default_language: str = "en"        # en | hi | devanagari | hinglish
    device_preference: str = "auto"     # auto | gpu | cpu
    enable_doc_orientation: bool = False
    enable_textline_orientation: bool = False
    det_limit_side_len: int = 960
    det_thresh: float = 0.30
    det_box_thresh: float = 0.50
    rec_batch_num: int = 6

    # Concurrency & safety limits
    max_concurrency: int = 2
    max_file_bytes: int = 8_388_608  # 8 MB
    min_width: int = 100
    min_height: int = 80
    max_dimension: int = 4096
    request_timeout_seconds: int = 30

    # Preprocessing pipeline
    preprocessing_enabled: bool = True
    upscale_min_side: int = 720
    grayscale_enabled: bool = False
    denoise_enabled: bool = True
    clahe_enabled: bool = True
    sharpen_enabled: bool = True
    blur_laplacian_threshold: float = 18.0
    low_confidence_threshold: float = 0.72


@lru_cache
def get_settings() -> OcrServiceSettings:
    return OcrServiceSettings()
