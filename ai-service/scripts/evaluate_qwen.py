"""Comprehensive evaluation harness for Qwen/Qwen3-VL-2B-Instruct on the 100-case synthetic dataset."""
import argparse
import json
import os
import sys
import time
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List

import psutil
import torch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.config import AiServiceSettings
from app.engine import PersistentQwenAiEngine
from app.schemas import AiAnalyzeRequest, ReconstructedMessageInput
from tests.eval_dataset import build_100_case_evaluation_dataset


def percentile(values: List[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = int(round((p / 100.0) * (len(ordered) - 1)))
    return round(ordered[max(0, min(idx, len(ordered) - 1))], 1)


def evaluate(limit: int = 100, quant_mode: str = "nf4_4bit", max_new_tokens: int = 768) -> Dict[str, Any]:
    all_cases = build_100_case_evaluation_dataset()
    # Select balanced stride if limit < len(all_cases)
    if limit < len(all_cases):
        step = len(all_cases) / limit
        cases = [all_cases[int(i * step)] for i in range(limit)]
    else:
        cases = all_cases

    process = psutil.Process(os.getpid())
    ram_before = process.memory_info().rss / (1024 * 1024)

    settings = AiServiceSettings(
        quantization_mode=quant_mode,
        max_new_tokens=max_new_tokens,
        local_files_only=True,
    )
    engine = PersistentQwenAiEngine(settings)
    engine.initialize()

    ram_after_load = process.memory_info().rss / (1024 * 1024)
    vram_after_load = engine.gpu_memory_allocated_mb()

    latencies: List[float] = []
    json_valid = 0
    tp = 0
    fp = 0
    fn = 0
    per_intent_counts: Dict[str, Dict[str, int]] = defaultdict(lambda: {"tp": 0, "fp": 0, "fn": 0})

    qty_total = 0
    qty_correct = 0
    pin_total = 0
    pin_correct = 0
    phone_total = 0
    phone_correct = 0
    contra_total = 0
    contra_correct = 0
    speaker_guard_total = 0
    speaker_guard_pass = 0

    for case in cases:
        req = AiAnalyzeRequest(
            conversationId=case["id"],
            sourceType="WHATSAPP_SCREENSHOT",
            messages=[ReconstructedMessageInput(**m) for m in case["messages"]],
        )
        try:
            parsed, dt_ms = engine.analyze(req)
            latencies.append(float(dt_ms))
            if isinstance(parsed, dict) and "detectedIntents" in parsed:
                json_valid += 1
        except Exception:
            latencies.append(0.0)
            continue

        pred_intents = {i.get("type") for i in (parsed.get("detectedIntents") or []) if isinstance(i, dict) and i.get("type")}
        exp_intents = set(case["expected"].get("intents", []))
        forbidden = set(case["expected"].get("forbiddenIntents", []))

        for intent in pred_intents & exp_intents:
            tp += 1
            per_intent_counts[intent]["tp"] += 1
        for intent in pred_intents - exp_intents:
            fp += 1
            per_intent_counts[intent]["fp"] += 1
        for intent in exp_intents - pred_intents:
            fn += 1
            per_intent_counts[intent]["fn"] += 1

        if forbidden:
            speaker_guard_total += 1
            if not (pred_intents & forbidden):
                speaker_guard_pass += 1

        order_dict = parsed.get("order") or {}
        items = order_dict.get("items") or []
        if "quantity" in case["expected"]:
            qty_total += 1
            if items and items[0].get("quantity") == case["expected"]["quantity"]:
                qty_correct += 1

        addr_dict = parsed.get("address") or {}
        if "pinCode" in case["expected"]:
            pin_total += 1
            if addr_dict.get("pinCode") == case["expected"]["pinCode"]:
                pin_correct += 1

        cust_dict = parsed.get("customer") or {}
        if "phone" in case["expected"]:
            phone_total += 1
            raw_phone = str(cust_dict.get("phone") or "")
            digits = "".join(ch for ch in raw_phone if ch.isdigit())
            if digits.endswith(case["expected"]["phone"]):
                phone_correct += 1

        if case["expected"].get("expectContradiction"):
            contra_total += 1
            if (parsed.get("contradictions") or []) or (order_dict.get("modifications") or []):
                contra_correct += 1

    peak_vram = torch.cuda.max_memory_allocated() / (1024 * 1024) if torch.cuda.is_available() else 0.0
    ram_after_infer = process.memory_info().rss / (1024 * 1024)
    engine.shutdown()

    precision = tp / max(1, tp + fp)
    recall = tp / max(1, tp + fn)
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0

    return {
        "evaluatedCases": len(cases),
        "totalDatasetCases": len(all_cases),
        "modelId": settings.model_id,
        "quantization": engine.quantization_used,
        "device": engine.device_used,
        "maxNewTokens": max_new_tokens,
        "startupLoadMs": engine.startup_duration_ms,
        "vramAfterLoadMb": round(vram_after_load, 1),
        "peakVramMb": round(peak_vram, 1),
        "ramMb": {"before": round(ram_before, 1), "afterLoad": round(ram_after_load, 1), "afterInfer": round(ram_after_infer, 1)},
        "latencyMs": {
            "avg": round(sum(latencies) / max(1, len(latencies)), 1),
            "p50": percentile(latencies, 50),
            "p95": percentile(latencies, 95),
        },
        "jsonValidity": f"{json_valid}/{len(cases)} ({round(100 * json_valid / max(1, len(cases)), 1)}%)",
        "intentMetrics": {
            "microPrecision": round(precision, 4),
            "microRecall": round(recall, 4),
            "microF1": round(f1, 4),
            "tp": tp,
            "fp": fp,
            "fn": fn,
        },
        "entityAccuracy": {
            "quantity": f"{qty_correct}/{qty_total}",
            "pinCode": f"{pin_correct}/{pin_total}",
            "phone": f"{phone_correct}/{phone_total}",
            "contradictionOrMod": f"{contra_correct}/{contra_total}",
            "speakerAttributionGuard": f"{speaker_guard_pass}/{speaker_guard_total}",
        },
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=15)
    parser.add_argument("--quant", type=str, default="nf4_4bit")
    parser.add_argument("--max-tokens", type=int, default=768)
    args = parser.parse_args()
    print(json.dumps(evaluate(args.limit, args.quant, args.max_tokens), indent=2))
