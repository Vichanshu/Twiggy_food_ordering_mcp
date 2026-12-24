import psycopg


async def ping(url: str) -> None:
    """Raise if the database cannot be reached."""
    async with await psycopg.AsyncConnection.connect(url, connect_timeout=10) as connection:
        await connection.execute("SELECT 1")
