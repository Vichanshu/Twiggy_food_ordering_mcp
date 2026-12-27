"""The routes the web app calls. They are not for browsers or MCP clients."""

import asyncio
import json
import logging
import re
import secrets
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import AbstractAsyncContextManager, AsyncExitStack
from dataclasses import dataclass
from typing import Annotated, Any, Literal

import anyio
import httpx
from fastapi import APIRouter, Header, Request
from fastapi.responses import JSONResponse, StreamingResponse
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import HumanMessage
from langchain_core.tracers import LangChainTracer
from langchain_mcp_adapters.sessions import StreamableHttpConnection
from langchain_mcp_adapters.tools import load_mcp_tools
from langgraph.types import Command
from langsmith import Client
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app import request_id
from app.agent import ordering
from app.agent.graph import RECURSION_LIMIT, build_graph
from app.agent.memory import ChatBusy, Memory
from app.agent.ordering import button_matches, typed_reply_matches
from app.agent.state import RunContext
from app.config import Settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/agent", include_in_schema=False)

# A token pasted into the chat must not reach the model or the saved history.
PASTED_TOKEN = re.compile(r"tw_[A-Za-z0-9_-]{20,}")


@dataclass
class Genie:
    """What the routes need. Tests replace the model, memory and MCP client."""

    settings: Settings
    web: httpx.AsyncClient
    model: BaseChatModel
    open_memory: Callable[[str | None], AbstractAsyncContextManager[Memory]]
    mcp_client: Callable[..., httpx.AsyncClient] | None = None
    # Set only when LangSmith tracing is turned on.
    tracing: Client | None = None
    # The same model with other keys, then the backup model with each key.
    spare_keys: Sequence[BaseChatModel] = ()
    backups: Sequence[BaseChatModel] = ()


class ChatRequest(BaseModel):
    """A message, or a button press that names the question it answers."""

    model_config = ConfigDict(extra="forbid")

    conversation_id: str = Field(min_length=1)
    message: str | None = Field(default=None, min_length=1, max_length=2000)
    action: Literal["consent", "confirm", "reject"] | None = None
    # Needed with an action. Optional with a message: the question on screen.
    question_id: str | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def one_of_the_two(self) -> "ChatRequest":
        if (self.message is None) == (self.action is None):
            raise ValueError("Send either a message or an action")
        if self.action is not None and self.question_id is None:
            raise ValueError("An action needs its question_id")
        return self


