"""Consent, confirmation, placement and cancellation, with a scripted model."""

import asyncio
import json
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest
from langchain_core.messages import AIMessage

from app.agent import ambiguity, ordering, tools
from tests.test_agent import (
    ASHA,
    TOKENS,
    FakeWeb,
    Harness,
    ScriptedModel,
    database,
    headers,
    model,
    say,
    use,
    web,
)
from tests.test_mcp import mock

__all__ = ["database", "model", "web"]

PLACED = ["preview", "open confirmation", "approve", "place"]


async def press(
    client: httpx.AsyncClient, action: str, question_id: str = "question_01", token: str = ASHA
) -> list[dict[str, Any]]:
    body = {"conversation_id": TOKENS[token][1], "action": action, "question_id": question_id}
    response = await client.post("/agent/chat", json=body, headers=headers(token))
    assert response.status_code == 200, response.text
    return [json.loads(line[6:]) for line in response.text.splitlines() if line]


def reply_text(events: list[dict[str, Any]]) -> str:
    return " ".join(e["text"] for e in events if e["type"] == "token")


def with_chat(
    web: FakeWeb,
    model: ScriptedModel,
    steps: Callable[[httpx.AsyncClient], Awaitable[Any]],
    memory_url: str = "",
) -> Any:
    async def run() -> Any:
        async with Harness(web, model, memory_url).client() as client:
            return await steps(client)

    return asyncio.run(run())


async def preview(client: httpx.AsyncClient, model: ScriptedModel) -> list[dict[str, Any]]:
    model.script = [use("preview_order")]
    return await say(client, "order it")


@pytest.mark.parametrize("answer", ["yes", "Yes, place the order!", "confirm"])
def test_a_clear_yes_places_the_order_once(web: FakeWeb, model: ScriptedModel, answer: str) -> None:
    async def steps(client: httpx.AsyncClient) -> Any:
        asked = await preview(client, model)
        assert web.steps == ["preview", "open confirmation"]
        placed = await say(client, answer)
        await say(client, "yes")
        return asked, placed

    asked, placed = with_chat(web, model, steps)
    gate = next(e for e in asked if e["type"] == "confirmation_required")
    assert gate["question_id"] == "question_01"
    assert "confirmation_id" not in json.dumps(asked)
    assert "Total: ₹915" in reply_text(asked)
    assert "⚠ The total is above your usual budget" in reply_text(asked)
    assert [e["type"] for e in placed if e["type"] == "order_placed"] == ["order_placed"]
    assert web.steps == PLACED
    assert "conf_01" not in str(model.seen)


@pytest.mark.parametrize(
    "answer", ["yes but make it two", "ok", "yes, and add a lassi", "what is in my cart?"]
)
def test_anything_else_places_nothing_and_is_answered(
    web: FakeWeb, model: ScriptedModel, answer: str
) -> None:
    async def steps(client: httpx.AsyncClient) -> Any:
        await preview(client, model)
        model.script = [AIMessage("Sure.")]
        answered = await say(client, answer)
        await say(client, "yes")
        return answered

    assert reply_text(with_chat(web, model, steps)) == "Sure."
    assert web.steps == ["preview", "open confirmation", "close"]


@pytest.mark.parametrize("by_button", [True, False])
def test_no_keeps_the_cart(web: FakeWeb, model: ScriptedModel, by_button: bool) -> None:
    async def steps(client: httpx.AsyncClient) -> Any:
        await preview(client, model)
        return await (press(client, "reject") if by_button else say(client, "no"))

    assert "your cart is unchanged" in reply_text(with_chat(web, model, steps))
    assert web.steps == ["preview", "open confirmation", "close"]


def test_consent_alone_places_nothing(web: FakeWeb, model: ScriptedModel) -> None:
    web.previews = [mock("preview-consent"), mock("preview-ready")]

    async def steps(client: httpx.AsyncClient) -> Any:
        asked = await preview(client, model)
        agreed = await press(client, "consent")
        assert web.steps == ["preview", "open consent", "consent", "preview", "open confirmation"]
        await press(client, "confirm")
        return asked, agreed

    asked, agreed = with_chat(web, model, steps)
    assert any(e["type"] == "consent_required" for e in asked)
    assert any(e["type"] == "confirmation_required" for e in agreed)
    assert web.steps[-2:] == ["approve", "place"]


