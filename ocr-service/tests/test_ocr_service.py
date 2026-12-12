import io
import os
import time
import threading
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from app.main import app


def _load_font(size: int = 18, hindi: bool = False):
    candidates = (
        [
            r"C:\Windows\Fonts\Nirmala.ttc",
            r"C:\Windows\Fonts\mangal.ttf",
            "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf",
        ]
        if hindi
        else [
            r"C:\Windows\Fonts\arial.ttf",
            r"C:\Windows\Fonts\segoeui.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ]
    )
    for path in candidates:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                continue
    return ImageFont.load_default()


def _render_whatsapp_bubble_image(
    messages: list[tuple[str, str, str]],  # (side: LEFT|RIGHT|CENTER, text, time)
    width: int = 620,
    height: int = 440,
    font_size: int = 18,
    hindi: bool = False,
    blur_radius: float = 0.0,
) -> bytes:
    img = Image.new("RGB", (width, height), (236, 229, 221))
    draw = ImageDraw.Draw(img)
    font = _load_font(font_size, hindi=hindi)
    small_font = _load_font(max(11, font_size - 5), hindi=False)

    y = 24
    for side, text, ts in messages:
        if side == "CENTER":
            box_w = min(width - 80, max(120, len(text) * (font_size // 2 + 2)))
            x1 = (width - box_w) // 2
            draw.rounded_rectangle([x1, y, x1 + box_w, y + 34], radius=10, fill=(225, 243, 251))
            draw.text((x1 + 14, y + 7), text, fill=(55, 65, 81), font=small_font)
            y += 50
            continue

        box_w = min(int(width * 0.72), max(210, len(text) * (font_size // 2 + 3) + 40))
        box_h = 54 if ts else 42
        if side == "RIGHT":
            x1 = width - box_w - 22
            fill = (217, 253, 211)
        else:
            x1 = 22
            fill = (255, 255, 255)
        draw.rounded_rectangle([x1, y, x1 + box_w, y + box_h], radius=12, fill=fill)
        draw.text((x1 + 14, y + 10), text, fill=(17, 24, 39), font=font)
        if ts:
            draw.text((x1 + box_w - 68, y + box_h - 18), ts, fill=(107, 114, 128), font=small_font)
        y += box_h + 16

    if blur_radius > 0:
        img = img.filter(ImageFilter.GaussianBlur(radius=blur_radius))

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as tc:
        yield tc


def test_health_and_readiness_endpoints(client: TestClient):
    h = client.get("/health")
    assert h.status_code == 200
    body = h.json()
    assert body["status"] == "UP"
    assert body["modelReady"] is True
    assert body["deviceUsed"] in ("cpu", "gpu")

    r = client.get("/ready")
    assert r.status_code == 200
    assert r.json()["ready"] is True


def test_english_whatsapp_bubbles_timestamps_address_and_phone(client: TestClient):
    img_bytes = _render_whatsapp_bubble_image(
        [
            ("CENTER", "TODAY", ""),
            ("LEFT", "Hi I want 2 black kurtas size M", "10:12 AM"),
            ("RIGHT", "Sure! Share address and payment mode", "10:13 AM"),
            ("LEFT", "COD Flat 12 Baner Road Pune 411045", "10:14 AM"),
            ("LEFT", "Call me on 9876543210", "10:15 AM"),
        ],
        width=660,
        height=440,
    )
    t0 = time.perf_counter()
    resp = client.post(
        "/extract",
        data={"documentId": "DOC-EN-1", "language": "en", "preprocessingEnabled": "true"},
        files={"file": ("en_chat.png", img_bytes, "image/png")},
    )
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    assert resp.status_code == 200
    data = resp.json()
    assert data["processingStatus"] == "COMPLETED"
    assert data["imageWidth"] == 660
    assert data["imageHeight"] == 440
    assert len(data["extractedText"]) >= 4
    assert data["overallConfidence"] > 0.70
    joined = data["fullText"].lower()
    assert "411045" in joined
    assert "9876543210" in joined
    sequences = [r["sequence"] for r in data["extractedText"]]
    assert sequences == list(range(1, len(sequences) + 1))
    roles = {r["probableRole"] for r in data["extractedText"]}
    assert "LEFT_ALIGNED_INCOMING" in roles or "RIGHT_ALIGNED_OUTGOING" in roles
    print(f"[BENCHMARK] English WhatsApp (660x440): {elapsed_ms}ms, conf={data['overallConfidence']}")


def test_hinglish_whatsapp_screenshot(client: TestClient):
    img_bytes = _render_whatsapp_bubble_image(
        [
            ("LEFT", "Bhaiya 2 blue jeans bhej do COD", "02:30 PM"),
            ("RIGHT", "Pin code aur landmark bataiye", "02:31 PM"),
            ("LEFT", "Near City Mall Sector 18 Noida 201301", "02:32 PM"),
        ],
        width=660,
        height=320,
    )
    resp = client.post(
        "/extract",
        data={"documentId": "DOC-HINGLISH-1", "language": "en"},
        files={"file": ("hinglish.png", img_bytes, "image/png")},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["processingStatus"] == "COMPLETED"
    assert "201301" in data["fullText"]
    assert "cod" in data["fullText"].lower()


def test_hindi_devanagari_screenshot(client: TestClient):
    img_bytes = _render_whatsapp_bubble_image(
        [
            ("LEFT", "मुझे दो काले कुर्ते चाहिए", "11:05 AM"),
            ("LEFT", "पता सेक्टर 15 नोएडा 201301", "11:06 AM"),
        ],
        width=660,
        height=260,
        font_size=22,
        hindi=True,
    )
    t0 = time.perf_counter()
    resp = client.post(
        "/extract",
        data={"documentId": "DOC-HI-1", "language": "hi"},
        files={"file": ("hindi.png", img_bytes, "image/png")},
    )
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    assert resp.status_code == 200
    data = resp.json()
    assert data["processingStatus"] == "COMPLETED"
    assert data["language"] == "hi"
    assert len(data["extractedText"]) >= 1
    assert "201301" in data["fullText"]
    print(f"[BENCHMARK] Hindi Devanagari (660x260): {elapsed_ms}ms, conf={data['overallConfidence']}")


def test_low_resolution_and_blurry_screenshots(client: TestClient):
    # Low-resolution screenshot (<480px min side)
    low_res_bytes = _render_whatsapp_bubble_image(
        [("LEFT", "Order 1 Silk Saree COD 560001", "09:10 AM")],
        width=380,
        height=160,
        font_size=14,
    )
    resp_low = client.post(
        "/extract",
        data={"documentId": "DOC-LOWRES", "language": "en", "preprocessingEnabled": "true"},
        files={"file": ("lowres.png", low_res_bytes, "image/png")},
    )
    assert resp_low.status_code == 200
    low_data = resp_low.json()
    assert low_data["qualityReport"]["isLowResolution"] is True
    assert low_data["preprocessingApplied"] is True
    assert len(low_data["extractedText"]) >= 1

    # Blurry screenshot
    blurry_bytes = _render_whatsapp_bubble_image(
        [("LEFT", "Deliver to MG Road 560001", "09:12 AM")],
        width=600,
        height=200,
        font_size=18,
        blur_radius=4.5,
    )
    resp_blur = client.post(
        "/extract",
        data={"documentId": "DOC-BLUR", "language": "en"},
        files={"file": ("blur.png", blurry_bytes, "image/png")},
    )
    assert resp_blur.status_code == 200
    blur_data = resp_blur.json()
    assert blur_data["qualityReport"]["isBlurry"] is True
    assert blur_data["requiresReview"] is True


def test_long_conversation_preserves_reading_order(client: TestClient):
    msgs = [
        ("LEFT", f"Message line {i} product inquiry", f"10:{10 + i:02d} AM")
        if i % 2 == 1
        else ("RIGHT", f"Reply line {i} price 999", f"10:{10 + i:02d} AM")
        for i in range(1, 13)
    ]
    long_bytes = _render_whatsapp_bubble_image(msgs, width=640, height=960, font_size=16)
    resp = client.post(
        "/extract",
        data={"documentId": "DOC-LONG-1", "language": "en"},
        files={"file": ("long_chat.png", long_bytes, "image/png")},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["processingStatus"] == "COMPLETED"
    assert len(data["extractedText"]) >= 10
    ys = [r["boundingBox"]["y"] for r in data["extractedText"]]
    assert ys == sorted(ys, key=lambda v: v // 14)


def test_empty_blank_corrupted_and_unsupported_images_rejected(client: TestClient):
    # Empty
    r_empty = client.post("/extract", files={"file": ("empty.png", b"", "image/png")})
    assert r_empty.status_code == 400
    assert r_empty.json()["errorCode"] == "EMPTY_IMAGE"

    # Unsupported format (HTML disguised as PNG)
    r_bad_fmt = client.post(
        "/extract",
        files={"file": ("fake.png", b"<html><body>xss</body></html>", "image/png")},
    )
    assert r_bad_fmt.status_code == 400
    assert r_bad_fmt.json()["errorCode"] == "UNSUPPORTED_FORMAT"

    # Corrupted PNG header
    r_corrupt = client.post(
        "/extract",
        files={"file": ("corrupt.png", b"\x89PNG\r\n\x1a\ncorrupted_bytes_here", "image/png")},
    )
    assert r_corrupt.status_code == 400
    assert r_corrupt.json()["errorCode"] == "CORRUPTED_IMAGE"

    # Blank uniform image
    blank_img = Image.new("RGB", (400, 400), (255, 255, 255))
    buf = io.BytesIO()
    blank_img.save(buf, format="PNG")
    r_blank = client.post(
        "/extract",
        files={"file": ("blank.png", buf.getvalue(), "image/png")},
    )
    assert r_blank.status_code == 422
    assert r_blank.json()["errorCode"] == "BLANK_IMAGE"


def test_concurrent_ocr_requests_succeed_cleanly(client: TestClient):
    img_bytes = _render_whatsapp_bubble_image(
        [("LEFT", "Order 1 Kurta 9876543210 PIN 411001", "11:00 AM")],
        width=560,
        height=160,
    )
    results = []
    errors = []

    def worker(idx: int):
        try:
            r = client.post(
                "/extract",
                data={"documentId": f"DOC-CONC-{idx}", "language": "en"},
                files={"file": (f"conc_{idx}.png", img_bytes, "image/png")},
            )
            results.append(r.status_code)
        except Exception as exc:
            errors.append(str(exc))

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert not errors
    assert results == [200, 200, 200, 200]
