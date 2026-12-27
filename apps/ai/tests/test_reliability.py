"""Simulated model and tool failures: no wrong or duplicate order, and no secret logged."""

import asyncio
import logging
from typing import Any

import httpx
import pytest
from langchain_core.exceptions import (
    ModelAPIError,
    ModelAuthenticationError,
    ModelRateLimitError,
)
from langchain_core.messages import AIMessage

from app.config import Settings
from app.main import genie_agent
from tests.test_agent import FakeWeb, Harness, ScriptedModel, say, use
from tests.test_mcp import call, client, failure, headers, web  # noqa: F401

BUSY = ModelRateLimitError("quota")
DOWN = ModelAPIError("server error")
REFUSED = ModelAuthenticationError("bad key")


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch: pytest.MonkeyPatch) -> None:
    async def none(seconds: float) -> None:
        pass

    monkeypatch.setattr("app.agent.graph.asyncio.sleep", none)


def ask(keys: list[list[Any]], backup: list[list[Any]]) -> tuple[str, list[int]]:
    """Send one message with a script for each key, of the model and then of its
    backup. Returns the reply and how often each key was asked."""
    models = [ScriptedModel(script=list(script)) for script in (*keys, *backup)]

    async def run() -> list[dict[str, Any]]:
        harness = Harness(FakeWeb(), models[0])
        harness.genie.spare_keys = models[1 : len(keys)]
        harness.genie.backups = models[len(keys) :]
        async with harness.client() as chat:
            return await say(chat, "hello")

    events = asyncio.run(run())
    reply = "".join(e["text"] for e in events if e["type"] == "token")
    return reply, [len(model.seen) for model in models]


def test_each_key_is_tried_in_turn_when_one_is_out_of_quota() -> None:
    reply, asked = ask([[BUSY], [BUSY], [BUSY], [AIMessage("From the fourth.")]], [])
    assert reply == "From the fourth."
    assert asked == [1, 1, 1, 1]


def test_the_backup_model_answers_when_every_key_is_out_of_quota() -> None:
    reply, asked = ask([[BUSY], [BUSY]], [[AIMessage("From the backup.")], []])
    assert reply == "From the backup."
    assert asked == [1, 1, 1, 0]


def test_a_model_that_is_down_goes_straight_to_the_backup() -> None:
    reply, asked = ask([[DOWN], []], [[AIMessage("From the backup.")]])
    assert reply == "From the backup."
    assert asked == [1, 0, 1]


def test_a_refused_key_is_skipped() -> None:
    reply, asked = ask([[REFUSED], [AIMessage("From the second.")]], [])
    assert reply == "From the second."
    assert asked == [1, 1]


def test_with_nothing_left_the_user_is_told_nothing_was_ordered() -> None:
    reply, asked = ask([[BUSY] * 4], [[BUSY] * 4])
    assert "too many requests" in reply and "Nothing was ordered" in reply
    assert asked == [4, 4]
    reply, _ = ask([[REFUSED]], [])
    assert "Nothing was ordered" in reply


def test_a_change_of_model_keeps_the_cart_change_single() -> None:
    web_app, main, backup = FakeWeb(), ScriptedModel(), ScriptedModel()
    main.script = [use("add_to_cart", dish_id="D0001"), BUSY]
    backup.script = [AIMessage("Added.")]

    async def run() -> None:
        harness = Harness(web_app, main)
        harness.genie.backups = [backup]
        async with harness.client() as chat:
            await say(chat, "add a dosa")

    asyncio.run(run())
    assert len(web_app.posted("/api/cart/items")) == 1


def test_keys_are_used_in_order_and_empty_ones_skipped() -> None:
    settings = Settings(_env_file=None, google_api_key="a", google_api_key_3="c")
    genie = genie_agent(settings, httpx.AsyncClient())
    models: list[Any] = [genie.model, *genie.spare_keys]
    assert [m.google_api_key.get_secret_value() for m in models] == ["a", "c"]
    backups: list[Any] = list(genie.backups)
    assert [m.model for m in backups] == [settings.genie_backup_model] * 2


def flaky(*replies: httpx.Response | Exception) -> Any:
    left = list(replies)

    def answer(_: httpx.Request) -> httpx.Response:
        reply = left.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    return answer


def sent(web: Any) -> list[httpx.Request]:  # noqa: F811
    """The requests of the tool itself, without the check of whose token it is."""
    return [r for r in web.requests if r.url.path != "/api/auth/me"]


NOT_FOUND = {"code": "not_found", "message": "No"}


@pytest.mark.parametrize("first", [httpx.ConnectError("down"), httpx.Response(503, json={})])
def test_a_failed_read_is_tried_once_more(client: Any, web: Any, first: Any) -> None:  # noqa: F811
    web.reply = flaky(first, httpx.Response(404, json=NOT_FOUND))
    assert failure(call(client, "track_order", {"order_id": "O1"}))["code"] == "not_found"
    assert len(sent(web)) == 2


@pytest.mark.parametrize(
    ("tool", "arguments"),
    [
        ("add_to_cart", {"dish_id": "D0001"}),
        ("place_order", {"confirmation_id": "conf_01"}),
        ("cancel_order", {"order_id": "O1"}),
    ],
)
def test_a_lost_reply_to_a_change_is_never_retried(
    client: Any,  # noqa: F811
    web: Any,  # noqa: F811
    tool: str,
    arguments: dict[str, Any],
) -> None:
    web.reply = flaky(httpx.ReadTimeout("lost"))
    assert failure(call(client, tool, arguments))["code"] == "internal_error"
    assert len(sent(web)) == 1


def test_the_tool_log_has_no_arguments_or_token(
    client: Any,  # noqa: F811
    web: Any,  # noqa: F811
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The service prints its own lines and does not pass them up, so catch them here.
    monkeypatch.setattr(logging.getLogger("app"), "propagate", True)
    caplog.set_level(logging.INFO, logger="app")
    web.reply = flaky(httpx.Response(404, json=NOT_FOUND))
    call(client, "track_order", {"order_id": "very-private-id"})
    assert "tool=track_order" in caplog.text and "outcome=not_found" in caplog.text
    token = headers()["Authorization"].split()[1]
    ours = "".join(r.getMessage() for r in caplog.records if r.name.startswith("app"))
    assert "very-private-id" not in ours and token not in ours
