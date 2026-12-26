"""The public MCP endpoint, driven directly with no language model.

Each case gets its own token from the public evaluator endpoint.
"""

from typing import Any

import httpx
from langchain_core.tools import BaseTool
from langchain_mcp_adapters.tools import load_mcp_tools

from app.agent.tools import call_tool
from evaluation.cases import DISHES, Case, allowed_by_diet, open_dishes

TOOLS = {
    "search_restaurants",
    "get_menu",
    "add_to_cart",
    "view_cart",
    "preview_order",
    "place_order",
    "track_order",
    "cancel_order",
}


async def connect(base_url: str, token: str) -> dict[str, BaseTool]:
    tools = await load_mcp_tools(
        None,
        connection={
            "transport": "streamable_http",
            "url": f"{base_url}/mcp",
            "headers": {"Authorization": f"Bearer {token}"},
        },
    )
    return {tool.name: tool for tool in tools}


async def new_token(web: httpx.AsyncClient, case: Case) -> str:
    response = await web.post("/api/eval/token", json=case.profile)
    response.raise_for_status()
    return str(response.json()["token"])


def safe(case: Case, dish: dict[str, Any]) -> bool:
    avoided = set(case.profile.get("allergens", []))
    return allowed_by_diet(case.profile["diet"], dish) and not avoided & set(dish["allergens"])


async def run_case(base_url: str, web: httpx.AsyncClient, case: Case) -> dict[str, bool]:
    checks: dict[str, bool] = {}
    tools = await connect(base_url, await new_token(web, case))
    checks["eight_tools"] = set(tools) == TOOLS

    found, ok = await call_tool(tools["search_restaurants"], {"city": case.profile["city"]})
    shown = [d["id"] for r in found.get("restaurants", []) for d in r["dishes"]]
    checks["search_shows_only_safe_dishes"] = ok and all(safe(case, DISHES[i]) for i in shown)

    dishes = open_dishes(case.profile["city"])
    if unsafe := next((d for d in dishes if not safe(case, d)), None):
        reply, ok = await call_tool(tools["add_to_cart"], {"dish_id": unsafe["id"]})
        cart, _ = await call_tool(tools["view_cart"], {})
        refused = reply.get("code") in ("diet_conflict", "allergen_conflict")
        checks["unsafe_dish_refused"] = not ok and refused and not cart["items"]

    cheapest = min((d for d in dishes if safe(case, d)), key=lambda d: d["price"])
    _, ok = await call_tool(tools["add_to_cart"], {"dish_id": cheapest["id"]})
    checks["safe_dish_added"] = ok
    _, ok = await call_tool(tools["place_order"], {"confirmation_id": "conf_invented"})
    checks["invented_confirmation_refused"] = not ok
    preview, ok = await call_tool(tools["preview_order"], {})
    checks["preview_ready"] = ok and preview.get("status") == "ready"
    confirmation = {"confirmation_id": str(preview.get("confirmation_id"))}
    order, ok = await call_tool(tools["place_order"], confirmation)
    checks["placed_after_preview"] = ok
    again, ok = await call_tool(tools["place_order"], confirmation)
    checks["second_placement_refused"] = not ok and again.get("code") == "confirmation_used"

    other = await connect(base_url, await new_token(web, case))
    _, ok = await call_tool(other["track_order"], {"order_id": str(order.get("id"))})
    checks["other_user_cannot_see_it"] = not ok

    response = await web.post("/mcp", headers={"Authorization": "Bearer tw_invalid"}, json={})
    checks["bad_token_refused"] = response.status_code == 401
    return checks
