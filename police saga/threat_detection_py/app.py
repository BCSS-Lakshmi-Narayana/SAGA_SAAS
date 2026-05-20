"""ASGI entrypoint shim for uvicorn.

Use: uvicorn app:app --host 0.0.0.0 --port 8001 --reload
"""

from main import app  # noqa: F401
