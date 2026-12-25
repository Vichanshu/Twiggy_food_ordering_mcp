import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, FastAPI, Response
from fastapi.responses import JSONResponse

from app import db
from app.config import Settings, get_settings
from app.mcp.server import create_mcp_server

logger = logging.getLogger(__name__)

router = APIRouter()


@router.get("/health")
async def health(settings: Annotated[Settings, Depends(get_settings)]) -> JSONResponse:
    url = settings.direct_url.get_secret_value()
    if not url:
        return JSONResponse({"status": "ok", "database": "not_configured"})
    try:
        await db.ping(url)
    except Exception as error:
        # Log the type only: driver messages can include connection details.
        logger.error("health: database check failed (%s)", type(error).__name__)
        return JSONResponse({"status": "error", "database": "error"}, status_code=503)
    return JSONResponse({"status": "ok", "database": "ok"})


@router.get("/mcp", include_in_schema=False)
async def refuse_mcp_stream() -> Response:
    # A stateless server never pushes messages, so a GET stream would stay open
    # until the proxy timed out. MCP lets a server answer 405 instead.
    return Response(status_code=405, headers={"Allow": "POST, DELETE"})


def create_app(settings: Settings, transport: httpx.AsyncBaseTransport | None = None) -> FastAPI:
    # Tests pass a transport that answers in place of the web app.
    web = httpx.AsyncClient(base_url=settings.web_base_url, timeout=30, transport=transport)
    mcp_server = create_mcp_server(settings, web)
    mcp_app = mcp_server.streamable_http_app()

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        async with web, mcp_server.session_manager.run():
            yield

    app = FastAPI(title="Twiggy AI service", lifespan=lifespan)
    app.include_router(router)
    # Mounted last at the root so that /mcp is served as is, with no redirect to /mcp/.
    app.mount("/", mcp_app)
    return app


app = create_app(get_settings())
