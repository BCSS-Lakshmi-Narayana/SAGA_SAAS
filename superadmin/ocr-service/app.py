"""
Influencer Screenshot OCR microservice (RapidOCR / ONNX, CPU-only, free).

Why RapidOCR and not PaddleOCR:
  RapidOCR runs the SAME PP-OCR detection/recognition models, but exported to ONNX and
  executed by onnxruntime. It needs no paddlepaddle (whose Apple-Silicon build hangs for
  minutes on a single image). Loads in ~1s, does an image in well under a second, CPU-only.

Endpoint (unchanged — the Node backend talks to this exact shape):
  POST /extract-metrics   { "image_base64": "<base64 or data-URL>" }
    -> { ok, platform, metrics: {likes,comments,views,reach,shares,followers}, text }
  GET  /health            -> { ok: true }

Run:
  cd superadmin/ocr-service
  python3 -m venv .venv && source .venv/bin/activate
  pip install -r requirements.txt
  uvicorn app:app --host 0.0.0.0 --port 8089
"""
import io
import base64

import numpy as np
from PIL import Image
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from rapidocr_onnxruntime import RapidOCR

from metrics_parser import parse_metrics

app = FastAPI(title="Influencer Screenshot OCR", version="2.0")

# Load once at startup. Defaults to the English/multilingual PP-OCR ONNX models.
_ocr = RapidOCR()


class ExtractReq(BaseModel):
    image_base64: str


@app.get("/health")
def health():
    return {"ok": True, "service": "rapidocr-metrics"}


def _decode_image(image_base64: str) -> np.ndarray:
    # Accept raw base64 or a data-URL ("data:image/png;base64,....").
    raw = image_base64.split(",")[-1].strip()
    try:
        data = base64.b64decode(raw)
        img = Image.open(io.BytesIO(data)).convert("RGB")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"Could not read image: {exc}")

    # Phone screenshots (~720px WIDE but ~1600 tall) leave tiny digits like the "5"
    # posts-count too small to detect. Scale by WIDTH (a tall screenshot is already
    # long on the vertical side, so a longest-side rule wouldn't enlarge the text).
    if img.width < 1400:
        scale = 1400 / img.width
        img = img.resize((round(img.width * scale), round(img.height * scale)), Image.LANCZOS)
    return np.array(img)


@app.post("/extract-metrics")
def extract_metrics(req: ExtractReq):
    arr = _decode_image(req.image_base64)

    # RapidOCR returns (result, elapse); result is a list of [box, text, score],
    # box being 4 corner points [[x,y], ...]. None means nothing detected.
    result, _ = _ocr(arr)
    result = result or []

    boxes = []
    for box, text, score in result:
        xs = [p[0] for p in box]
        ys = [p[1] for p in box]
        boxes.append(
            {
                "text": text,
                "conf": float(score),
                "cx": sum(xs) / len(xs),
                "cy": sum(ys) / len(ys),
                "x0": min(xs), "y0": min(ys), "x1": max(xs), "y1": max(ys),
            }
        )

    metrics, platform, username, display_name, bio = parse_metrics(boxes)
    full_text = "\n".join(b["text"] for b in boxes)
    return {
        "ok": True,
        "platform": platform,
        "username": username,
        "name": display_name, # profile display name (readable words; emojis dropped)
        "bio": bio,           # bio lines below the name
        "metrics": metrics,   # includes followers, following, posts (+ post metrics)
        "text": full_text,
        "boxes": len(boxes),
    }
