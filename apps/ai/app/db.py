from typing import Any
from urllib.parse import urlsplit

import certifi
import psycopg

# Throwaway databases on this machine, used by the tests, have no certificates.
LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")


def ssl_options(url: str) -> dict[str, Any]:
    # verify-full checks the server's identity, whatever the URL says. certifi
    # supplies the root certificates so this works the same on every host.
    if urlsplit(url).hostname in LOCAL_HOSTS:
        return {}
    return {"sslmode": "verify-full", "sslrootcert": certifi.where()}


async def ping(url: str) -> None:
    """Raise if the database cannot be reached."""
    async with await psycopg.AsyncConnection.connect(
        url, connect_timeout=10, **ssl_options(url)
    ) as connection:
        await connection.execute("SELECT 1")
