"""Uniform API error format: {"error": {"code", "message", "details"}}."""

from typing import Any, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from sqlalchemy.exc import OperationalError, ProgrammingError, TimeoutError as PoolTimeoutError


class AppError(Exception):
    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: Optional[Any] = None,
        headers: Optional[dict] = None,
    ):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        self.headers = headers


def _body(code: str, message: str, details: Any = None) -> dict:
    error: dict[str, Any] = {"code": code, "message": message}
    if details is not None:
        error["details"] = details
    return {"error": error}


def register_exception_handlers(app: FastAPI) -> None:
    from .services.llm.errors import LLMError

    @app.exception_handler(LLMError)
    async def llm_error_handler(_: Request, exc: LLMError) -> JSONResponse:
        error = exc.to_app_error()
        return JSONResponse(status_code=error.status_code, content=_body(error.code, error.message))

    @app.exception_handler(ProgrammingError)
    async def schema_error_handler(_: Request, exc: ProgrammingError) -> JSONResponse:
        return JSONResponse(status_code=503, content=_body(
            "database_schema_unavailable", "Database schema is unavailable. Apply the documented migrations."
        ))

    @app.exception_handler(OperationalError)
    async def database_error_handler(_: Request, exc: OperationalError) -> JSONResponse:
        return JSONResponse(status_code=503, content=_body(
            "database_unavailable", "Database is temporarily unavailable. Please retry."
        ))

    @app.exception_handler(PoolTimeoutError)
    async def database_busy_handler(_: Request, exc: PoolTimeoutError) -> JSONResponse:
        # Every pooled connection stayed busy for pool_timeout: a capacity
        # limit under load, not a server fault, so the client may retry.
        return JSONResponse(status_code=503, content=_body(
            "database_unavailable", "Database is temporarily unavailable. Please retry."
        ), headers={"Retry-After": "5"})

    @app.exception_handler(Exception)
    async def unexpected_error_handler(_: Request, exc: Exception) -> JSONResponse:
        return JSONResponse(status_code=500, content=_body(
            "internal_error", "The request could not be completed. Please retry or contact the administrator."
        ), headers={"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Cache-Control": "no-store"})

    @app.exception_handler(AppError)
    async def app_error_handler(_: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content=_body(exc.code, exc.message, exc.details),
            headers=exc.headers,
        )

    @app.exception_handler(StarletteHTTPException)
    async def http_error_handler(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = exc.detail if isinstance(exc.detail, str) else "http_error"
        return JSONResponse(
            status_code=exc.status_code,
            content=_body(code.lower().replace(" ", "_"), str(exc.detail)),
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(
        _: Request, exc: RequestValidationError
    ) -> JSONResponse:
        details = []
        for err in exc.errors():
            details.append(
                {
                    "loc": [str(p) for p in err.get("loc", ())],
                    "type": err.get("type"),
                    "msg": str(err.get("ctx", {}).get("error") or err.get("msg")),
                }
            )
        return JSONResponse(
            status_code=422,
            content=_body("validation_error", "Invalid request data", details),
        )