@pytest.mark.parametrize(
    ("action", "question_id"), [("confirm", "question_old"), ("consent", "question_01")]
)
def test_a_stale_or_wrong_button_leaves_the_question_open(
    web: FakeWeb, model: ScriptedModel, action: str, question_id: str
) -> None:
    async def steps(client: httpx.AsyncClient) -> Any:
        await preview(client, model)
        refused = await press(client, action, question_id)
        assert "approve" not in web.steps
        await press(client, "confirm")
        again = await press(client, "confirm")
        return refused, again

    for events in with_chat(web, model, steps):
        assert events[0]["error"]["code"] == "question_invalid"
        assert events[-1]["type"] == "done"
    assert web.steps.count("place") == 1


def test_another_chat_cannot_approve(web: FakeWeb, model: ScriptedModel) -> None:
    async def steps(client: httpx.AsyncClient) -> Any:
        await preview(client, model)
        await say(client, "yes", "tw_asha_2")
        return await press(client, "confirm", token="tw_asha_2")

    events = with_chat(web, model, steps)
    assert events[0]["error"]["code"] == "question_invalid"
    assert "approve" not in web.steps and "place" not in web.steps


def test_an_expired_preview_places_nothing(web: FakeWeb, model: ScriptedModel) -> None:
    web.approve_reply = (409, {"code": "confirmation_expired", "message": "Preview it again."})

    async def steps(client: httpx.AsyncClient) -> Any:
        await preview(client, model)
        return await say(client, "yes")

    assert "Preview it again. Nothing was ordered" in reply_text(with_chat(web, model, steps))
    assert "place" not in web.steps


@pytest.mark.parametrize(
    ("status", "code", "said"),
    [
        (500, "internal_error", "I don't know whether the order was placed"),
        (409, "cart_changed", "Nothing was ordered"),
        (409, "confirmation_used", "already placed"),
    ],
)
def test_a_failure_after_approval_is_not_retried(
    web: FakeWeb, model: ScriptedModel, status: int, code: str, said: str
) -> None:
    web.place_reply = (status, {"code": code, "message": "The cart changed."})

    async def steps(client: httpx.AsyncClient) -> Any:
        await preview(client, model)
        failed = await say(client, "yes")
        await say(client, "yes")
        return failed

    assert said in reply_text(with_chat(web, model, steps))
    assert web.steps.count("approve") == 1
    assert web.steps.count("place") == 1


def test_an_order_is_cancelled_only_after_a_yes(web: FakeWeb, model: ScriptedModel) -> None:
    async def steps(client: httpx.AsyncClient) -> Any:
        model.script = [use("ask_to_cancel_order", order_id="ord_01")]
        asked = await say(client, "cancel my order")
        button = await press(client, "confirm")
        kept = await say(client, "no")
        assert "cancel" not in web.steps
        model.script = [use("ask_to_cancel_order", order_id="ord_01")]
        await say(client, "cancel it after all")
        return asked, button, kept, await say(client, "yes cancel it")

    asked, button, kept, done = with_chat(web, model, steps)
    assert "Cancel order ord_01" in reply_text(asked)
    assert button[0]["error"]["code"] == "question_invalid"
    assert "your order stays" in reply_text(kept)
    assert "is cancelled" in reply_text(done)
    assert web.steps == ["cancel"]


def test_a_delivered_order_is_not_offered_for_cancelling(
    web: FakeWeb, model: ScriptedModel
) -> None:
    web.order_status = "DELIVERED"
    model.script = [use("ask_to_cancel_order", order_id="ord_01"), AIMessage("Too late.")]

    async def steps(client: httpx.AsyncClient) -> Any:
        await say(client, "cancel it")
        await say(client, "yes")

    with_chat(web, model, steps)
    assert "cancel" not in web.steps


def test_a_waiting_question_survives_a_restart_and_is_answered_once(
    web: FakeWeb, model: ScriptedModel, database: str
) -> None:
    async def ask(client: httpx.AsyncClient) -> None:
        await preview(client, model)

    async def answer_twice_at_once(client: httpx.AsyncClient) -> list[int]:
        body = {"conversation_id": "chat-1", "message": "yes"}
        both = await asyncio.gather(
            *(client.post("/agent/chat", json=body, headers=headers(ASHA)) for _ in range(2))
        )
        await say(client, "yes")
        return sorted(response.status_code for response in both)

    with_chat(web, model, ask, database)
    # A new service, as after a restart: only the database carries the question.
    statuses = with_chat(web, model, answer_twice_at_once, database)

    assert statuses in ([200, 200], [200, 429])
    assert web.steps.count("approve") == 1
    assert web.steps.count("place") == 1


