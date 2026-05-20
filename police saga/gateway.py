from fastapi import FastAPI, Request, Response, HTTPException
import requests
import asyncio
import os

app = FastAPI()

# Internal services
ML_SERVICE = "http://localhost:8006"
MEDIA_ANALYZER = "http://localhost:9002"
DEEPFAKE = "http://localhost:8001"
OLLAMA = "http://localhost:11434"

API_KEY = os.getenv("API_KEY")


def verify_api_key(request: Request):
    key = request.headers.get("x-api-key")
    if key != API_KEY:
        raise HTTPException(status_code=401, detail="Unauthorized")


async def proxy_request(base_url: str, path: str, request: Request, timeout: int = 300):
    url = f"{base_url}/{path}"

    try:
        body = await request.body()

        headers = {
            k: v for k, v in request.headers.items()
            if k.lower() not in ["host", "content-length", "transfer-encoding"]
        }
        headers["X-Forwarded-For"] = request.client.host

        # Run sync requests in thread pool so it doesn't block the event loop
        def _do_request():
            return requests.request(
                method=request.method,
                url=url,
                headers=headers,
                params=dict(request.query_params),
                data=body if body else None,
                timeout=timeout
            )

        resp = await asyncio.to_thread(_do_request)

        # Filter hop-by-hop headers from upstream response
        excluded = {"transfer-encoding", "connection", "keep-alive"}
        resp_headers = {k: v for k, v in resp.headers.items() if k.lower() not in excluded}

        return Response(
            content=resp.content,
            status_code=resp.status_code,
            headers=resp_headers
        )

    except requests.exceptions.Timeout:
        return Response(content="Upstream timeout", status_code=504)

    except Exception as e:
        return Response(content=str(e), status_code=500)


# -------- ROUTES -------- #

@app.get("/")
def health():
    return {"status": "AI Gateway running"}


@app.api_route("/ml/{path:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def ml_proxy(path: str, request: Request):
    verify_api_key(request)
    return await proxy_request(ML_SERVICE, path, request, timeout=120)


@app.api_route("/media/{path:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def media_proxy(path: str, request: Request):
    verify_api_key(request)
    return await proxy_request(MEDIA_ANALYZER, path, request, timeout=600)


@app.api_route("/deepfake/{path:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def deepfake_proxy(path: str, request: Request):
    verify_api_key(request)
    return await proxy_request(DEEPFAKE, path, request, timeout=600)


@app.api_route("/llm/{path:path}", methods=["GET", "POST"])
async def llm_proxy(path: str, request: Request):
    verify_api_key(request)
    return await proxy_request(OLLAMA, path, request, timeout=600)
