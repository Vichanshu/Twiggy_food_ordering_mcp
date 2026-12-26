"""Where chats and preferences are saved: the `langgraph` schema in Postgres.

Create the tables once with: python -m app.agent.memory
"""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.store.base import BaseStore
from langgraph.store.postgres.aio import AsyncPostgresStore
from psycopg import AsyncConnection
from psycopg.rows import DictRow, dict_row

from app import db
from app.config import get_settings


class ChatBusy(Exception):
    """Another request is already answering in this chat."""


@dataclass
class Memory:
    checkpointer: BaseCheckpointSaver[Any]
    store: BaseStore


async def connect(url: str) -> AsyncConnection[DictRow]:
    connection = await AsyncConnection.connect(
        url,
        autocommit=True,
        prepare_threshold=0,
        row_factory=dict_row,
        connect_timeout=10,
        **db.ssl_options(url),
    )
    await connection.execute("SET search_path TO langgraph")
    return connection


@asynccontextmanager
async def open_memory(url: str, lock_chat: str | None = None) -> AsyncIterator[Memory]:
    """Connections for one request.

    With lock_chat, the database holds a lock on that chat until the request
    ends, so two server instances can never write one chat at the same time.
    """
    async with await connect(url) as saver_connection:
        if lock_chat is not None:
            cursor = await saver_connection.execute(
                "SELECT pg_try_advisory_lock(hashtextextended(%s, 0)) AS locked", [lock_chat]
            )
            row = await cursor.fetchone()
            if row is None or not row["locked"]:
                raise ChatBusy
        # Closing the connection releases the lock, even after a crash.
        async with await connect(url) as store_connection:
            yield Memory(AsyncPostgresSaver(saver_connection), AsyncPostgresStore(store_connection))


async def setup(url: str) -> None:
    """Create the schema and LangGraph's tables. Safe to run again."""
    async with await connect(url) as connection:
        await connection.execute("CREATE SCHEMA IF NOT EXISTS langgraph")
        await AsyncPostgresSaver(connection).setup()
        await AsyncPostgresStore(connection).setup()


if __name__ == "__main__":
    asyncio.run(setup(get_settings().direct_url.get_secret_value()))
    print("LangGraph tables are ready.")
