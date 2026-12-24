import secrets

from mcp.server.auth.provider import AccessToken, TokenVerifier
from mcp.server.auth.settings import AuthSettings
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from pydantic import AnyHttpUrl, BaseModel

from app.config import Settings


class PingResult(BaseModel):
    message: str


class SpikeTokenVerifier(TokenVerifier):
    """Accepts one token from the environment. Issue 11 replaces it with per-user tokens."""

    def __init__(self, expected_token: str) -> None:
        self.expected_token = expected_token

    async def verify_token(self, token: str) -> AccessToken | None:
        if not self.expected_token:
            return None
        if not secrets.compare_digest(token.encode(), self.expected_token.encode()):
            return None
        return AccessToken(token=token, client_id="spike", scopes=[])


def ping(message: str) -> PingResult:
    """Return the message that was sent. Used to check that the connection works."""
    return PingResult(message=message)


def create_mcp_server(settings: Settings) -> FastMCP:
    public_url = settings.web_base_url.rstrip("/")
    server = FastMCP(
        "twiggy",
        stateless_http=True,
        json_response=True,
        token_verifier=SpikeTokenVerifier(settings.mcp_spike_token.get_secret_value()),
        auth=AuthSettings(
            issuer_url=AnyHttpUrl(public_url),
            resource_server_url=AnyHttpUrl(f"{public_url}/mcp"),
            # Our verifier decides which tokens are valid.
            validate_token_resource=False,
        ),
        # Without this the SDK only accepts localhost, which fails once deployed.
        transport_security=TransportSecuritySettings(
            allowed_hosts=settings.mcp_allowed_hosts,
            allowed_origins=settings.mcp_allowed_origins,
        ),
    )
    server.add_tool(ping)
    return server
