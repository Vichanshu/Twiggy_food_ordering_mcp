"""The MCP tools the Genie model may use, and the rules code applies to every call.

The model proposes a call; this module decides what is actually sent.
"""

import asyncio
import json
import logging
import re
from collections import Counter
from typing import Any

from langchain_core.messages import AIMessage, AnyMessage, HumanMessage, ToolCall, ToolMessage
from langchain_core.tools import BaseTool

logger = logging.getLogger(__name__)

# place_order and cancel_order need the user's approval, which code must check first.
MODEL_TOOLS = (
    "search_restaurants",
    "get_menu",
    "add_to_cart",
    "view_cart",
    "preview_order",
    "track_order",
)
# Accepting a total above the consent limit is the user's decision, never the model's.
HIDDEN_FIELDS = {"preview_order": ("acknowledged_total", "cart_version")}

# Limits the user states are kept for the whole chat and added to later calls.
LIMIT_FIELDS = {
    "search_restaurants": ("diet", "exclude_allergens", "max_total", "max_eta_minutes"),
    "get_menu": ("diet", "exclude_allergens"),
    "add_to_cart": ("diet", "exclude_allergens", "max_total", "max_eta_minutes"),
    "preview_order": ("exclude_allergens", "max_total"),
}

TOOL_TIMEOUT_SECONDS = 35

# reset empties the cart, so the user's own latest message has to ask for that.
NEW_ORDER = re.compile(
    r"\b(start over|start again|start afresh|new order|(clear|empty|reset) (my |the )?cart"
    r"|naya order|cart (khali|clear|empty) (kar|karo))\b",
    re.IGNORECASE,
)
NEGATION = re.compile(r"\b(not|don['’]?t|never|nahi|nahin|mat)\b", re.IGNORECASE)


def asks_for_new_order(message: str) -> bool:
    return bool(NEW_ORDER.search(message)) and not NEGATION.search(message)


def is_unstated_budget(value: Any, profile_budget: int | None, user_text: str) -> bool:
    """The model copying the profile's budget into a hard limit the user never set."""
    if value is None or value != profile_budget:
        return False
    return not re.search(rf"\b{value}\b", user_text.replace(",", ""))


def schema_for_model(tool: BaseTool) -> dict[str, Any]:
    """The tool's definition without the fields the model may not set."""
    schema = tool.args_schema
    assert isinstance(schema, dict)  # noqa: S101 - MCP tools always carry JSON schemas
    hidden = HIDDEN_FIELDS.get(tool.name, ())
    properties = {k: v for k, v in schema.get("properties", {}).items() if k not in hidden}
    return {
        "type": "function",
        "function": {
            "name": tool.name,
            "description": tool.description,
            "parameters": {**schema, "properties": properties},
        },
    }


def merge_limits(limits: dict[str, Any], arguments: dict[str, Any]) -> dict[str, Any]:
    """The newest number or diet wins. Excluded allergens only ever add up."""
    merged = dict(limits)
    for field in ("diet", "max_total", "max_eta_minutes"):
        if arguments.get(field) is not None:
            merged[field] = arguments[field]
    excluded = set(limits.get("exclude_allergens", [])) | set(
        arguments.get("exclude_allergens") or []
    )
    if excluded:
        merged["exclude_allergens"] = sorted(excluded)
    return merged


# The whole reply must be a yes, so "ok, show me veg options" is not one.
CLEAR_YES = re.compile(
    r"\s*(yes|yeah|yep|sure|ok|okay|go ahead|ji haan|haan|han|allow( it| non[- ]?veg)?)"
    r"(\W+(yes|please|i want|i would like|i do|want|it|non[- ]?veg|food|today|now"
    r"|for this chat|for now|only|allow|go ahead|haan|ji|kar do|karo))*\W*",
    re.IGNORECASE,
)


def is_clear_yes(text: str) -> bool:
    return CLEAR_YES.fullmatch(text) is not None


def allergen_warning(reply: str, results: list[str], allowed: list[str]) -> str:
    """Label every dish named in the reply that holds an allergen allowed here."""
    risky: dict[str, set[str]] = {}

    def look(value: Any) -> None:
        if isinstance(value, list):
            for item in value:
                look(item)
        elif isinstance(value, dict):
            found = set(value.get("allergens") or []) & set(allowed)
            if found and value.get("name"):
                risky.setdefault(str(value["name"]), set()).update(found)
            for item in value.values():
                look(item)

    for result in results:
        look(json.loads(result) if result.startswith("{") else None)
    # Longest first, so "Dosa (Large)" in the reply is not also counted as "Dosa".
    named = []
    for name in sorted(risky, key=len, reverse=True):
        if name in reply:
            named.append(name)
            reply = reply.replace(name, "")
    if not named:
        return ""
    lines = [f"- {name}: {', '.join(sorted(risky[name]))}" for name in named]
    return "\n\n⚠ Contains allergens you allowed for this chat:\n" + "\n".join(lines)


