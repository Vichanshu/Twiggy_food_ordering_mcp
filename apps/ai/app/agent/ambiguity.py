"""Checks made before the cart changes, for choices the user has not made.

Both work from the menu and the cart, not from lists of request phrases. A
refused call changes nothing; the model is told what is unclear and asks.
"""

import json
import re
from collections.abc import Iterator
from typing import Any

from langchain_core.messages import AIMessage, AnyMessage, HumanMessage, ToolMessage
from langchain_core.tools import BaseTool

from app.agent import tools as rules

PICKED_BECAUSE = {
    "type": "string",
    "description": (
        "Only when several dishes share this name: the user's exact words that pick this one, "
        "or that told you to choose. Quote only those words, without the dish name or a price "
        "they all have. Never passed on."
    ),
}
# A change to several dishes is meant when the user says so or names each of them.
SAYS_ALL = re.compile(r"\b(both|all|each|every|everything)\b", re.IGNORECASE)


def words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def dishes_in(value: Any) -> Iterator[dict[str, Any]]:
    """Every dish anywhere inside a search or menu result."""
    if isinstance(value, list):
        for item in value:
            yield from dishes_in(item)
    elif isinstance(value, dict):
        if "restaurant_id" in value and "name" in value:
            yield value
        for item in value.values():
            yield from dishes_in(item)


def seen_dish(messages: list[AnyMessage], dish_id: str) -> dict[str, Any] | None:
    for message in messages:
        if isinstance(message, ToolMessage) and str(message.text).startswith("{"):
            for dish in dishes_in(json.loads(str(message.text))):
                if dish.get("id") == dish_id:
                    return dish
    return None


def users_words_pick(quote: str, twins: list[dict[str, Any]], said: list[str]) -> bool:
    """The quote is something the user really said, and it could tell the twins apart."""
    quoted = words(quote)
    if not quoted:
        return False
    phrase = f" {' '.join(quoted)} "
    if not any(phrase in f" {' '.join(words(text))} " for text in said):
        return False
    useless = set(words(twins[0]["name"]))
    prices = {dish["price"] for dish in twins}
    if len(prices) == 1:
        useless.add(str(prices.pop()))
    return not useless.intersection(quoted)


async def unchosen_twin(
    arguments: dict[str, Any],
    quote: str,
    messages: list[AnyMessage],
    facts: dict[str, Any],
    get_menu: BaseTool,
) -> dict[str, Any] | None:
    """Refuse a new dish when its restaurant has another of the same name and
    nothing the user said picks between them."""
    dish_id = str(arguments.get("dish_id", ""))
    if any(item["dish_id"] == dish_id for item in facts["cart"].get("items", [])):
        return None
    dish = seen_dish(messages, dish_id)
    if dish is None:
        return None
    limits: dict[str, Any] = {
        k: arguments[k] for k in ("diet", "exclude_allergens") if k in arguments
    }
    menu, ok = await rules.call_tool(get_menu, {"restaurant_id": dish["restaurant_id"], **limits})
    twins = [d for d in menu["dishes"] if d["name"] == dish["name"]] if ok else []
    said = [str(m.text) for m in messages if isinstance(m, HumanMessage)]
    said += facts.get("remembered preferences", [])
    if len(twins) < 2 or users_words_pick(quote, twins, said):
        return None
    shown = ("id", "price", "spice_level", "rating", "eta_minutes")
    return {
        "code": "ambiguous_dish",
        "message": f"Not added: more than one dish is called {dish['name']}",
        "options": [{field: twin[field] for field in shown} for twin in twins],
        "next": (
            "If the user's words or preferences pick one, or they told you to choose, call "
            "add_to_cart for it with picked_because. Otherwise say how they differ and ask."
        ),
    }


def unclear_quantity_changes(messages: list[AnyMessage], facts: dict[str, Any]) -> set[str]:
    """The dishes of a change to several cart lines that the user did not clearly
    ask for, such as "make it two" with two dishes in the cart."""
    spoke = max(i for i, m in enumerate(messages) if isinstance(m, HumanMessage))
    in_cart = {item["dish_id"]: item["name"] for item in facts["cart"].get("items", [])}
    changed = {
        str(call["args"].get("dish_id"))
        for message in messages[spoke:]
        if isinstance(message, AIMessage)
        for call in message.tool_calls
        if call["name"] == "add_to_cart" and not call["args"].get("reset")
    } & in_cart.keys()
    said = str(messages[spoke].text)
    if len(changed) < 2 or SAYS_ALL.search(said) or rules.is_clear_yes(said):
        return set()
    # The name without its size, such as "(Large)", which two dishes often share.
    named = (set(words(in_cart[dish_id].split("(")[0])) for dish_id in changed)
    if all(name.intersection(words(said)) for name in named):
        return set()
    return changed
