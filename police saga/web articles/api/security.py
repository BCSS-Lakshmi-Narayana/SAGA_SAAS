"""
Service-to-service auth for api/routes/internal.py — the Police-Saga-facing
API, as opposed to the public, unauthenticated /news/* routes.

Mirrors gateway.py's verify_api_key() at the repo root exactly (same env var
name, same header name) rather than inventing a second convention: an
x-api-key header must match API_KEY. This is the ONLY thing standing between
"any caller on the network" and this service's tenant data once it is run as
an independently reachable service rather than spawned by Node — Node itself
still does user-level auth/RBAC (JWT, roles) before ever making a call here;
this layer only proves the caller IS Node (or another trusted internal
caller), not who the end user is.
"""

import os

from fastapi import Header, HTTPException


def require_api_key(x_api_key: str = Header(default='')) -> None:
    expected = os.getenv('API_KEY', '')
    if not expected:
        # No key configured means this service would accept ANY caller —
        # refuse to run unauthenticated rather than fail open. Set API_KEY
        # in .env.web_articles (see .env.web_articles.example).
        raise HTTPException(status_code=503, detail='API_KEY is not configured on this service')
    if x_api_key != expected:
        raise HTTPException(status_code=401, detail='Invalid or missing X-API-Key')
