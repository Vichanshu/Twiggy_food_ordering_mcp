from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Neon direct connection, used by the LangGraph saver and store.
    direct_url: SecretStr = SecretStr("")
    # Public address of the web app, which clients use to reach /mcp.
    web_base_url: str = "http://localhost:3000"
    # Temporary MCP bearer token until issue 11. Empty means every request is refused.
    mcp_spike_token: SecretStr = SecretStr("")
    # Host and Origin headers the MCP server accepts. In .env, write these as JSON lists.
    mcp_allowed_hosts: list[str] = ["localhost:*", "127.0.0.1:*"]
    mcp_allowed_origins: list[str] = ["http://localhost:*", "http://127.0.0.1:*"]


@lru_cache
def get_settings() -> Settings:
    return Settings()
