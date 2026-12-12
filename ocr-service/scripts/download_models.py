"""Pre-download and verify ORDEXA OCR detection & recognition model weights."""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.config import get_settings
from app.engine import PersistentVisionOcrEngine


def main() -> None:
    parser = argparse.ArgumentParser(description="Download pretrained OCR weights into model_dir")
    parser.add_argument("--langs", default="en,hi", help="Comma-separated language codes (e.g. en,hi)")
    args = parser.parse_args()

    settings = get_settings()
    engine = PersistentVisionOcrEngine(settings)
    engine.initialize()
    for lang in [x.strip() for x in args.langs.split(",") if x.strip()]:
        norm = engine._normalize_lang(lang)
        engine._get_or_load_instance(norm)
        print(f"Verified pretrained weights for language={norm} in {os.path.abspath(settings.model_dir)}")


if __name__ == "__main__":
    main()
