"""API route handlers for keyword generation."""

import logging
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from slowapi import Limiter
from slowapi.util import get_remote_address

from app.config import Settings, get_settings
from app.models.request import EventDataRequest
from app.models.response import KeywordResponse
from app.services.phi3_service import Phi3Service
from app.utils.cache import response_cache

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1", tags=["Keywords"])

limiter = Limiter(key_func=get_remote_address)

# ---------------------------------------------------------------------------
# Dependency: singleton Phi3Service (set during app lifespan)
# ---------------------------------------------------------------------------

_phi3_service: Optional[Phi3Service] = None


def set_phi3_service(service: Phi3Service) -> None:
    """Store the initialised service so the route can access it."""
    global _phi3_service
    _phi3_service = service


def _get_phi3_service() -> Phi3Service:
    if _phi3_service is None or not _phi3_service.is_ready:
        raise HTTPException(status_code=503, detail="Phi-3 model service is not ready")
    return _phi3_service


# ---------------------------------------------------------------------------
# Auth dependency
# ---------------------------------------------------------------------------

def _verify_api_key(
    x_api_key: Optional[str] = Header(None),
    settings: Settings = Depends(get_settings),
) -> str:
    """Validate the X-API-Key header against the configured key."""
    if not settings.api_key or settings.api_key == "changeme":
        # Auth disabled when key is not configured
        return "anonymous"
    if x_api_key is None or x_api_key != settings.api_key:
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing API key. Provide a valid X-API-Key header.",
        )
    return x_api_key


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.post(
    "/generate-keywords",
    response_model=KeywordResponse,
    summary="Generate social media keywords from event data",
    description=(
        "Accepts event data and sends it to the Phi-3 model to extract / generate "
        "social-media relevant keywords, hashtags, and structured metadata."
    ),
)
@limiter.limit("10/minute")
def generate_keywords(
    request: Request,
    event: EventDataRequest,
    _key: str = Depends(_verify_api_key),
    service: Phi3Service = Depends(_get_phi3_service),
) -> KeywordResponse:
    """Generate social media keywords from event data."""
    logger.info(
        "Keyword generation requested for event sl_no=%d, programme=%s",
        event.sl_no,
        event.programme_name,
    )
    try:
        return service.generate_keywords(event)
    except RuntimeError as exc:
        logger.error("Service error: %s", exc)
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Unexpected error during keyword generation")
        raise HTTPException(
            status_code=500,
            detail="An internal error occurred while generating keywords.",
        ) from exc


@router.get(
    "/health",
    summary="Health check",
    description="Returns service health status and model readiness.",
)
def health_check() -> dict:
    """Return service health status."""
    service_ready = _phi3_service is not None and _phi3_service.is_ready
    cache_stats = response_cache.stats
    return {
        "status": "online" if service_ready else "degraded",
        "model_ready": service_ready,
        "cache": cache_stats,
        "version": "1.0.0",
    }
