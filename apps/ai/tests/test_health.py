from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.config import Settings, get_settings
from app.main import app


def get_health(url: str) -> tuple[int, str]:
    app.dependency_overrides[get_settings] = lambda: Settings(direct_url=SecretStr(url))
    try:
        response = TestClient(app).get("/health")
    finally:
        app.dependency_overrides.clear()
    return response.status_code, response.text


def test_unconfigured_database_is_reported() -> None:
    status, body = get_health("")
    assert status == 200
    assert "not_configured" in body


def test_unreachable_database_returns_503_without_details() -> None:
    status, body = get_health("postgresql://user:secret@127.0.0.1:1/none")
    assert status == 503
    assert "secret" not in body
