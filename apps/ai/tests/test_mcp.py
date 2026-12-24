import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.config import Settings
from app.main import create_app

TOKEN = "test-token"
HEADERS = {
    "Authorization": f"Bearer {TOKEN}",
    "Accept": "application/json, text/event-stream",
}
CALL_PING = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {"name": "ping", "arguments": {"message": "hello"}},
}


def post_mcp(headers: dict[str, str], token: str = TOKEN) -> tuple[int, str]:
    settings = Settings(mcp_spike_token=SecretStr(token))
    with TestClient(create_app(settings), base_url="http://localhost:8000") as client:
        response = client.post("/mcp", json=CALL_PING, headers=headers, follow_redirects=False)
    return response.status_code, response.text


def test_tool_call_returns_typed_result() -> None:
    status, body = post_mcp(HEADERS)
    assert status == 200
    assert '"structuredContent":{"message":"hello"}' in body


@pytest.mark.parametrize("authorization", ["", "Bearer wrong"])
def test_missing_or_wrong_token_is_refused(authorization: str) -> None:
    status, _ = post_mcp({**HEADERS, "Authorization": authorization})
    assert status == 401


def test_every_token_is_refused_when_none_is_configured() -> None:
    status, _ = post_mcp(HEADERS, token="")
    assert status == 401


def test_unknown_host_is_refused() -> None:
    status, _ = post_mcp({**HEADERS, "Host": "evil.example.com"})
    assert status == 421


def test_unknown_origin_is_refused() -> None:
    status, _ = post_mcp({**HEADERS, "Origin": "https://evil.example.com"})
    assert status == 403


def test_get_stream_is_not_offered() -> None:
    settings = Settings(mcp_spike_token=SecretStr(TOKEN))
    with TestClient(create_app(settings), base_url="http://localhost:8000") as client:
        response = client.get("/mcp", headers=HEADERS)
    assert response.status_code == 405
