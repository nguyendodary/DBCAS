"""An exhausted connection pool is a retryable 503, never an internal error."""
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import TimeoutError as PoolTimeoutError

from app.errors import register_exception_handlers


def test_pool_timeout_is_a_retryable_503():
    application = FastAPI()
    register_exception_handlers(application)

    @application.get("/busy")
    def busy():
        raise PoolTimeoutError("QueuePool limit of size 10 overflow 20 reached")

    response = TestClient(application, raise_server_exceptions=False).get("/busy")
    assert response.status_code == 503
    assert response.headers["retry-after"] == "5"
    assert response.json()["error"]["code"] == "database_unavailable"
    assert "QueuePool" not in response.text
