"""
Tenant context for the OSINT portal.

The OSINT portal runs as a standalone Flask app that the browser reaches
directly (reverse-proxied at /osint), NOT through the Node backend. Because the
browser talks to us directly, anything the browser *says* about its tenant is
spoofable. So we never trust a plain header/param — instead we VERIFY the same
signed JWT that the Node backend issues (shared JWT_SECRET, HS256) and read the
tenant_id straight out of the verified claims.

Token transport:
  - Normal JSON requests  → Authorization: Bearer <token>  (or X-Access-Token)
  - SSE / EventSource     → ?token=<token>   (EventSource can't set headers)

No fallbacks: if there is no valid token / tenant claim, there is no tenant, and
every protected route must refuse to serve or persist anything. All per-tenant
state (audit logs, saved-links library, portal users, cached scan results) is
keyed by the verified tenant_id so one tenant can never read another's data.
"""

import os
import re

from flask import request, g, session

try:
    import jwt  # PyJWT
except ImportError:  # pragma: no cover - dependency must be installed in prod
    jwt = None

_APP_DIR = os.path.dirname(os.path.abspath(__file__))

# Same secret + algorithm the Node backend signs with (authController.js).
JWT_SECRET = os.getenv("JWT_SECRET", "blura-hub-secret-key-change-in-production")
# Must match backend/src/utils/authCookie.js
AUTH_COOKIE_NAME = os.getenv("AUTH_COOKIE_NAME", "auth_token")
JWT_ALGORITHMS = ["HS256"]

# Per-tenant storage roots (kept out of the legacy shared files).
DATA_ROOT = os.getenv("OSINT_DATA_ROOT", os.path.join(_APP_DIR, "data", "tenants"))
AUDIT_ROOT = os.getenv("OSINT_AUDIT_ROOT", os.path.join(_APP_DIR, "audit_logs", "tenants"))

_SAFE_RE = re.compile(r"[^a-zA-Z0-9_-]")


def safe_tenant(tenant_id):
    """Filesystem-safe tenant id (tenant ids are UUIDs, but never trust blindly)."""
    cleaned = _SAFE_RE.sub("_", str(tenant_id or ""))[:80]
    return cleaned or "_none"


def _extract_token():
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        return auth[7:].strip()
    if auth:
        return auth.strip()
    xat = request.headers.get("X-Access-Token", "")
    if xat:
        return xat.strip()
    # The SAGA app now keeps the JWT in an httpOnly cookie, which JavaScript
    # cannot read — so it can no longer build the header or the query param
    # below. The portal is same-origin with the app (proxied at /osint), so the
    # browser attaches the cookie to ordinary fetches AND to EventSource, which
    # is what makes SSE keep working without a token in the URL.
    cookie_token = (request.cookies.get(AUTH_COOKIE_NAME) or "").strip()
    if cookie_token:
        return cookie_token
    # EventSource/SSE (and iframe navigations) cannot set headers → query param.
    # Kept for sessions issued before the cookie migration.
    return (request.args.get("token") or "").strip()


def resolve_identity():
    """
    Verify the JWT on the current request and return
    {"tenant_id", "email", "role"} or None if no valid tenant is present.
    """
    if jwt is None:
        return None
    token = _extract_token()
    if not token:
        return None
    try:
        decoded = jwt.decode(token, JWT_SECRET, algorithms=JWT_ALGORITHMS)
    except Exception:
        return None
    tenant_id = decoded.get("tenantId") or decoded.get("tenant_id")
    if not tenant_id:
        return None
    return {
        "tenant_id": str(tenant_id),
        "email": decoded.get("email") or decoded.get("sub") or "osint-user",
        "role": (decoded.get("role") or "officer").strip().lower() or "officer",
    }


def bind_identity():
    """Resolve + cache the identity on flask.g for this request. Returns it or None."""
    ident = resolve_identity()
    g.osint_tenant_id = ident["tenant_id"] if ident else None
    g.osint_user = ident
    if ident:
        # Keep legacy session vars populated for template/audit compatibility.
        session["police_email"] = ident["email"]
        session["police_role"] = ident["role"]
        session["authorized"] = True
    else:
        session["authorized"] = False
    return ident


def current_tenant():
    return getattr(g, "osint_tenant_id", None)


def current_user():
    return getattr(g, "osint_user", None) or {}


def is_authorized():
    return current_tenant() is not None


def is_admin():
    return current_user().get("role") == "admin"


# ── Per-tenant storage paths ────────────────────────────────────────────────

def tenant_audit_path(tenant_id):
    folder = os.path.join(AUDIT_ROOT, safe_tenant(tenant_id))
    os.makedirs(folder, exist_ok=True)
    return os.path.join(folder, "police_portal_audit.jsonl")


def tenant_data_file(tenant_id, filename):
    folder = os.path.join(DATA_ROOT, safe_tenant(tenant_id))
    os.makedirs(folder, exist_ok=True)
    return os.path.join(folder, filename)


def tenant_upload_dir(base_dir, tenant_id):
    folder = os.path.join(base_dir, safe_tenant(tenant_id))
    os.makedirs(folder, exist_ok=True)
    return folder


def session_key(base):
    """Namespace a Flask-session key by tenant so a re-login as a different tenant
    in the same browser can't read the previous tenant's cached scan results."""
    return f"{base}::{safe_tenant(current_tenant())}"
