"""Calls to the web app's REST API, always with the MCP caller's own token."""

import asyncio
import logging
from typing import Any
from urllib.parse import quote

import httpx
from pydantic import BaseModel

from app.mcp import schemas

logger = logging.getLogger(__name__)

# The whole call. The client's own timeout restarts on every network step.
DEADLINE_SECONDS = 30.0
# A read changes nothing, so it gets a second, shorter try. Both fit in the time
# the agent gives a tool call.
READ_ATTEMPTS = 2
READ_DEADLINE_SECONDS = 15.0

# Tools that change an order. After a lost reply the outcome is unknown.
UNSURE_AFTER_NO_REPLY = {
    "place_order": "The order may have been placed. Calling place_order again with the same "
    "confirmation_id is safe and returns the order id if it was.",
    "cancel_order": "The order may have been cancelled. Check it with track_order.",
}


class ApiError(Exception):
    """A failure in the {code, message} shape of the REST API."""

    def __init__(self, code: str, message: str, order_id: str | None = None) -> None:
        super().__init__(message)
        self.body = {"code": code, "message": message}
        if order_id:
            self.body["order_id"] = order_id


def no_usable_reply(tool: str, problem: str) -> ApiError:
    """The request was sent, so for an order change the outcome is unknown."""
    advice = UNSURE_AFTER_NO_REPLY.get(tool, "Try again later.")
    return ApiError("internal_error", f"{problem} {advice}")


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def call_endpoint(
    web: httpx.AsyncClient, token: str, tool: str, arguments: BaseModel
) -> dict[str, Any]:
    """Send one tool call to its REST endpoint. Only a read is ever tried again."""
    method, path = schemas.TOOL_ENDPOINTS[tool]
    data = arguments.model_dump(exclude_unset=True, exclude_none=True)

    if "{id}" in path:
        value = data.pop("restaurant_id" if "restaurant_id" in data else "order_id")
        # Escaping leaves dots, and "." or ".." would change which address is called.
        if value in (".", ".."):
            raise ApiError("not_found", "No such id")
        path = path.replace("{id}", quote(value, safe=""))

    attempts = READ_ATTEMPTS if method == "get" else 1
    for attempt in range(1, attempts + 1):
        try:
            async with asyncio.timeout(READ_DEADLINE_SECONDS if attempts > 1 else DEADLINE_SECONDS):
                if method == "get":
                    response = await web.get(path, params=data, headers=bearer(token))
                else:
                    body = None if tool == "cancel_order" else data
                    response = await web.post(path, json=body, headers=bearer(token))
            result: dict[str, Any] = response.json()
        except (TimeoutError, httpx.HTTPError, ValueError) as error:
            logger.error("%s: no answer from the web app (%s)", tool, type(error).__name__)
            if attempt < attempts:
                continue
            raise no_usable_reply(tool, "Twiggy did not answer.") from None
        if response.status_code < 500 or attempt == attempts:
            break
        logger.error("%s: unexpected %s from the web app", tool, response.status_code)

    if response.is_success:
        return result
    # Only a clear refusal says that nothing changed. A server error does not.
    refused = response.status_code < 500 and isinstance(result, dict)
    if not refused or "code" not in result or "message" not in result:
        logger.error("%s: unexpected %s from the web app", tool, response.status_code)
        raise no_usable_reply(tool, "Something went wrong.")
    raise ApiError(result["code"], result["message"], result.get("order_id"))
