from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Neon direct connection, used by the LangGraph saver and store.
    direct_url: SecretStr = SecretStr("")
    # Shared with the web app; the agent's routes need it.
    internal_service_key: SecretStr = SecretStr("")
    # The Genie model. GENIE_MODEL changes it without a code change.
    google_api_key: SecretStr = SecretStr("")
    # Spare keys, used in this order when the one before is out of quota. The free
    # quota is per Google project, so a spare from the same project does not help.
    google_api_key_2: SecretStr = SecretStr("")
    google_api_key_3: SecretStr = SecretStr("")
    google_api_key_4: SecretStr = SecretStr("")
    google_api_key_5: SecretStr = SecretStr("")
    genie_model: str = "gemini-3.1-flash-lite"
    # Tried when the model above cannot answer with any key. Empty turns it off.
    genie_backup_model: str = "gemini-3.5-flash-lite"
    # Speech to text for the microphone button. Empty turns voice input off.
    sarvam_api_key: SecretStr = SecretStr("")
    # Optional tracing of the agent's steps in LangSmith, for debugging. Traces
    # hold the chat, the profile and the cart, so it is off unless turned on.
    langsmith_tracing: bool = False
    langsmith_api_key: SecretStr = SecretStr("")
    langsmith_project: str = "twiggy-genie"
    # Only for accounts outside the US region.
    langsmith_endpoint: str = ""
    # Public address of the web app: clients reach /mcp there, and the tools call its API.
    web_base_url: str = "http://localhost:3000"
    # Host and Origin headers the MCP server accepts. In .env, write these as JSON lists.
    mcp_allowed_hosts: list[str] = ["localhost:*", "127.0.0.1:*"]
    mcp_allowed_origins: list[str] = ["http://localhost:*", "http://127.0.0.1:*"]

    def google_api_keys(self) -> list[str]:
        keys = (
            self.google_api_key,
            self.google_api_key_2,
            self.google_api_key_3,
            self.google_api_key_4,
            self.google_api_key_5,
        )
        return [value for key in keys if (value := key.get_secret_value())]


@lru_cache
def get_settings() -> Settings:
    return Settings()
