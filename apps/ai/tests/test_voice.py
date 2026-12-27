"""Speech to text: only the web app may ask, and nothing is leaked or retried."""

import asyncio
from typing import Any

import httpx
import pytest
from pydantic import SecretStr

from app import voice
from tests.test_agent import KEY, FakeWeb, Harness, ScriptedModel


def transcribe(
    reply: httpx.Response,
    audio: bytes = b"RIFFxxxx",
    service_key: str = KEY,
    sarvam_key: str = "sk-test",
) -> tuple[httpx.Response, list[httpx.Request]]:
    asked: list[httpx.Request] = []

    def sarvam(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        return reply

    async def run() -> httpx.Response:
        harness = Harness(FakeWeb(), ScriptedModel())
        harness.genie.settings.sarvam_api_key = SecretStr(sarvam_key)
        harness.app.state.speech = httpx.AsyncClient(
            base_url=voice.SARVAM_URL, transport=httpx.MockTransport(sarvam)
        )
        async with harness.client() as client:
            return await client.post(
                "/agent/transcribe", content=audio, headers={"x-service-key": service_key}
            )

    return asyncio.run(run()), asked


HEARD = httpx.Response(200, json={"transcript": " haan order kar do "})


def test_the_words_come_back_in_english_letters() -> None:
    response, asked = transcribe(HEARD)
    assert response.json() == {"text": "haan order kar do"}
    assert asked[0].headers["api-subscription-key"] == "sk-test"
    assert b"translit" in asked[0].content and b"RIFFxxxx" in asked[0].content


@pytest.mark.parametrize(
    ("changes", "status"),
    [
        ({"service_key": "wrong"}, 403),
        ({"sarvam_key": ""}, 500),
        ({"audio": b""}, 400),
        ({"audio": b"x" * (voice.MAX_AUDIO_BYTES + 1)}, 400),
    ],
)
def test_a_refused_request_never_reaches_sarvam(changes: dict[str, Any], status: int) -> None:
    response, asked = transcribe(HEARD, **changes)
    assert response.status_code == status and asked == []


@pytest.mark.parametrize(("sarvam", "status"), [(429, 429), (402, 429), (403, 500), (503, 500)])
def test_a_sarvam_failure_is_answered_once_and_plainly(sarvam: int, status: int) -> None:
    response, asked = transcribe(httpx.Response(sarvam, json={"error": {"message": "secret"}}))
    assert response.status_code == status and len(asked) == 1
    assert "secret" not in response.text and "sk-test" not in response.text
