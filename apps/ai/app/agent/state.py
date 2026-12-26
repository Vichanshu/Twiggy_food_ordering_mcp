"""What the graph saves per chat, and what one request brings with it."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Annotated, Any, TypedDict

from langchain_core.messages import AnyMessage
from langchain_core.tools import BaseTool
from langgraph.graph.message import add_messages


class State(TypedDict, total=False):
    messages: Annotated[list[AnyMessage], add_messages]
    # Budget, diet, allergies and time limit stated in this chat.
    limits: dict[str, Any]
    # Reset on every message from the user.
    iterations: int
    cart_unknown: bool
    # What was just asked, such as {"nonveg": True}. Only the next message answers it.
    asked: dict[str, Any]
    context: str
    # An order or cancellation waiting for the user's answer, and that answer.
    gate: dict[str, Any] | None
    decision: str
    # A question the web app may still show as open after it was dropped.
    close_pending: bool


@dataclass
class RunContext:
    """One request only. Holds the tools, which carry the user's token."""

    user_id: str
    tools: dict[str, BaseTool]
    profile: dict[str, Any] = field(default_factory=dict)
    nonveg_allowed: bool = False
    # Records the user's yes in the web app, which enforces the diet.
    allow_nonveg: Callable[[], Awaitable[None]] | None = None
    allowed_allergens: list[str] = field(default_factory=list)
    # Records a yes; returns all allowed allergens and the exclusions still stated.
    allow_allergens: Callable[[list[str], list[str]], Awaitable[dict[str, list[str]]]] | None = None
    # What is avoided now, and the dishes of a given name that this hides.
    blocked_dishes: Callable[[str, list[str]], Awaitable[dict[str, Any]]] | None = None
    # One call to the web app with the user's token and the service key. Returns
    # whether it succeeded and the reply. It is never retried.
    web: Callable[[str, str, dict[str, Any] | None], Awaitable[tuple[bool, dict[str, Any]]]] | (
        None
    ) = None

    async def call_web(
        self, method: str, path: str, body: dict[str, Any] | None
    ) -> tuple[bool, dict[str, Any]]:
        assert self.web is not None  # noqa: S101 - set for every request
        return await self.web(method, path, body)
