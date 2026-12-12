import json
import os
import sys
import time
from pathlib import Path

import psutil
import torch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.config import AiServiceSettings
from app.engine import PersistentQwenAiEngine
from app.schemas import AiAnalyzeRequest, ReconstructedMessageInput
from tests.test_ai_service import EVALUATION_CASES


def run_benchmark(quant_mode: str = "nf4_4bit") -> dict:
    process = psutil.Process(os.getpid())
    ram_before_mb = process.memory_info().rss / (1024 * 1024)

    settings = AiServiceSettings(quantization_mode=quant_mode)
    engine = PersistentQwenAiEngine(settings)
    engine.initialize()

    ram_after_load_mb = process.memory_info().rss / (1024 * 1024)
    vram_after_load_mb = engine.gpu_memory_allocated_mb()
    peak_vram_mb = (
        torch.cuda.max_memory_allocated() / (1024 * 1024)
        if torch.cuda.is_available()
        else 0.0
    )

    latencies_ms = []
    json_valid = 0
    intent_hits = 0
    total_expected_intents = 0
    qty_checks = 0
    qty_hits = 0
    pin_checks = 0
    pin_hits = 0

    case_results = []
    for case in EVALUATION_CASES:
        req = AiAnalyzeRequest(
            conversationId=case["id"],
            sourceType="WHATSAPP_SCREENSHOT",
            messages=[ReconstructedMessageInput(**m) for m in case["messages"]],
        )
        t0 = time.perf_counter()
        parsed, dt_ms = engine.analyze(req)
        latencies_ms.append(dt_ms)

        if isinstance(parsed, dict) and "detectedIntents" in parsed:
            json_valid += 1

        intents_list = parsed.get("detectedIntents") or []
        pred_intents = {i.get("type") for i in intents_list if isinstance(i, dict)}
        exp_intents = case["expected"].get("intents", set())
        total_expected_intents += len(exp_intents)
        intent_hits += len(pred_intents & exp_intents)

        order_dict = parsed.get("order") or {}
        items_list = order_dict.get("items") or []
        if "quantity" in case["expected"]:
            qty_checks += 1
            if items_list and items_list[0].get("quantity") == case["expected"]["quantity"]:
                qty_hits += 1

        addr_dict = parsed.get("address") or {}
        if "pinCode" in case["expected"]:
            pin_checks += 1
            if addr_dict.get("pinCode") == case["expected"]["pinCode"]:
                pin_hits += 1

        case_results.append(
            {
                "id": case["id"],
                "status": "COMPLETED",
                "latencyMs": dt_ms,
                "predictedIntents": sorted(pred_intents),
                "extractedItems": items_list,
                "paymentPreference": order_dict.get("paymentPreference"),
                "pinCode": addr_dict.get("pinCode"),
                "requiresMerchantReview": parsed.get("requiresMerchantReview"),
            }
        )

    peak_vram_after_infer_mb = (
        torch.cuda.max_memory_allocated() / (1024 * 1024)
        if torch.cuda.is_available()
        else 0.0
    )
    ram_after_infer_mb = process.memory_info().rss / (1024 * 1024)

    engine.shutdown()

    return {
        "modelId": settings.model_id,
        "quantizationUsed": engine.quantization_used,
        "deviceUsed": engine.device_used,
        "cudaAvailable": torch.cuda.is_available(),
        "gpuName": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU",
        "startupLoadMs": engine.startup_duration_ms,
        "ramBeforeLoadMb": round(ram_before_mb, 1),
        "ramAfterLoadMb": round(ram_after_load_mb, 1),
        "ramAfterInferenceMb": round(ram_after_infer_mb, 1),
        "vramAfterLoadMb": round(vram_after_load_mb, 1),
        "peakVramMb": round(max(peak_vram_mb, peak_vram_after_infer_mb), 1),
        "avgInferenceLatencyMs": round(sum(latencies_ms) / max(1, len(latencies_ms)), 1),
        "jsonValidityRate": f"{json_valid}/{len(EVALUATION_CASES)}",
        "intentRecallRate": f"{intent_hits}/{total_expected_intents}",
        "quantityAccuracy": f"{qty_hits}/{qty_checks}",
        "pincodeAccuracy": f"{pin_hits}/{pin_checks}",
        "cases": case_results,
    }


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "nf4_4bit"
    report = run_benchmark(mode)
    print(json.dumps(report, indent=2, ensure_ascii=False))
