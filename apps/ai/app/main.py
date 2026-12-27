import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, FastAPI, Response
from fastapi.responses import JSONResponse
from langchain_core.language_models import BaseChatModel
from langchain_google_genai import ChatGoogleGenerativeAI
from langsmith import Client

from app import db, request_id, voice
from app.agent import api as agent_api
from app.agent.memory import open_memory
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


def gemini(settings: Settings, model: str = "", key: str = "") -> BaseChatModel:
    return ChatGoogleGenerativeAI(
        model=model or settings.genie_model,
        # A placeholder keeps the service starting without a key; chats then fail.
        api_key=key or next(iter(settings.google_api_keys()), "not-configured"),
        timeout=20,
        # The graph does its own waiting when the model is busy or fails.
        max_retries=1,
    )


def genie_agent(settings: Settings, web: httpx.AsyncClient) -> agent_api.Genie:
    """Genie with one model client for each key, for the model and for its backup."""
    keys = settings.google_api_keys() or ["not-configured"]
    models = [gemini(settings, key=key) for key in keys]
    backup = settings.genie_backup_model
    return agent_api.Genie(
        settings,
        web,
        models[0],
        lambda chat: open_memory(settings.direct_url.get_secret_value(), chat),
        tracing=tracing(settings),
        spare_keys=models[1:],
        backups=[gemini(settings, backup, key) for key in keys] if backup else [],
    )


def tracing(settings: Settings) -> Client | None:
    key = settings.langsmith_api_key.get_secret_value()
    if not settings.langsmith_tracing or not key:
        return None
    return Client(api_key=key, api_url=settings.langsmith_endpoint or None)


def create_app(
    settings: Settings,
    transport: httpx.AsyncBaseTransport | None = None,
    genie: agent_api.Genie | None = None,
) -> FastAPI:
    # Tests pass a transport that answers in place of the web app.
    web = httpx.AsyncClient(
        base_url=settings.web_base_url,
        timeout=30,
        transport=transport,
        event_hooks={"request": [request_id.forward]},
    )
    mcp_server = create_mcp_server(settings, web)
    mcp_app = mcp_server.streamable_http_app()
    speech = httpx.AsyncClient(base_url=voice.SARVAM_URL, timeout=30)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        async with web, speech, mcp_server.session_manager.run():
            yield

    app = FastAPI(title="Twiggy AI service", lifespan=lifespan)
    app.add_middleware(request_id.RequestId)
    app.include_router(router)
    app.include_router(agent_api.router)
    app.include_router(voice.router)
    app.state.speech = speech
    app.state.genie = genie or genie_agent(settings, web)
    # Mounted last at the root so that /mcp is served as is, with no redirect to /mcp/.
    app.mount("/", mcp_app)
    return app


request_id.log_to_console()
app = create_app(get_settings())
