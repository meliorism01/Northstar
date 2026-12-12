"""Download Qwen/Qwen3-VL-2B-Instruct weights into ORDEXA_AI_MODEL_DIR without loading to GPU."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from huggingface_hub import snapshot_download
from app.config import get_settings


def main() -> None:
    settings = get_settings()
    model_dir = os.path.abspath(settings.model_dir)
    os.makedirs(model_dir, exist_ok=True)
    print(f"Downloading {settings.model_id} into {model_dir}...")
    local_path = snapshot_download(
        repo_id=settings.model_id,
        cache_dir=model_dir,
    )
    print(f"Downloaded model files to: {local_path}")


if __name__ == "__main__":
    main()
