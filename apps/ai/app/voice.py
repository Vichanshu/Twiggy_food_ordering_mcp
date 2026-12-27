"""Speech to text with Sarvam, for the web app. Audio is never stored or logged."""

import logging
import secrets
import time

import httpx
from fastapi import APIRouter, Header, Request
from fastapi.responses import JSONResponse

logger = logging.getLogger(__name__)

router = APIRouter()

SARVAM_URL = "https://api.sarvam.ai"
SARVAM_MODEL = "saaras:v4"
# 30 seconds of 16 kHz, 16-bit mono WAV is under this. Sarvam takes no longer.
MAX_AUDIO_BYTES = 1_000_000


def refused(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"code": code, "message": message}, status_code=status)


@router.post("/agent/transcribe")
async def transcribe(request: Request, x_service_key: str = Header(default="")) -> JSONResponse:
    settings = request.app.state.genie.settings
    expected = settings.internal_service_key.get_secret_value()
    if not expected or not secrets.compare_digest(x_service_key.encode(), expected.encode()):
        return refused(403, "forbidden", "Only the Twiggy web app may call this")
    key = settings.sarvam_api_key.get_secret_value()
    if not key:
        return refused(500, "internal_error", "Voice input is not set up")
    audio = await request.body()
    if not audio or len(audio) > MAX_AUDIO_BYTES:
        return refused(400, "validation_error", "Record between a moment and 30 seconds")

    started = time.monotonic()
    try:
        response = await request.app.state.speech.post(
            "/speech-to-text",
            headers={"api-subscription-key": key},
            files={"file": ("speech.wav", audio, "audio/wav")},
            # translit writes Hindi in English letters, which is how Genie is typed to.
            data={"model": SARVAM_MODEL, "mode": "translit", "language_code": "unknown"},
        )
        response.raise_for_status()
        text = str(response.json()["transcript"]).strip()
    except httpx.HTTPStatusError as error:
        logger.error("voice: Sarvam answered %s", error.response.status_code)
        # 402 and 429 both mean the quota or credits ran out for now.
        if error.response.status_code in (402, 429):
            return refused(429, "rate_limited", "Voice input is busy. Please type instead.")
        return refused(500, "internal_error", "Could not hear that. Please type instead.")
    except (httpx.HTTPError, ValueError, KeyError) as error:
        logger.error("voice: no usable answer (%s)", type(error).__name__)
        return refused(500, "internal_error", "Could not hear that. Please type instead.")

    logger.info("voice: seconds=%.2f bytes=%s", time.monotonic() - started, len(audio))
    return JSONResponse({"text": text})
