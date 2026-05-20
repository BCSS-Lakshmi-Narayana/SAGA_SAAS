"""Application configuration loaded from environment variables."""

from functools import lru_cache
from typing import Literal

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Global application settings — populated from .env or environment variables."""

    # ── Phi-3 Model ──────────────────────────────────────────────
    inference_mode: Literal["local", "api"] = "api"
    phi3_model_name: str = "microsoft/Phi-3-mini-4k-instruct"
    hf_api_token: str = ""
    max_new_tokens: int = 512
    temperature: float = 0.3

    # ── API Security ─────────────────────────────────────────────
    api_key: str = "changeme"

    # ── Rate Limiting ────────────────────────────────────────────
    rate_limit: str = "10/minute"

    # ── Server ───────────────────────────────────────────────────
    host: str = "0.0.0.0"
    port: int = 8002
    log_level: str = "INFO"

    # ── CORS ─────────────────────────────────────────────────────
    cors_origins: str = "*"

    model_config = {
        "env_file": ".env",
        "env_file_encoding": "utf-8",
        "case_sensitive": False,
        "protected_namespaces": ("settings_",),
    }


@lru_cache
def get_settings() -> Settings:
    """Return a cached singleton of application settings."""
    return Settings()
