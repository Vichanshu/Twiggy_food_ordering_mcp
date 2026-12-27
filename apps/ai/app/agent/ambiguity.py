"""Checks made before the cart changes, for choices the user has not made.

Both work from the menu and the cart, not from lists of request phrases. A
refused call changes nothing; the model is told what is unclear.
"""

import json
import re
from collections.abc import Iterator
from typing import Any

from langchain_core.messages import AIMessage, AnyMessage, HumanMessage, ToolMessage
from langchain_core.tools import BaseTool

from app.agent import tools as rules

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


def listed_before(messages: list[AnyMessage], dish_id: str) -> bool:
    """The model was already shown this dish beside its namesakes."""
    for message in messages:
        if isinstance(message, ToolMessage) and str(message.text).startswith("{"):
            reply = json.loads(str(message.text))
            if reply.get("code") == "same_name_dishes":
                if any(option["id"] == dish_id for option in reply["options"]):
                    return True
    return False


async def same_name_dishes(
    arguments: dict[str, Any],
    messages: list[AnyMessage],
    facts: dict[str, Any],
    get_menu: BaseTool,
) -> dict[str, Any] | None:
    """Hold back a new dish once when its restaurant has others of the same name,
    which a search does not always show. The model then decides whether the chat
    already settles which one, so the same call goes through the next time."""
    dish_id = str(arguments.get("dish_id", ""))
    if any(item["dish_id"] == dish_id for item in facts["cart"].get("items", [])):
        return None
    dish = seen_dish(messages, dish_id)
    if dish is None or listed_before(messages, dish_id):
        return None
    limits: dict[str, Any] = {
        k: arguments[k] for k in ("diet", "exclude_allergens") if k in arguments
    }
    menu, ok = await rules.call_tool(get_menu, {"restaurant_id": dish["restaurant_id"], **limits})
    twins = [d for d in menu["dishes"] if d["name"] == dish["name"]] if ok else []
    if len(twins) < 2:
        return None
    shown = ("id", "price", "spice_level", "rating", "eta_minutes")
    return {
        "code": "same_name_dishes",
        "message": f"Not added yet: {len(twins)} dishes are called {dish['name']}",
        "dish": dish["name"],
        "options": [{field: twin[field] for field in shown} for twin in twins],
        "next": (
            "The cart is unchanged. If one of these fits what the user said or prefers better "
            "than the others, or the user left the choice to you, call add_to_cart for it "
            "now, before you reply. Only if nothing tells them apart, say how they differ "
            "and ask. Never say a dish was added unless add_to_cart succeeded."
        ),
    }


def not_added_note(messages: list[AnyMessage]) -> str:
    """Added to the reply when a held dish was never added, whatever the model says."""
    spoke = max(i for i, m in enumerate(messages) if isinstance(m, HumanMessage))
    held: dict[str, set[str]] = {}
    added: set[str] = set()
    for message in messages[spoke:]:
        if not isinstance(message, ToolMessage) or not str(message.text).startswith("{"):
            continue
        reply = json.loads(str(message.text))
        if reply.get("code") == "same_name_dishes":
            held[reply["dish"]] = {option["id"] for option in reply["options"]}
        elif message.name == "add_to_cart" and message.status == "success":
            added |= {item["dish_id"] for item in reply.get("items", [])}
    return "".join(
        f"\n\n\u26a0 {name} is not in your cart yet."
        for name, ids in held.items()
        if not ids & added
    )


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