@pytest.mark.parametrize("answer", ["yes 2", "yes नहीं", "yes 👎", "yes?", "yes - not"])
def test_extra_text_is_never_read_as_yes(web: FakeWeb, model: ScriptedModel, answer: str) -> None:
    async def steps(client: httpx.AsyncClient) -> Any:
        await preview(client, model)
        await say(client, answer)

    with_chat(web, model, steps)
    assert "approve" not in web.steps


def test_a_yes_sent_before_the_question_opened_does_not_answer_it(
    web: FakeWeb, model: ScriptedModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = [100.0]
    monkeypatch.setattr("app.agent.ordering.now", lambda: clock[0])

    async def steps(client: httpx.AsyncClient) -> Any:
        await preview(client, model)
        clock[0] = 99.0
        early = await say(client, "yes")
        assert "approve" not in web.steps
        clock[0] = 101.0
        await say(client, "yes")
        return early

    assert with_chat(web, model, steps)[0]["error"]["code"] == "question_invalid"
    assert web.steps == PLACED


def test_a_typed_yes_naming_another_question_is_refused(web: FakeWeb, model: ScriptedModel) -> None:
    async def typed(client: httpx.AsyncClient, question_id: str) -> str:
        body = {"conversation_id": "chat-1", "message": "yes", "question_id": question_id}
        response = await client.post("/agent/chat", json=body, headers=headers(ASHA))
        return response.text

    async def steps(client: httpx.AsyncClient) -> Any:
        await preview(client, model)
        assert "question_invalid" in await typed(client, "question_old")
        assert "approve" not in web.steps
        await typed(client, "question_01")

    with_chat(web, model, steps)
    assert web.steps == PLACED


def test_a_question_left_open_by_a_lost_reply_is_closed(web: FakeWeb, model: ScriptedModel) -> None:
    web.open_reply = (500, {"code": "internal_error", "message": "Twiggy did not answer."})
    web.close_status = 500

    async def steps(client: httpx.AsyncClient) -> Any:
        await preview(client, model)
        await say(client, "hello")

    with_chat(web, model, steps)
    assert web.steps == ["preview", "open confirmation", "close", "close"]


def test_a_failed_close_is_tried_again(web: FakeWeb, model: ScriptedModel) -> None:
    web.close_status = 500

    async def steps(client: httpx.AsyncClient) -> Any:
        await preview(client, model)
        await say(client, "no")
        await say(client, "hello")
        await say(client, "hello again")

    with_chat(web, model, steps)
    assert web.steps == ["preview", "open confirmation", "close", "close"]


@pytest.mark.parametrize(
    ("status_after", "said"),
    [("CANCELLED", "is cancelled"), ("PREPARING", "was not cancelled")],
)
def test_a_refused_cancellation_reports_the_real_status(
    web: FakeWeb, model: ScriptedModel, status_after: str, said: str
) -> None:
    web.cancel_reply = (409, {"code": "cancel_not_allowed", "message": "Too late."})

    async def steps(client: httpx.AsyncClient) -> Any:
        model.script = [use("ask_to_cancel_order", order_id="ord_01")]
        await say(client, "cancel it")
        web.order_status = status_after
        return await say(client, "yes")

    assert said in reply_text(with_chat(web, model, steps))


@pytest.mark.parametrize(
    ("said", "decision"),
    [
        ("Haan", "yes"),
        ("haan, order kar do!", "yes"),
        ("Haa, order kar do.", "yes"),
        ("Haa, order kaadu.", "other"),
        ("Haan, confirm karo.", "yes"),
        ("haan, place the order", "yes"),
        ("haan, confirm mat karo", "other"),
        ("nahi", "no"),
        ("rehne do", "no"),
        ("haan, lekin do kar do", "other"),
        ("haan par ek aur", "other"),
        ("order mat karo", "other"),
    ],
)
def test_only_a_whole_hinglish_yes_or_no_is_read(said: str, decision: str) -> None:
    assert ordering.decide("confirmation", {"message": said}) == decision


@pytest.mark.parametrize(
    ("said", "allows"),
    [("haan", True), ("haan kar do", True), ("haan lekin sirf paneer", False), ("nahi", False)],
)
def test_hinglish_permission_needs_a_clear_yes(said: str, allows: bool) -> None:
    assert tools.is_clear_yes(said) is allows


def test_hinglish_new_order_and_both() -> None:
    assert tools.asks_for_new_order("naya order shuru karo")
    assert not tools.asks_for_new_order("cart khali mat karo")
    assert ambiguity.SAYS_ALL.search("dono ko do kar do")
