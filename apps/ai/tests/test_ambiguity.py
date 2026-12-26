import asyncio
import json

from langchain_core.messages import AIMessage, AnyMessage, HumanMessage

from app.agent import ambiguity
from tests.test_agent import FakeWeb, Harness, ScriptedModel, say, use

DISH = {"name": "Rogan Josh", "price": 228}
TWINS = [DISH, DISH]


def test_only_the_users_own_distinguishing_words_pick_a_twin() -> None:
    said = ["do Rogan josh which is of 228", "Spice level 2, please", "you pick"]
    assert ambiguity.users_words_pick("spice level 2", TWINS, said)
    assert ambiguity.users_words_pick("You pick", TWINS, said)
    # Never said, or only the name and the price they share.
    assert not ambiguity.users_words_pick("the mild one", TWINS, said)
    assert not ambiguity.users_words_pick("of 228", TWINS, said)
    assert not ambiguity.users_words_pick("Rogan josh", TWINS, said)
    assert not ambiguity.users_words_pick("", TWINS, said)


def test_a_price_picks_between_twins_of_different_prices() -> None:
    twins = [DISH, {**DISH, "price": 343}]
    assert ambiguity.users_words_pick("of 228", twins, ["the one of 228"])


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


def test_an_unchosen_twin_is_not_added_until_the_user_picks() -> None:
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

            picked = use("add_to_cart", dish_id="D9999", picked_because="the hotter one")
            model.script = [picked, AIMessage("Added.")]
            await say(client, "the hotter one")

    asyncio.run(run())
    [sent] = web.posted("/api/cart/items")
    assert sent["dish_id"] == "D9999"
    # Genie's own argument never reaches the public tools.
    assert "picked_because" not in json.dumps(sent)