class Refused(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        self.response = JSONResponse({"code": code, "message": message}, status_code=status)


async def authorise(
    genie: Genie, authorization: str, service_key: str, conversation_id: str
) -> dict[str, Any]:
    """The web app checks the token; this service checks the chat it is for."""
    expected = genie.settings.internal_service_key.get_secret_value()
    if not expected or not secrets.compare_digest(service_key.encode(), expected.encode()):
        raise Refused(403, "forbidden", "Only the Twiggy web app may call this")
    response = await genie.web.get(
        "/api/internal/genie/context",
        headers={"Authorization": authorization, "x-service-key": expected},
    )
    if response.status_code in (401, 403):
        raise Refused(401, "unauthorized", "Sign in or send a valid token")
    response.raise_for_status()
    context = response.json()
    if context["conversation_id"] != conversation_id:
        raise Refused(404, "not_found", "No such conversation")
    return dict(context)


def thread(conversation_id: str) -> Any:
    return {"configurable": {"thread_id": conversation_id}, "recursion_limit": RECURSION_LIMIT}


def traced(genie: Genie, conversation_id: str) -> Any:
    config = thread(conversation_id)
    if genie.tracing is not None:
        project = genie.settings.langsmith_project
        config["callbacks"] = [LangChainTracer(client=genie.tracing, project_name=project)]
    return config


def event(data: dict[str, Any]) -> str:
    return f"data: {json.dumps(data)}\n\n"


async def run_context(
    genie: Genie, authorization: str, service_key: str, chat: dict[str, Any]
) -> RunContext:
    profile = await genie.web.get("/api/profile", headers={"Authorization": authorization})
    profile.raise_for_status()
    connection: StreamableHttpConnection = {
        "transport": "streamable_http",
        "url": f"{genie.settings.web_base_url.rstrip('/')}/mcp",
        "headers": {"Authorization": authorization, request_id.HEADER: request_id.current.get()},
    }
    if genie.mcp_client is not None:
        connection["httpx_client_factory"] = genie.mcp_client
    tools = await load_mcp_tools(None, connection=connection)

    async def allow_nonveg() -> None:
        response = await genie.web.post(
            "/api/internal/genie/allow-nonveg",
            headers={"Authorization": authorization, "x-service-key": service_key},
        )
        response.raise_for_status()

    internal = {"Authorization": authorization, "x-service-key": service_key}

    async def allow_allergens(allergens: list[str], stated: list[str]) -> dict[str, list[str]]:
        response = await genie.web.post(
            "/api/internal/genie/allow-allergens",
            headers=internal,
            json={"allergens": allergens, "exclude_allergens": stated},
        )
        response.raise_for_status()
        return dict(response.json())

    async def blocked_dishes(dish_name: str, stated: list[str]) -> dict[str, Any]:
        params: dict[str, Any] = {"exclude_allergens": stated}
        if dish_name:
            params["dish_name"] = dish_name[:100]
        response = await genie.web.get(
            "/api/internal/genie/blocked-dishes", headers=internal, params=params
        )
        response.raise_for_status()
        return dict(response.json())

    async def web(
        method: str, path: str, body: dict[str, Any] | None
    ) -> tuple[bool, dict[str, Any]]:
        try:
            response = await genie.web.request(method, path, headers=internal, json=body)
            return response.is_success, dict(response.json())
        except (httpx.HTTPError, ValueError) as error:
            logger.error("genie: a call to the web app failed (%s)", type(error).__name__)
            return False, {"code": "internal_error", "message": "Twiggy did not answer."}

    return RunContext(
        str(chat["user"]["id"]),
        {tool.name: tool for tool in tools},
        profile.json(),
        nonveg_allowed=chat["allow_nonveg"],
        allow_nonveg=allow_nonveg,
        allowed_allergens=chat["allowed_allergens"],
        allow_allergens=allow_allergens,
        blocked_dishes=blocked_dishes,
        web=web,
    )


@router.post("/chat")
async def chat(
    body: ChatRequest,
    request: Request,
    authorization: Annotated[str, Header()] = "",
    x_service_key: Annotated[str, Header()] = "",
) -> Any:
    # Taken first: an answer sent before a question existed must not answer it.
    received = ordering.now()
    genie: Genie = request.app.state.genie
    # Holds the chat's lock and connections until the reply has been sent.
    resources = AsyncExitStack()
    message = PASTED_TOKEN.sub("[token removed]", body.message or "")
    try:
        chat = await authorise(genie, authorization, x_service_key, body.conversation_id)
        request_id.chat.set(body.conversation_id)
        context = await run_context(genie, authorization, x_service_key, chat)
        memory = await resources.enter_async_context(genie.open_memory(body.conversation_id))
        graph = build_graph(
            genie.model,
            memory.checkpointer,
            memory.store,
            spare_keys=genie.spare_keys,
            backups=genie.backups,
        )
        state = await graph.aget_state(thread(body.conversation_id))
    except Refused as refused:
        return refused.response
    except ChatBusy:
        busy = "Still answering your last message. Try again in a moment."
        return JSONResponse({"code": "rate_limited", "message": busy}, status_code=429)
    except Exception as error:
        logger.error("genie: could not start (%s)", type(error).__name__)
        await resources.aclose()
        body_ = {"code": "internal_error", "message": "Genie is not available right now"}
        return JSONResponse(body_, status_code=500)

    # Paused on a question: what arrives now is its answer.
    waiting = "wait_for_answer" in state.next
    reply = {"action": body.action} if body.action else {"message": message}
    gate = state.values.get("gate") or {}
    if body.action is not None:
        stale = not (waiting and button_matches(gate, body.action, body.question_id or ""))
        old = "That button is out of date. Nothing was ordered."
    else:
        stale = waiting and not typed_reply_matches(gate, body.question_id, received)
        old = "That reply was for an earlier question. Nothing was ordered."

    async def stream() -> AsyncIterator[str]:
        try:
            if stale:
                # Not passed to the graph, so the question on screen stays open.
                yield event(
                    {"type": "error", "error": {"code": "question_invalid", "message": old}}
                )
            else:
                async for data in graph.astream(
                    Command(resume=reply) if waiting else {"messages": [HumanMessage(message)]},
                    traced(genie, body.conversation_id),
                    context=context,
                    stream_mode="custom",
                    # Saved after every step, so a cut-off request loses as little as possible.
                    durability="sync",
                ):
                    yield event(data)
        except Exception as error:
            logger.error("genie: reply failed (%s)", type(error).__name__)
            failed = "Something went wrong. Check your cart before trying again."
            yield event({"type": "error", "error": {"code": "internal_error", "message": failed}})
        finally:
            # A browser that leaves cancels this request. Without the shield the
            # cleanup is cancelled too, and the chat stays locked.
            with anyio.CancelScope(shield=True):
                await resources.aclose()
            if genie.tracing is not None:
                # Sent in the background otherwise, which a serverless host may cut off.
                await asyncio.to_thread(genie.tracing.flush)
        yield event({"type": "done"})

    return StreamingResponse(stream(), media_type="text/event-stream")


@router.get("/conversations/{conversation_id}")
async def history(
    conversation_id: str,
    request: Request,
    authorization: Annotated[str, Header()] = "",
    x_service_key: Annotated[str, Header()] = "",
) -> Any:
    genie: Genie = request.app.state.genie
    try:
        await authorise(genie, authorization, x_service_key, conversation_id)
    except Refused as refused:
        return refused.response
    async with genie.open_memory(None) as memory:
        graph = build_graph(
            genie.model,
            memory.checkpointer,
            memory.store,
            spare_keys=genie.spare_keys,
            backups=genie.backups,
        )
        state = await graph.aget_state(thread(conversation_id))
    roles = {"human": "user", "ai": "assistant"}
    return {
        "messages": [
            {"role": roles[message.type], "content": message.text}
            for message in state.values.get("messages", [])
            if message.type in roles and message.text
        ]
    }
