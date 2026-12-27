"""One id per request, taken from the web app and passed on to it, for the logs."""

import logging
import re
import uuid
from contextvars import ContextVar

import httpx
from starlette.types import ASGIApp, Message, Receive, Scope, Send

logger = logging.getLogger(__name__)

HEADER = "x-request-id"
# A caller's own id is kept only if it cannot forge a log line.
SAFE_ID = re.compile(r"[A-Za-z0-9-]{8,64}")

current: ContextVar[str] = ContextVar("request_id", default="")
# The Genie chat being answered, if any.
chat: ContextVar[str] = ContextVar("chat_id", default="")


class RequestId:
    """A plain ASGI middleware, so streamed replies pass through untouched."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        given = dict(scope["headers"]).get(HEADER.encode(), b"").decode("latin-1")
        request_id = given if SAFE_ID.fullmatch(given) else str(uuid.uuid4())
        current.set(request_id)

        async def reply(message: Message) -> None:
            if message["type"] == "http.response.start":
                message["headers"] = [*message["headers"], (HEADER.encode(), request_id.encode())]
                # The path only: no query, body or header can reach the log.
                logger.info("%s %s %s", scope["method"], scope["path"], message["status"])
            await send(message)

        await self.app(scope, receive, reply)


def log_to_console() -> None:
    """Prints this service's own log lines, each with the ids of its request
    and chat."""

    def add_id(record: logging.LogRecord) -> bool:
        record.request_id = current.get() or "-"
        record.chat_id = chat.get() or "-"
        return True

    handler = logging.StreamHandler()
    handler.addFilter(add_id)
    ids = "%(request_id)s chat=%(chat_id)s"
    handler.setFormatter(logging.Formatter(ids + " %(levelname)s %(name)s: %(message)s"))
    # Only our own loggers: a library's INFO lines could hold URLs and input.
    app_logger = logging.getLogger("app")
    app_logger.handlers = [handler]
    app_logger.setLevel(logging.INFO)
    app_logger.propagate = False
    # The MCP library turns INFO on everywhere, and httpx then logs every URL with
    # its query.
    logging.getLogger("httpx").setLevel(logging.WARNING)


async def forward(request: httpx.Request) -> None:
    """An httpx hook: the web app logs the same id for calls made on this request."""
    if request_id := current.get():
        request.headers[HEADER] = request_id
