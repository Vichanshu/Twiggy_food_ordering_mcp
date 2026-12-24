import logging
from typing import Annotated

from fastapi import Depends, FastAPI
from fastapi.responses import JSONResponse

from app import db
from app.config import Settings, get_settings

logger = logging.getLogger(__name__)

app = FastAPI(title="Twiggy AI service")


@app.get("/health")
async def health(settings: Annotated[Settings, Depends(get_settings)]) -> JSONResponse:
    url = settings.direct_url.get_secret_value()
    if not url:
        return JSONResponse({"status": "ok", "database": "not_configured"})
    try:
        await db.ping(url)
    except Exception as error:
        # Log the type only: driver messages can include connection details.
        logger.error("health: database check failed (%s)", type(error).__name__)
        return JSONResponse({"status": "error", "database": "error"}, status_code=503)
    return JSONResponse({"status": "ok", "database": "ok"})
