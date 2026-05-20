"""FastAPI application entrypoint for the Social Media Keywords service."""

from __future__ import annotations

import logging
import sys
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from app.config import get_settings
from app.routes.keywords import limiter, router as keywords_router, set_phi3_service
from app.services.phi3_service import Phi3Service

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

settings = get_settings()

logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
    stream=sys.stdout,
)
logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Lifespan (model init / cleanup)
# ---------------------------------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize the Phi-3 service on startup and clean up on shutdown."""
    logger.info("Starting Social Media Keywords service ...")
    phi3 = Phi3Service()
    try:
        phi3.initialize()
    except Exception:
        logger.exception("Failed to initialise Phi3Service -- service will be degraded")
    set_phi3_service(phi3)
    logger.info("Service ready")
    yield
    logger.info("Shutting down")


# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------

app = FastAPI(
    title="Social Media Keywords API",
    description=(
        "Generate social media keywords, hashtags, and structured metadata "
        "from event data using the **Phi-3** language model."
    ),
    version="1.0.0",
    lifespan=lifespan,
    docs_url="/docs",
    redoc_url="/redoc",
    openapi_url="/openapi.json",
)

# -- CORS ------------------------------------------------------------------

origins = settings.cors_origins.split(",") if settings.cors_origins != "*" else ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# -- Rate limiting ---------------------------------------------------------

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# -- Routers ---------------------------------------------------------------

app.include_router(keywords_router)


# -- Root endpoint ---------------------------------------------------------

@app.get("/", tags=["Root"])
def root() -> dict:
    """Service information."""
    return {
        "service": "Social Media Keywords API",
        "version": "1.0.0",
        "docs": "/docs",
    }
