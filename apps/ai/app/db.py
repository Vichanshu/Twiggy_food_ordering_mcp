import certifi
import psycopg


async def ping(url: str) -> None:
    """Raise if the database cannot be reached."""
    # verify-full checks the server's identity, whatever the URL says. certifi
    # supplies the root certificates so this works the same on every host.
    async with await psycopg.AsyncConnection.connect(
        url, connect_timeout=10, sslmode="verify-full", sslrootcert=certifi.where()
    ) as connection:
        await connection.execute("SELECT 1")
