import asyncio

from langchain_core.messages import AIMessage, AnyMessage, HumanMessage

from app.agent import ambiguity
from tests.test_agent import FakeWeb, Harness, ScriptedModel, say, use


def changes(said: str) -> set[str]:
    cart = [
        {"dish_id": "D1", "name": "Jeera Rice (Large)"},
        {"dish_id": "D2", "name": "Rogan Josh"},
    ]
    calls = [
        {"name": "add_to_cart", "args": {"dish_id": item["dish_id"]}, "id": item["dish_id"]}
        for item in cart
    ]
    messages: list[AnyMessage] = [HumanMessage(said), AIMessage("", tool_calls=calls)]
    return ambiguity.unclear_quantity_changes(messages, {"cart": {"items": cart}})


def test_changing_two_cart_lines_needs_the_user_to_mean_both() -> None:
    assert changes("Make it two.") == {"D1", "D2"}
    assert changes("Make both two.") == set()
    assert changes("Two of the rice and two of the rogan josh") == set()
    assert changes("yes") == set()


def test_a_dish_with_namesakes_is_held_back_only_once() -> None:
    web, model = FakeWeb(), ScriptedModel()
    first = web.menu["dishes"][0]
    twin = {**first, "id": "D9999", "spice_level": first["spice_level"] + 1}
    web.menu = {**web.menu, "dishes": [first, twin]}

    async def run() -> None:
        async with Harness(web, model).client() as client:
            menu = use("get_menu", restaurant_id="R001")
            add = use("add_to_cart", dish_id=first["id"])
            model.script = [menu, add, AIMessage("Which one?")]
            events = await say(client, f"add the {first['name']}")
            assert not web.posted("/api/cart/items")
            assert any(e["type"] == "tool_result" and not e["ok"] for e in events)
            reply = "".join(e["text"] for e in events if e["type"] == "token")
            assert f"{first['name']} is not in your cart yet." in reply

            # The other twin was listed too, so the user's answer goes straight in.
            model.script = [use("add_to_cart", dish_id="D9999"), AIMessage("Added.")]
            events = await say(client, "the hotter one")
            assert "not in your cart" not in "".join(e.get("text", "") for e in events)

    asyncio.run(run())
    [sent] = web.posted("/api/cart/items")
    assert sent["dish_id"] == "D9999"
