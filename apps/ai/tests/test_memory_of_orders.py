"""The usual order, worked out from history, and remembered preferences."""

import asyncio
import json
from typing import Any

from langchain_core.messages import AIMessage

from app.agent import tools
from tests.test_agent import FakeWeb, Harness, ScriptedModel, say, use


def order(*dishes: tuple[str, int], status: str = "DELIVERED", at: str = "R1") -> dict[str, Any]:
    return {
        "status": status,
        "restaurant": {"id": at, "name": at},
        "items": [{"dish_id": d, "name": d, "quantity": q, "price": 1} for d, q in dishes],
    }


def usual(*orders: dict[str, Any]) -> list[tuple[str, int]]:
    found = tools.usual_order(list(orders))
    return [(item["dish_id"], item["quantity"]) for item in found["items"]] if found else []


def test_the_usual_is_the_order_placed_most_often() -> None:
    dosa, rice = order(("D1", 1)), order(("D2", 2))
    assert usual(rice, dosa, dosa) == [("D1", 1)]
    # The order of the lines does not matter, but the quantities do.
    both = order(("D1", 1), ("D2", 1))
    assert usual(dosa, both, order(("D2", 1), ("D1", 1))) == [("D1", 1), ("D2", 1)]
    assert usual(rice, dosa, order(("D2", 1)), dosa) == [("D1", 1)]


def test_a_tie_goes_to_the_latest_and_cancelled_orders_do_not_count() -> None:
    dosa, rice = order(("D1", 1)), order(("D2", 2))
    assert usual(rice, dosa) == [("D2", 2)]
    cancelled = order(("D3", 1), status="CANCELLED")
    assert usual(cancelled, cancelled, dosa) == [("D1", 1)]
    assert usual(cancelled) == []
    assert usual() == []


def facts(model: ScriptedModel) -> dict[str, Any]:
    """What the model was told on its latest turn."""
    text = next(m.text for m in model.seen[-1] if "usual order" in str(m.text))
    return dict(json.loads(str(text)[str(text).index("{") :]))


def test_the_model_is_told_the_usual_and_the_newest_preference_first() -> None:
    web, model = FakeWeb(), ScriptedModel()

    async def run() -> None:
        async with Harness(web, model).client() as client:
            for taste in ("likes it spicy", "likes it less spicy"):
                model.script = [
                    use("remember_preference", preference=taste),
                    AIMessage("Noted."),
                ]
                await say(client, f"remember that she {taste}")
            await say(client, "order my usual")

    asyncio.run(run())
    told = facts(model)
    assert told["remembered preferences"] == ["likes it less spicy", "likes it spicy"]
    assert told["usual order"]["items"]
    # The profile is stated beside them, and the prompt says it wins.
    assert "profile (authoritative)" in told
    assert "always override anything remembered" in str(model.seen[-1][0].text)
