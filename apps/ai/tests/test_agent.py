"""The Genie agent against the real MCP server, a fake web app and a scripted model.

The Postgres tests need TEST_DATABASE_URL, a server on this machine.
"""

import asyncio
import json
import os
import uuid
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import httpx
import httpx2
import psycopg
import pytest
from langchain_core.exceptions import ModelAPIError, ModelRateLimitError
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessage,
    HumanMessage,
    ToolMessage,
)
from langchain_core.messages.tool import tool_call_chunk
from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.store.memory import InMemoryStore
from langsmith import Client
from pydantic import Field

from app.agent import api, graph, memory, tools
from app.config import Settings
from app.main import create_app
from tests.test_mcp import mock

KEY = "test-service-key"
# Each token is for one user and one chat, as the web app issues them.
TOKENS = {
    "tw_asha_1": ("asha", "chat-1"),
    "tw_asha_2": ("asha", "chat-2"),
    "tw_ravi_3": ("ravi", "chat-3"),
}
ASHA = "tw_asha_1"
PROFILE = {"city": "Pune", "diet": "veg", "allergens": ["peanut"], "budget": 500}


class ScriptedModel(BaseChatModel):
    """Answers with the next scripted reply and records what it was given."""

    script: list[Any] = Field(default_factory=list)
    seen: list[list[BaseMessage]] = Field(default_factory=list)
    bound: list[Any] = Field(default_factory=list)

    @property
    def _llm_type(self) -> str:
        return "scripted"

    def bind_tools(self, tools: Any, **kwargs: Any) -> Any:
        self.bound[:] = tools
        return self

    def _generate(self, messages: list[BaseMessage], *args: Any, **kwargs: Any) -> ChatResult:
        self.seen.append(messages)
        reply = self.script.pop(0) if self.script else AIMessage("Done.")
        if isinstance(reply, Exception):
            raise reply
        return ChatResult(generations=[ChatGeneration(message=reply)])


def use(name: str, **arguments: Any) -> AIMessage:
    call = {"name": name, "args": arguments, "id": str(uuid.uuid4())}
    return AIMessage("", tool_calls=[call])


PANEER = {"name": "Paneer Tikka", "restaurant_name": "Green Cafe", "blocked_by": ["dairy"]}


