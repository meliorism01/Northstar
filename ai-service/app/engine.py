import base64
import io
import os
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import psutil
import torch
from PIL import Image
from transformers import AutoModelForImageTextToText, AutoProcessor, BitsAndBytesConfig

from app.config import AiServiceSettings
from app.prompt_builder import SYSTEM_PROMPT, build_user_prompt, extract_and_sanitize_json
from app.schemas import AiAnalyzeRequest

try:
    from transformers import Qwen3VLForConditionalGeneration
except ImportError:
    Qwen3VLForConditionalGeneration = AutoModelForImageTextToText

try:
    from qwen_vl_utils import process_vision_info
except ImportError:
    process_vision_info = None


class PersistentQwenAiEngine:
    """
    Persistent inference engine for Qwen/Qwen3-VL-2B-Instruct.
    Loads model weights once at startup with configurable quantization (4-bit NF4 / FP16 / BF16 / CPU)
    and processes bounded concurrent requests.
    """

    def __init__(self, settings: AiServiceSettings):
        self.settings = settings
        self._semaphore = threading.Semaphore(max(1, settings.max_concurrency))
        self._model = None
        self._processor = None
        self._ready = False
        self._device_used = "cpu"
        self._quantization_used = "cpu_fp32"
        self._startup_ms = 0

    @property
    def is_ready(self) -> bool:
        return self._ready

    @property
    def device_used(self) -> str:
        return self._device_used

    @property
    def quantization_used(self) -> str:
        return self._quantization_used

    @property
    def startup_duration_ms(self) -> int:
        return self._startup_ms

    def gpu_memory_allocated_mb(self) -> float:
        if torch.cuda.is_available():
            return round(torch.cuda.memory_allocated(0) / (1024 * 1024), 2)
        return 0.0

    def ram_usage_mb(self) -> float:
        proc = psutil.Process(os.getpid())
        return round(proc.memory_info().rss / (1024 * 1024), 2)

    def initialize(self) -> None:
        t0 = time.perf_counter()
        cache_dir = os.path.abspath(self.settings.model_dir)
        os.makedirs(cache_dir, exist_ok=True)
        os.environ["HF_HOME"] = cache_dir

        cuda_ok = torch.cuda.is_available() and self.settings.device_preference != "cpu"
        qmode = self.settings.quantization_mode.strip().lower()

        if cuda_ok:
            if qmode in ("auto", "nf4_4bit", "4bit"):
                try:
                    bnb_cfg = BitsAndBytesConfig(
                        load_in_4bit=True,
                        bnb_4bit_quant_type="nf4",
                        bnb_4bit_compute_dtype=torch.float16,
                        bnb_4bit_use_double_quant=True,
                    )
                    self._model = Qwen3VLForConditionalGeneration.from_pretrained(
                        self.settings.model_id,
                        quantization_config=bnb_cfg,
                        device_map={"": 0},
                        cache_dir=cache_dir,
                        local_files_only=self.settings.local_files_only,
                        use_kernels=False,
                    )
                    self._quantization_used = "nf4_4bit"
                    self._device_used = f"cuda:0 ({torch.cuda.get_device_name(0)})"
                except Exception:
                    # Clean fallback to FP16 on CUDA if bitsandbytes is unavailable
                    self._model = Qwen3VLForConditionalGeneration.from_pretrained(
                        self.settings.model_id,
                        torch_dtype=torch.float16,
                        device_map="auto",
                        cache_dir=cache_dir,
                        local_files_only=self.settings.local_files_only,
                        use_kernels=False,
                    )
                    self._quantization_used = "fp16"
                    self._device_used = f"cuda:0 ({torch.cuda.get_device_name(0)})"
            else:
                dtype = torch.bfloat16 if qmode == "bf16" else torch.float16
                self._model = Qwen3VLForConditionalGeneration.from_pretrained(
                    self.settings.model_id,
                    torch_dtype=dtype,
                    device_map="auto",
                    cache_dir=cache_dir,
                    local_files_only=self.settings.local_files_only,
                    use_kernels=False,
                )
                self._quantization_used = "bf16" if qmode == "bf16" else "fp16"
                self._device_used = f"cuda:0 ({torch.cuda.get_device_name(0)})"
        else:
            self._model = Qwen3VLForConditionalGeneration.from_pretrained(
                self.settings.model_id,
                torch_dtype=torch.float32,
                device_map="cpu",
                cache_dir=cache_dir,
                local_files_only=self.settings.local_files_only,
                use_kernels=False,
            )
            self._quantization_used = "cpu_fp32"
            self._device_used = "cpu"

        self._model.eval()
        self._processor = AutoProcessor.from_pretrained(
            self.settings.model_id,
            min_pixels=self.settings.min_image_pixels,
            max_pixels=self.settings.max_image_pixels,
            cache_dir=cache_dir,
            local_files_only=self.settings.local_files_only,
        )
        self._ready = True
        self._startup_ms = int((time.perf_counter() - t0) * 1000)

    def analyze(self, req: AiAnalyzeRequest) -> Tuple[Dict[str, Any], int]:
        if not self._ready or self._model is None or self._processor is None:
            raise RuntimeError("Qwen3-VL inference engine is not initialized")

        user_prompt = build_user_prompt(req, self.settings.max_context_messages)
        user_content: List[Dict[str, Any]] = []

        # Optional multimodal image attachments (size-guarded, decoded cleanly, closed in finally)
        decoded_images: List[Image.Image] = []
        max_b64_chars = 16_777_216  # ~12 MB raw image guard
        for b64 in req.screenshotImagesBase64[:4]:
            if not b64 or len(b64) > max_b64_chars:
                continue
            try:
                raw = base64.b64decode(b64)
                img = Image.open(io.BytesIO(raw)).convert("RGB")
                decoded_images.append(img)
                user_content.append({"type": "image", "image": img})
            except Exception:
                continue

        user_content.append({"type": "text", "text": user_prompt})
        messages = [
            {"role": "system", "content": [{"type": "text", "text": SYSTEM_PROMPT}]},
            {"role": "user", "content": user_content},
        ]

        acquired = self._semaphore.acquire(timeout=float(self.settings.request_timeout_seconds))
        if not acquired:
            raise TimeoutError("AI inference worker queue busy")

        t0 = time.perf_counter()
        try:
            text_input = self._processor.apply_chat_template(
                messages, tokenize=False, add_generation_prompt=True
            )
            if decoded_images and process_vision_info is not None:
                image_inputs, video_inputs = process_vision_info(messages)
                inputs = self._processor(
                    text=[text_input],
                    images=image_inputs,
                    videos=video_inputs,
                    padding=True,
                    return_tensors="pt",
                )
            else:
                inputs = self._processor(
                    text=[text_input],
                    images=decoded_images if decoded_images else None,
                    padding=True,
                    return_tensors="pt",
                )

            target_device = "cuda" if torch.cuda.is_available() and "cuda" in self._device_used else "cpu"
            inputs = inputs.to(target_device)

            gen_kwargs: Dict[str, Any] = {
                "max_new_tokens": self.settings.max_new_tokens,
                "do_sample": self.settings.temperature > 0.05,
                "use_cache": True,
            }
            if self.settings.temperature > 0.05:
                gen_kwargs["temperature"] = self.settings.temperature

            with torch.inference_mode():
                generated_ids = self._model.generate(**inputs, **gen_kwargs)

            trimmed = [
                out_ids[len(in_ids) :]
                for in_ids, out_ids in zip(inputs.input_ids, generated_ids)
            ]
            output_text = self._processor.batch_decode(
                trimmed, skip_special_tokens=True, clean_up_tokenization_spaces=False
            )[0]
            elapsed_ms = int((time.perf_counter() - t0) * 1000)

            parsed = extract_and_sanitize_json(output_text)
            return parsed, elapsed_ms
        finally:
            for img in decoded_images:
                try:
                    img.close()
                except Exception:
                    pass
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            self._semaphore.release()

    def shutdown(self) -> None:
        self._ready = False
        self._model = None
        self._processor = None
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
