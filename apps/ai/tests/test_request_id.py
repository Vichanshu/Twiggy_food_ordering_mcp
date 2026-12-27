"""A request keeps one id through this service and on to the web app."""

import asyncio

from langchain_core.messages import AIMessage

from app import request_id
from tests.test_agent import ASHA, FakeWeb, Harness, ScriptedModel, headers, use


def test_the_id_is_echoed_and_forwarded_to_the_web_app() -> None:
    web, model = FakeWeb(), ScriptedModel()
    # A tool call, so the id has to survive the agent's own MCP request.
    model.script = [use("search_restaurants", query="dosa"), AIMessage("Here.")]
    seen: list[tuple[str, str]] = []

    def record(request):  # type: ignore[no-untyped-def]
        seen.append((request.url.path, request.headers.get("x-request-id", "")))
        return web(request)

    async def run() -> None:
        harness = Harness(record, model)  # type: ignore[arg-type]
        # The service uses one web client; the harness gives the agent its own.
        harness.genie.web.event_hooks = {"request": [request_id.forward]}
        async with harness.client() as client:
            reply = await client.post(
                "/agent/chat",
                headers={**headers(ASHA), "x-request-id": "trace-12345678"},
                json={"conversation_id": "chat-1", "message": "hello"},
            )
            assert reply.status_code == 200
            assert reply.headers["x-request-id"] == "trace-12345678"
            unsafe = await client.get("/health", headers={"x-request-id": "a b"})
            assert unsafe.headers["x-request-id"] != "a b"

    asyncio.run(run())
    assert any(path == "/api/restaurants" for path, _ in seen)
    assert {given for _, given in seen} == {"trace-12345678"}