def limits_after_refused_reset(before: dict[str, Any], arguments: dict[str, Any]) -> dict[str, Any]:
    """The old order stays, but a newly stated allergy is never dropped."""
    return merge_limits(before, {"exclude_allergens": arguments.get("exclude_allergens")})


def checked_arguments(
    call: ToolCall,
    limits: dict[str, Any],
    user_messages: list[str],
    profile_budget: int | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """What to send for one call, and the chat's limits after it."""
    name = call["name"]
    hidden = HIDDEN_FIELDS.get(name, ())
    arguments = {k: v for k, v in call["args"].items() if k not in hidden}

    # The profile's budget only warns. max_total refuses the order.
    if is_unstated_budget(arguments.get("max_total"), profile_budget, " ".join(user_messages)):
        del arguments["max_total"]

    if arguments.get("reset") and not asks_for_new_order(user_messages[-1]):
        del arguments["reset"]
    if arguments.get("reset"):
        limits = {}

    limits = merge_limits(limits, arguments)
    for field in LIMIT_FIELDS.get(name, ()):
        if field in limits:
            arguments[field] = limits[field]
    return arguments, limits


async def call_tool(tool: BaseTool, arguments: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Run one call, once. Returns the reply and whether it succeeded."""
    try:
        async with asyncio.timeout(TOOL_TIMEOUT_SECONDS):
            message = await tool.ainvoke(
                {"name": tool.name, "args": arguments, "id": "call", "type": "tool_call"}
            )
        text = "".join(block["text"] for block in message.content if block["type"] == "text")
        reply: dict[str, Any] = json.loads(text)
    except Exception as error:
        # Only the type: the text could quote headers or arguments.
        logger.error("genie: %s failed (%s)", tool.name, type(error).__name__)
        return {"code": "internal_error", "message": "Twiggy did not answer."}, False
    return reply, message.status != "error"


def without_confirmation_id(reply: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in reply.items() if k != "confirmation_id"}


def summarise(name: str, reply: dict[str, Any], ok: bool) -> str:
    """One line for the tool trace shown to the user."""
    if not ok:
        return str(reply.get("message", "Failed"))
    if name == "search_restaurants":
        return f"{reply.get('total', 0)} restaurants found"
    if name == "get_menu":
        return f"{len(reply.get('dishes', []))} safe dishes"
    if name in ("add_to_cart", "view_cart"):
        return f"Cart: {len(reply.get('items', []))} items, Rs {reply.get('total', 0)}"
    if name == "preview_order":
        return f"Total Rs {reply.get('total', 0)}: {reply.get('status', '')}"
    return "Done"


# Common Hindi words as typed in English letters. None is also an English word, or
# a dish: "paneer" or "biryani" alone says nothing about the language.
HINDI_WORDS = frozenset(
    "mujhe chahiye chahie karo kardo kar nahi nahin hai hain kya mera meri mere mein "
    "aur wala wali dedo dikhao batao khana haan accha theek thik abhi bhi kuch ek "
    "hatao daalo mangao manga bhej lao dijiye".split()
)


def reply_language(message: str) -> str:
    """Decided in code: the model drifts into Hinglish over Indian dish names."""
    words = set(re.findall(r"[a-z]+", message.lower()))
    hindi_script = any("\u0900" <= letter <= "\u097f" for letter in message)
    return "Hinglish" if hindi_script or words & HINDI_WORDS else "English"


def usual_order(orders: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The order placed most often, from orders given newest first. Two orders are
    the same with the same restaurant, dishes and quantities. A cancelled order
    does not count, and a tie goes to the most recent."""
    kept = [order for order in orders if order["status"] != "CANCELLED"]
    if not kept:
        return None

    def contents(order: dict[str, Any]) -> tuple[Any, ...]:
        lines = sorted((item["dish_id"], item["quantity"]) for item in order["items"])
        return (order["restaurant"]["id"], *lines)

    times = Counter(contents(order) for order in kept)
    # max keeps the first of equals, which is the most recent.
    usual = max(kept, key=lambda order: times[contents(order)])
    return {
        "restaurant": usual["restaurant"],
        "items": [
            {name: item[name] for name in ("dish_id", "name", "quantity")}
            for item in usual["items"]
        ],
        "times_ordered": times[contents(usual)],
    }


def turn_warning(messages: list[AnyMessage], allowed: list[str], reply: str = "") -> str:
    """The allergen label for all Genie has said since the user last spoke."""
    spoke = [i for i, m in enumerate(messages) if isinstance(m, HumanMessage)]
    this_turn = messages[spoke[-1] if spoke else 0 :]
    said = [str(m.text) for m in this_turn if isinstance(m, AIMessage)]
    results = [str(m.text) for m in messages if isinstance(m, ToolMessage)]
    return allergen_warning("\n".join([*said, reply]), results, allowed)
