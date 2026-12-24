import asyncio
from unittest.mock import AsyncMock, patch

import certifi

from app import db


async def check_ping() -> dict[str, object]:
    with patch("psycopg.AsyncConnection.connect", new_callable=AsyncMock) as connect:
        await db.ping("postgresql://user:pw@host/db?sslmode=require")
    return dict(connect.call_args.kwargs)


def test_ping_always_verifies_the_server() -> None:
    kwargs = asyncio.run(check_ping())
    assert kwargs["sslmode"] == "verify-full"
    assert kwargs["sslrootcert"] == certifi.where()
