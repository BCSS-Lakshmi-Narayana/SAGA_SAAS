from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime
from typing import List, Optional
import uuid
import hashlib

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from threat_pipeline import ThreatDetectionPipeline


class CustomKeyword(BaseModel):
    category: str = Field(..., description="violence | protest | communal | political")
    keyword: str = Field(..., description="Keyword to add")


class AnalyzeRequest(BaseModel):
    text: str = Field(..., min_length=1, description="The raw content of the post to analyze")
    context_text: Optional[str] = Field(None, description="Optional context around the post")
    engagement_score: Optional[float] = Field(None, ge=0.0, le=1.0)
    custom_keywords: Optional[List[CustomKeyword]] = None


class AnalyzeResponse(BaseModel):
    request_id: str
    timestamp: str
    content_hash: str
    result: dict


class HealthResponse(BaseModel):
    status: str
    ai_model_loaded: bool
    version: str


pipeline: ThreatDetectionPipeline | None = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global pipeline
    pipeline = ThreatDetectionPipeline()
    yield


app = FastAPI(title="Threat Detection API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


@app.get("/health", response_model=HealthResponse)
def health() -> dict:
    return {
        "status": "online",
        "ai_model_loaded": pipeline is not None,
        "version": "1.0.0"
    }


@app.post("/analyze", response_model=AnalyzeResponse)
def analyze(request: AnalyzeRequest) -> dict:
    if not pipeline:
        raise HTTPException(status_code=503, detail="Model not initialized")

    result = pipeline.analyze(
        request.text,
        context=request.context_text,
        custom_keywords=[ck.model_dump() for ck in request.custom_keywords or []]
    )

    return {
        "request_id": str(uuid.uuid4()),
        "timestamp": datetime.utcnow().isoformat(),
        "content_hash": _hash(request.text),
        "result": result
    }