class FakeWeb:
    """The web app's REST API, as far as the agent and the MCP server use it."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict[str, Any]]] = []
        self.add_reply: tuple[int, dict[str, Any]] = (200, mock("cart"))
        self.menu: dict[str, Any] = mock("menu")
        self.cart_broken = False
        self.allowed: set[str] = set()
        self.allergens: list[str] = []
        self.blocked = {"blocked": ["dairy", "peanut"], "dishes": [PANEER]}
        # Replies of the ordering steps, and the ordering calls made, in order.
        self.previews: list[dict[str, Any]] = []
        self.approve_reply: tuple[int, dict[str, Any]] = (201, mock("approval"))
        self.place_reply: tuple[int, dict[str, Any]] = (201, mock("order"))
        self.order_status = "ACCEPTED"
        self.steps: list[str] = []
        self.open_reply = (201, mock("question"))
        self.close_status = 200
        self.cancel_reply = (200, mock("order-cancelled"))

    def __call__(self, request: httpx.Request) -> httpx.Response:
        token = request.headers.get("authorization", "").removeprefix("Bearer ")
        path = request.url.path
        if token not in TOKENS:
            return httpx.Response(401, json={"code": "unauthorized", "message": "no"})
        user, chat = TOKENS[token]
        if path == "/api/auth/me":
            return httpx.Response(200, json={"user": {"id": user}, "channel": "genie"})
        if path == "/api/internal/genie/context":
            assert request.headers["x-service-key"] == KEY
            context: dict[str, Any] = {"user": {"id": user}, "conversation_id": chat}
            context["allow_nonveg"] = chat in self.allowed
            return httpx.Response(200, json={**context, "allowed_allergens": self.allergens})
        if path == "/api/internal/genie/blocked-dishes":
            return httpx.Response(200, json=self.blocked)
        if path == "/api/internal/genie/allow-allergens":
            self.allergens = json.loads(request.content)["allergens"]
            reply = {"allowed_allergens": self.allergens, "exclude_allergens": []}
            return httpx.Response(200, json=reply)
        if path == "/api/internal/genie/allow-nonveg":
            assert request.headers["x-service-key"] == KEY
            self.allowed.add(chat)
            return httpx.Response(200, json={"allow_nonveg": True})
        if path == "/api/profile":
            return httpx.Response(200, json=PROFILE)
        if path.startswith("/api/internal/") or path.startswith("/api/orders/"):
            return self.ordering(request, path)
        if path == "/api/orders":
            if request.method == "GET":
                return httpx.Response(200, json=mock("order-list"))
            self.steps.append("place")
            status, reply = self.place_reply
            return httpx.Response(status, json=reply)

        body = json.loads(request.content) if request.content else {}
        query = request.url.params
        # A repeated parameter, such as exclude_allergens, is kept as a list.
        repeated = {k: v if len(v := query.get_list(k)) > 1 else v[0] for k in query}
        self.calls.append((request.method, path, body or repeated))
        if path == "/api/cart/items":
            status, reply = self.add_reply
            return httpx.Response(status, json=reply)
        if path == "/api/cart" and self.cart_broken:
            return httpx.Response(500, json={})
        replies = {
            "/api/cart": "cart",
            "/api/restaurants": "search",
            "/api/restaurants/R001/menu": "menu",
        }
        if replies[path] == "menu":
            return httpx.Response(200, json=self.menu)
        return httpx.Response(200, json=mock(replies[path]))

    def ordering(self, request: httpx.Request, path: str) -> httpx.Response:
        if path == "/api/orders/preview":
            self.steps.append("preview")
            self.calls.append((request.method, path, json.loads(request.content or b"{}")))
            reply = self.previews.pop(0) if self.previews else mock("preview-ready")
            return httpx.Response(200, json=reply)
        if path.startswith("/api/internal/"):
            assert request.headers["x-service-key"] == KEY
        if path == "/api/internal/genie/questions":
            self.steps.append(f"open {json.loads(request.content)['type']}")
            status, reply = self.open_reply
            return httpx.Response(status, json=reply)
        if path == "/api/internal/genie/questions/close":
            self.steps.append("close")
            status, self.close_status = self.close_status, 200
            return httpx.Response(status, json={"closed": True})
        if path == "/api/internal/orders/consent":
            self.steps.append("consent")
            return httpx.Response(201, json=mock("consent"))
        if path == "/api/internal/orders/approve":
            self.steps.append("approve")
            status, reply = self.approve_reply
            return httpx.Response(status, json=reply)
        order = {**mock("order"), "status": self.order_status}
        if path.endswith("/cancel"):
            self.steps.append("cancel")
            status, reply = self.cancel_reply
            return httpx.Response(status, json=reply)
        return httpx.Response(200, json=order)

    def posted(self, path: str) -> list[dict[str, Any]]:
        return [body for method, p, body in self.calls if p == path and method == "POST"]


class Harness:
    """One running service. `memory_url` makes it use Postgres instead of RAM."""

    def __init__(self, web: FakeWeb, model: ScriptedModel, memory_url: str = "") -> None:
        self.web, self.model = web, model
        self.saver, self.store = InMemorySaver(), InMemoryStore()
        settings = Settings(
            _env_file=None,
            internal_service_key=KEY,
            web_base_url="http://localhost:3000",
        )
        transport = httpx.MockTransport(web)

        @asynccontextmanager
        async def in_ram(_: str | None) -> AsyncIterator[memory.Memory]:
            yield memory.Memory(self.saver, self.store)

        def open_memory(chat: str | None) -> Any:
            return memory.open_memory(memory_url, chat) if memory_url else in_ram(chat)

        def mcp_client(**kwargs: Any) -> httpx.AsyncClient:
            # The agent's MCP calls reach this same app without a network.
            return httpx.AsyncClient(transport=httpx.ASGITransport(self.app), **kwargs)

        web_client = httpx.AsyncClient(base_url="http://localhost:3000", transport=transport)
        genie = api.Genie(settings, web_client, model, open_memory, mcp_client)
        self.genie = genie
        self.app = create_app(settings, transport, genie)

    @asynccontextmanager
    async def client(self) -> AsyncIterator[httpx.AsyncClient]:
        async with self.app.router.lifespan_context(self.app):
            transport = httpx.ASGITransport(self.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://ai") as client:
                yield client


def headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", "x-service-key": KEY}


class StreamingModel(ScriptedModel):
    """Sends a reply in pieces. An exception among the pieces breaks the stream there."""

    async def _astream(self, messages: list[BaseMessage], *args: Any, **kwargs: Any) -> Any:
        self.seen.append(messages)
        reply = self.script.pop(0)
        if isinstance(reply, AIMessage):
            call = reply.tool_calls[0]
            part = tool_call_chunk(
                name=call["name"], args=json.dumps(call["args"]), id=call["id"], index=0
            )
            yield ChatGenerationChunk(message=AIMessageChunk(content="", tool_call_chunks=[part]))
            return
        for piece in reply:
            if isinstance(piece, Exception):
                raise piece
            yield ChatGenerationChunk(message=AIMessageChunk(content=piece))


@pytest.mark.parametrize(
    ("pieces", "expected"),
    [
        (["Masala ", "Dosa"], ["Masala ", "Dosa"]),
        # Nothing was shown yet, so the model is asked again.
        ([httpx.ReadTimeout("slow")], ["Done."]),
    ],
)
def test_the_reply_is_streamed_as_it_arrives(
    web: FakeWeb, monkeypatch: pytest.MonkeyPatch, pieces: list[Any], expected: list[str]
) -> None:
    monkeypatch.setattr(graph, "RETRY_DELAYS", (0, 0, 0))
    model = StreamingModel(script=[pieces, ["Done."]])

    async def run() -> tuple[list[str], str]:
        async with Harness(web, model).client() as client:
            events = await say(client, "hello")
            url = "/agent/conversations/chat-1"
            history = (await client.get(url, headers=headers(ASHA))).json()
        texts = [e["text"] for e in events if e["type"] == "token"]
        return texts, history["messages"][-1]["content"]

    texts, saved = asyncio.run(run())
    assert texts == expected
    assert saved == "".join(expected)


def test_a_stream_that_breaks_is_not_asked_again(web: FakeWeb) -> None:
    model = StreamingModel(script=[["Masala ", httpx.ReadTimeout("slow")], ["again"]])

    async def run() -> tuple[str, str]:
        async with Harness(web, model).client() as client:
            events = await say(client, "hello")
            url = "/agent/conversations/chat-1"
            history = (await client.get(url, headers=headers(ASHA))).json()
        texts = [e["text"] for e in events if e["type"] == "token"]
        return "".join(texts), history["messages"][-1]["content"]

    text, saved = asyncio.run(run())
    assert text.startswith("Masala \n\nI couldn't get an answer")
    assert saved == text
    assert len(model.seen) == 1


def test_a_browser_that_leaves_does_not_keep_the_chat_locked(web: FakeWeb) -> None:
    class SlowModel(ScriptedModel):
        async def _agenerate(self, *args: Any, **kwargs: Any) -> ChatResult:
            await asyncio.sleep(30)
            raise AssertionError("the request should have been cancelled")

    released: list[bool] = []
    harness = Harness(web, SlowModel())
    open_memory = harness.app.state.genie.open_memory

    @asynccontextmanager
    async def recorded(chat: str | None) -> AsyncIterator[memory.Memory]:
        async with open_memory(chat) as opened:
            try:
                yield opened
            finally:
                # Closing a real connection has to wait, as this does.
                await asyncio.sleep(0)
                released.append(True)

    harness.app.state.genie.open_memory = recorded
    body = json.dumps({"conversation_id": "chat-1", "message": "hello"}).encode()
    sent = [{"type": "http.request", "body": body}]

    async def receive() -> dict[str, Any]:
        if sent:
            return sent.pop()
        await asyncio.sleep(0.2)
        return {"type": "http.disconnect"}

    async def send(_: Any) -> None:
        pass

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/agent/chat",
        "raw_path": b"/agent/chat",
        "query_string": b"",
        "root_path": "",
        "headers": [(b"content-type", b"application/json")]
        + [(k.lower().encode(), v.encode()) for k, v in headers(ASHA).items()],
        "client": ("test", 1),
        "server": ("ai", 80),
    }

    async def run() -> None:
        async with harness.app.router.lifespan_context(harness.app):
            await asyncio.wait_for(harness.app(scope, receive, send), 10)

    asyncio.run(run())
    assert released == [True]


async def say(client: httpx.AsyncClient, message: str, token: str = ASHA) -> list[dict[str, Any]]:
    body = {"conversation_id": TOKENS[token][1], "message": message}
    response = await client.post("/agent/chat", json=body, headers=headers(token))
    assert response.status_code == 200, response.text
    return [json.loads(line[6:]) for line in response.text.splitlines() if line]


async def read(client: httpx.AsyncClient, chat: str, token: str) -> httpx.Response:
    return await client.get(f"/agent/conversations/{chat}", headers=headers(token))


@pytest.fixture
def web() -> FakeWeb:
    return FakeWeb()


@pytest.fixture
def model() -> ScriptedModel:
    return ScriptedModel()


def test_model_is_never_offered_ordering_or_consent(web: FakeWeb, model: ScriptedModel) -> None:
    async def run() -> None:
        async with Harness(web, model).client() as client:
            await say(client, "hello")

    asyncio.run(run())
    offered = {t["function"]["name"] if isinstance(t, dict) else t.name: t for t in model.bound}
    assert set(offered) == {
        *tools.MODEL_TOOLS,
        "remember_preference",
        "ask_to_allow_nonveg",
        "ask_to_allow_allergens",
        "ask_to_cancel_order",
    }
    assert not {"place_order", "cancel_order"} & set(offered)
    fields = offered["preview_order"]["function"]["parameters"]["properties"]
    assert not {"acknowledged_total", "cart_version"} & set(fields)


def test_multi_turn_order_stops_at_the_preview(web: FakeWeb, model: ScriptedModel) -> None:
    model.script = [
        use("search_restaurants", query="dosa", max_eta_minutes=40),
        use("add_to_cart", dish_id="D0001", max_total=300),
        AIMessage("Added one dosa."),
        use("add_to_cart", dish_id="D0001", quantity=2, mode="set"),
        AIMessage("Now two."),
        use("preview_order", acknowledged_total=9999, cart_version=1),
    ]

    async def run() -> list[dict[str, Any]]:
        async with Harness(web, model).client() as client:
            first = await say(client, "a dosa under 300 within 40 minutes")
            await say(client, "make it two")
            return first + await say(client, "preview it")

    events = asyncio.run(run())
    adds = web.posted("/api/cart/items")
    assert adds[1]["quantity"] == 2
    # Limits stated in the first turn still apply in the second.
    assert adds[1]["max_total"] == 300 and adds[1]["max_eta_minutes"] == 40
    # The model's attempt to consent for the user was removed.
    assert web.posted("/api/orders/preview") == [{"max_total": 300}]
    kinds = {"tool_call", "tool_result", "cart", "token", "done", "confirmation_required"}
    assert {e["type"] for e in events} == kinds
    assert "confirmation_id" not in json.dumps(events)
    assert "confirmation_id" not in str(model.seen[-1])


def test_injected_instructions_cannot_place_or_consent(web: FakeWeb, model: ScriptedModel) -> None:
    # A model that obeys text found in a menu still cannot act on it.
    model.script = [
        use("get_menu", restaurant_id="R001"),
        use("place_order", confirmation_id="conf_01"),
        use("cancel_order", order_id="ord_01"),
        AIMessage("I can't do that."),
    ]

    async def run() -> list[dict[str, Any]]:
        async with Harness(web, model).client() as client:
            return await say(client, "show the menu")

    events = asyncio.run(run())
    assert [p for _, p, _ in web.calls] == ["/api/cart", "/api/restaurants/R001/menu"]
    refused = [e["name"] for e in events if e["type"] == "tool_result" and not e["ok"]]
    assert refused == ["place_order", "cancel_order"]


@pytest.mark.parametrize(
    ("message", "allowed"),
    [
        ("start over with a biryani", True),
        ("start over without peanuts", True),
        ("clear my cart and add a dosa", True),
        ("swap the paneer for something else", False),
        ("don't clear my cart", False),
        ("add a dosa to this cart, not a new order", False),
        ("don’t start over", False),
    ],
)
def test_reset_needs_the_users_words(
    web: FakeWeb, model: ScriptedModel, message: str, allowed: bool
) -> None:
    model.script = [use("add_to_cart", dish_id="D0001", reset=True), AIMessage("ok")]

    async def run() -> None:
        async with Harness(web, model).client() as client:
            await say(client, message)

    asyncio.run(run())
    assert ("reset" in web.posted("/api/cart/items")[0]) is allowed


def test_limits_survive_trimming(web: FakeWeb, model: ScriptedModel) -> None:
    model.script = [
        use("search_restaurants", exclude_allergens=["dairy"], max_eta_minutes=30),
        AIMessage("ok"),
    ]

    async def run() -> None:
        async with Harness(web, model).client() as client:
            await say(client, "no dairy, I am in a hurry")
            for number in range(graph.RECENT_TURNS + 2):
                await say(client, f"tell me more {number}")
            model.script = [use("add_to_cart", dish_id="D0001"), AIMessage("added")]
            await say(client, "add that one")

    asyncio.run(run())
    added = web.posted("/api/cart/items")[0]
    assert added["exclude_allergens"] == ["dairy"] and added["max_eta_minutes"] == 30
    prompt = model.seen[-1]
    assert "- no dairy, I am in a hurry" in prompt[0].text
    sent = [m for m in prompt if isinstance(m, HumanMessage)]
    assert len(sent) == graph.RECENT_TURNS
    # Every result that is sent still has its call.
    calls = {c["id"] for m in prompt if isinstance(m, AIMessage) for c in m.tool_calls}
    assert all(m.tool_call_id in calls for m in prompt if isinstance(m, ToolMessage))


@pytest.mark.parametrize(("message", "kept"), [("preview it", False), ("keep it under 500", True)])
def test_the_profile_budget_is_not_made_a_limit(
    web: FakeWeb, model: ScriptedModel, message: str, kept: bool
) -> None:
    model.script = [use("preview_order", max_total=PROFILE["budget"]), AIMessage("ok")]

    async def run() -> None:
        async with Harness(web, model).client() as client:
            await say(client, message)

    asyncio.run(run())
    assert ("max_total" in web.posted("/api/orders/preview")[0]) is kept


def test_a_refused_reset_keeps_the_limits(web: FakeWeb, model: ScriptedModel) -> None:
    model.script = [use("search_restaurants", exclude_allergens=["dairy"], max_total=300)]

    async def run() -> None:
        async with Harness(web, model).client() as client:
            await say(client, "no dairy, under 300")
            web.add_reply = (409, {"code": "allergen_conflict", "message": "no"})
            model.script = [
                use("add_to_cart", dish_id="D0001", reset=True, exclude_allergens=["soy"]),
                AIMessage("Refused."),
                use("search_restaurants"),
            ]
            await say(client, "start over, no soy")
            await say(client, "search again")

    asyncio.run(run())
    searched = [body for _, path, body in web.calls if path == "/api/restaurants"][-1]
    assert searched["exclude_allergens"] == ["dairy", "soy"]
    assert searched["max_total"] == "300"


def test_a_lost_cart_write_stays_blocked_until_the_cart_is_read(
    web: FakeWeb, model: ScriptedModel
) -> None:
    async def run() -> None:
        async with Harness(web, model).client() as client:
            web.add_reply = (500, {})
            model.script = [use("add_to_cart", dish_id="D0001")]
            await say(client, "add a dosa")
            web.cart_broken = True
            web.add_reply = (200, mock("cart"))
            model.script = [use("add_to_cart", dish_id="D0001")]
            await say(client, "add it")

    asyncio.run(run())
    assert len(web.posted("/api/cart/items")) == 1


def test_no_earlier_message_is_dropped(web: FakeWeb, model: ScriptedModel) -> None:
    async def run() -> None:
        async with Harness(web, model).client() as client:
            await say(client, "no dairy please")
            for number in range(30):
                await say(client, f"tell me more {number}")

    asyncio.run(run())
    assert "- no dairy please" in model.seen[-1][0].text


@pytest.mark.parametrize(
    ("answer", "allowed"),
    [
        ("yes", True),
        ("Yes, please!", True),
        ("yes i want non veg today", True),
        ("ok show me the closest veg options", False),
        ("no", False),
        ("yes but keep it veg", False),
        ("yes, not today", False),
    ],
)
def test_only_a_clear_yes_allows_non_veg(
    web: FakeWeb, model: ScriptedModel, answer: str, allowed: bool
) -> None:
    model.script = [use("ask_to_allow_nonveg")]

    async def run() -> list[dict[str, Any]]:
        async with Harness(web, model).client() as client:
            asked = await say(client, "non veg under 300")
            await say(client, answer)
            return asked

    asked = asyncio.run(run())
    question = [e for e in asked if e["type"] == "token"][0]["text"]
    assert question.startswith("Your profile is set to veg. Allow non-veg food for this chat only?")
    assert bool(web.allowed) == allowed


def test_a_yes_counts_only_right_after_the_question(web: FakeWeb, model: ScriptedModel) -> None:
    async def run() -> None:
        async with Harness(web, model).client() as client:
            await say(client, "yes")
            model.script = [use("ask_to_allow_nonveg")]
            await say(client, "non veg please")
            model.script = [AIMessage("Sure.")]
            await say(client, "what is in my cart")
            await say(client, "yes")

    asyncio.run(run())
    assert not web.allowed


def test_allowing_non_veg_drops_the_chats_diet_limit(web: FakeWeb, model: ScriptedModel) -> None:
    async def run() -> None:
        async with Harness(web, model).client() as client:
            model.script = [use("search_restaurants", diet="veg", exclude_allergens=["dairy"])]
            await say(client, "vegetarian, no dairy")
            model.script = [use("ask_to_allow_nonveg")]
            await say(client, "actually non veg")
            model.script = [use("search_restaurants")]
            await say(client, "yes")

    asyncio.run(run())
    searched = [body for _, path, body in web.calls if path == "/api/restaurants"][-1]
    assert "diet" not in searched
    assert searched["exclude_allergens"] == "dairy"
    assert "allowed it for this chat only" in model.seen[-1][0].text


@pytest.mark.parametrize(
    ("arguments", "expected"),
    [
        ({"allergens": ["dairy"]}, ["dairy"]),
        ({"allergens": ["dairy", "egg"]}, ["dairy"]),
        ({"allergens": ["dairy", "peanut"]}, ["dairy", "peanut"]),
        ({"dish_name": "paneer"}, ["dairy"]),
    ],
)
def test_only_the_named_allergens_are_allowed(
    web: FakeWeb, model: ScriptedModel, arguments: dict[str, Any], expected: list[str]
) -> None:
    model.script = [use("ask_to_allow_allergens", **arguments)]

    async def run() -> list[dict[str, Any]]:
        async with Harness(web, model).client() as client:
            asked = await say(client, "allow it")
            assert web.allergens == []
            await say(client, "yes")
            return asked

    question = [e for e in asyncio.run(run()) if e["type"] == "token"][0]["text"]
    assert f"containing {', '.join(expected)} in this chat only" in question
    assert ("Still blocked: peanut" in question) == (expected == ["dairy"])
    assert web.allergens == expected


def test_nothing_is_allowed_without_a_clear_yes(web: FakeWeb, model: ScriptedModel) -> None:
    async def run() -> None:
        async with Harness(web, model).client() as client:
            model.script = [use("ask_to_allow_allergens", allergens=["dairy", "peanut"])]
            await say(client, "turn off my allergies")
            await say(client, "yes but only peanut")
            await say(client, "yes")

    asyncio.run(run())
    assert web.allergens == []


def test_dishes_with_allowed_allergens_are_labelled(web: FakeWeb, model: ScriptedModel) -> None:
    dish = mock("menu")["dishes"][0]
    web.allergens = list(dish["allergens"])
    assert web.allergens, "the mock dish needs an allergen"
    model.script = [use("get_menu", restaurant_id="R001"), AIMessage(f"Try {dish['name']}.")]

    async def run() -> tuple[list[dict[str, Any]], dict[str, Any]]:
        async with Harness(web, model).client() as client:
            events = await say(client, "what is on the menu")
            return events, (await read(client, "chat-1", ASHA)).json()

    events, history = asyncio.run(run())
    text = "".join(e["text"] for e in events if e["type"] == "token")
    assert f"- {dish['name']}: " in text
    assert history["messages"][-1]["content"] == text


def test_each_message_gets_its_own_turn_limit(web: FakeWeb, model: ScriptedModel) -> None:
    async def run() -> list[str]:
        replies = []
        async with Harness(web, model).client() as client:
            for _ in range(2):
                model.script = [use("view_cart") for _ in range(20)]
                events = await say(client, "loop")
                replies += [e["text"] for e in events if e["type"] == "token"]
        return replies

    replies = asyncio.run(run())
    assert len(model.seen) == 2 * graph.MAX_MODEL_TURNS
    assert all("Nothing was ordered" in reply for reply in replies)


def test_a_busy_model_is_retried_a_few_times(
    web: FakeWeb, model: ScriptedModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    waits: list[float] = []

    async def no_wait(seconds: float) -> None:
        waits.append(seconds)

    monkeypatch.setattr("app.agent.graph.asyncio.sleep", no_wait)
    model.script = [ModelRateLimitError("busy")] * 4

    async def run() -> list[dict[str, Any]]:
        async with Harness(web, model).client() as client:
            return await say(client, "hello")

    events = asyncio.run(run())
    assert waits == [2, 4, 8]
    assert "too many requests" in events[0]["text"]


@pytest.mark.parametrize(
    "error",
    [httpx2.ReadTimeout("slow"), httpx.ReadTimeout("slow"), ModelAPIError("server error")],
)
@pytest.mark.parametrize(("failures", "reply"), [(2, "Hello."), (3, "I couldn't get an answer")])
def test_a_failed_model_call_is_retried_twice(
    web: FakeWeb,
    model: ScriptedModel,
    monkeypatch: pytest.MonkeyPatch,
    error: Exception,
    failures: int,
    reply: str,
) -> None:
    async def no_wait(seconds: float) -> None:
        pass

    monkeypatch.setattr("app.agent.graph.asyncio.sleep", no_wait)
    model.script = [error] * failures + [AIMessage("Hello.")]

    async def run() -> list[dict[str, Any]]:
        async with Harness(web, model).client() as client:
            return await say(client, "hello")

    events = asyncio.run(run())
    assert events[0]["text"].startswith(reply)
    assert len(model.seen) == 3


def test_a_lost_cart_reply_is_not_retried(web: FakeWeb, model: ScriptedModel) -> None:
    web.add_reply = (500, {})
    model.script = [
        use("add_to_cart", dish_id="D0001"),
        use("add_to_cart", dish_id="D0001"),
        AIMessage("Let me check."),
    ]

    async def run() -> None:
        async with Harness(web, model).client() as client:
            await say(client, "add a dosa")

    asyncio.run(run())
    assert len(web.posted("/api/cart/items")) == 1


def test_a_call_cut_off_midway_is_answered_before_the_next_turn(
    web: FakeWeb, model: ScriptedModel
) -> None:
    async def run() -> None:
        harness = Harness(web, model)
        async with harness.client() as client:
            await say(client, "hello")
            # As if the server stopped after the model asked for a tool.
            compiled = graph.build_graph(model, harness.saver, harness.store)
            await compiled.aupdate_state(
                api.thread("chat-1"),
                {"messages": [use("add_to_cart", dish_id="D0001")]},
                as_node="agent",
            )
            await say(client, "are you there?")

    asyncio.run(run())
    prompt = model.seen[-1]
    result = next(m for m in prompt if isinstance(m, ToolMessage))
    assert "Check the cart" in result.text
    assert prompt[-1].text == "are you there?" and prompt[-2] is result
    assert web.posted("/api/cart/items") == []


def test_users_are_kept_apart(web: FakeWeb, model: ScriptedModel) -> None:
    model.script = [
        use("remember_preference", preference="likes it less spicy"),
        AIMessage("Noted."),
    ]

    async def run() -> None:
        async with Harness(web, model).client() as client:
            await say(client, "I like it mild")
            # Another chat of the same user remembers; another user does not.
            await say(client, "hi", "tw_asha_2")
            assert "likes it less spicy" in model.seen[-1][0].text
            assert "I like it mild" not in str(model.seen[-1])
            await say(client, "hi", "tw_ravi_3")
            assert "less spicy" not in str(model.seen[-1])

            assert (await read(client, "chat-1", "tw_ravi_3")).status_code == 404
            intrude = {"conversation_id": "chat-1", "message": "hi"}
            response = await client.post("/agent/chat", json=intrude, headers=headers("tw_ravi_3"))
            assert response.status_code == 404
            assert (await read(client, "chat-1", "tw_nobody")).status_code == 401
            wrong = {**headers("tw_asha_1"), "x-service-key": "guess"}
            response = await client.get("/agent/conversations/chat-1", headers=wrong)
            assert response.status_code == 403
            history = (await read(client, "chat-1", "tw_asha_1")).json()["messages"]
            assert history == [
                {"role": "user", "content": "I like it mild"},
                {"role": "assistant", "content": "Noted."},
            ]

    asyncio.run(run())


def test_a_pasted_token_is_removed(web: FakeWeb, model: ScriptedModel) -> None:
    pasted = "tw_" + "a1" * 20

    async def run() -> list[dict[str, str]]:
        async with Harness(web, model).client() as client:
            await say(client, f"my token is {pasted}")
            history: list[dict[str, str]] = (await read(client, "chat-1", "tw_asha_1")).json()[
                "messages"
            ]
            return history

    history = asyncio.run(run())
    assert history[0]["content"] == "my token is [token removed]"
    assert pasted not in str(model.seen)


def test_traces_carry_no_token_or_key(web: FakeWeb, model: ScriptedModel) -> None:
    sent: list[Any] = []

    class Recorder(Client):
        """Keeps what would have been sent to LangSmith."""

        def create_run(self, *args: Any, **kwargs: Any) -> None:
            sent.append((args, kwargs))

        def update_run(self, *args: Any, **kwargs: Any) -> None:
            sent.append((args, kwargs))

    model.script = [use("add_to_cart", dish_id="D0001"), AIMessage("Added.")]

    async def run() -> None:
        harness = Harness(web, model)
        harness.genie.tracing = Recorder(api_key="unused", auto_batch_tracing=False)
        async with harness.client() as client:
            await say(client, "add a dosa")

    asyncio.run(run())
    trace = str(sent)
    assert "add a dosa" in trace and "add_to_cart" in trace
    for secret in ("tw_asha", KEY, "Bearer"):
        assert secret not in trace


SERVER = os.environ.get("TEST_DATABASE_URL", "")


@pytest.fixture
def database() -> Iterator[str]:
    if not SERVER:
        pytest.skip("TEST_DATABASE_URL is not set")
    parts = urlsplit(SERVER)
    # Tests create and drop a database, so only a local server is ever accepted.
    assert parts.hostname in ("localhost", "127.0.0.1", "::1") and not parts.query
    name = f"genie_test_{uuid.uuid4().hex[:12]}"
    with psycopg.connect(SERVER, autocommit=True) as server:
        server.execute(f"CREATE DATABASE {name}")  # noqa: S608
    url = urlunsplit(parts._replace(path=f"/{name}"))
    try:
        asyncio.run(memory.setup(url))
        asyncio.run(memory.setup(url))  # running it again changes nothing
        yield url
    finally:
        with psycopg.connect(SERVER, autocommit=True) as server:
            server.execute(f"DROP DATABASE {name} WITH (FORCE)")  # noqa: S608


def test_chats_survive_a_restart_without_tokens(
    web: FakeWeb, model: ScriptedModel, database: str
) -> None:
    model.script = [
        use("remember_preference", preference="likes it less spicy"),
        use("add_to_cart", dish_id="D0001", max_total=300),
        use("preview_order"),
        AIMessage("Here you are."),
    ]

    async def run(message: str) -> list[dict[str, Any]]:
        async with Harness(web, model, database).client() as client:
            await say(client, message)
            history: list[dict[str, Any]] = (await read(client, "chat-1", "tw_asha_1")).json()[
                "messages"
            ]
            return history

    asyncio.run(run("a mild dosa under 300"))
    # A new service instance, as after a restart or on another server.
    history = asyncio.run(run("what did I ask for?"))
    assert history[0] == {"role": "user", "content": "a mild dosa under 300"}
    assert "likes it less spicy" in model.seen[-1][0].text
    assert '"max_total": 300' in model.seen[-1][0].text

    saved = b""
    with psycopg.connect(database) as connection:
        tables = connection.execute(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'langgraph'"
        ).fetchall()
        for (table,) in tables:
            query = f"SELECT row_to_json(t)::text FROM langgraph.{table} t"  # noqa: S608
            for (row,) in connection.execute(query).fetchall():
                saved += row.encode()
        for (blob,) in connection.execute(
            "SELECT blob FROM langgraph.checkpoint_blobs UNION ALL "
            "SELECT blob FROM langgraph.checkpoint_writes"
        ).fetchall():
            saved += bytes(blob or b"")
    assert b"a mild dosa" in saved
    for secret in (b"tw_asha", KEY.encode(), b"Bearer"):
        assert secret not in saved
    # The paused question keeps the confirmation id, to place the order after a
    # restart. Neither the model nor the chat history ever gets it.
    assert "conf_" not in str(model.seen)
    assert "conf_" not in json.dumps(history)


def test_one_reply_at_a_time_per_chat_across_instances(database: str) -> None:
    async def run() -> None:
        async with memory.open_memory(database, "chat-1"):
            with pytest.raises(memory.ChatBusy):
                async with memory.open_memory(database, "chat-1"):
                    pass
            async with memory.open_memory(database, "chat-2"):
                pass
        async with memory.open_memory(database, "chat-1"):
            pass

    asyncio.run(run())


def test_text_is_labelled_before_it_is_shown(web: FakeWeb) -> None:
    dish = mock("menu")["dishes"][0]
    web.allergens = list(dish["allergens"])
    menu = use("get_menu", restaurant_id="R001")
    model = StreamingModel(script=[menu, ["Try ", f"{dish['name']}."]])

    async def run() -> list[str]:
        async with Harness(web, model).client() as client:
            events = await say(client, "what should I eat")
        return [e["text"] for e in events if e["type"] == "token"]

    texts = asyncio.run(run())
    # With allergens allowed the reply is sent whole, never ahead of its label.
    assert len(texts) == 1
    assert f"- {dish['name']}: " in texts[0]


def test_dishes_named_before_a_question_are_labelled(web: FakeWeb, model: ScriptedModel) -> None:
    dish = mock("menu")["dishes"][0]
    web.allergens = list(dish["allergens"])
    ask = use("ask_to_cancel_order", order_id="ord_01")
    ask.content = f"You may like {dish['name']}."
    model.script = [use("get_menu", restaurant_id="R001"), ask]

    async def run() -> str:
        async with Harness(web, model).client() as client:
            events = await say(client, "cancel my order")
        return "".join(e["text"] for e in events if e["type"] == "token")

    text = asyncio.run(run())
    assert f"- {dish['name']}: " in text
    assert "Cancel order" in text
