"""Free/Pro plan API: signed browser-held state, simulated payment, no rows."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import jwt
import pytest
from sqlalchemy import event

from app.config import get_settings
from app.db import get_engine
from app.main import app
from app.models import Account, AccountRole, Role, UserProfile
from app.security import hash_password
from app.services import pro_plan

START = datetime(2026, 12, 1, 3, 0, tzinfo=timezone.utc)


@pytest.fixture()
def clock(monkeypatch):
    moment = {"now": START}
    monkeypatch.setattr(pro_plan, "now", lambda: moment["now"])

    def advance(**delta):
        moment["now"] += timedelta(**delta)
    return advance


@pytest.fixture()
def enabled():
    settings = get_settings().model_copy(update={"free_pro_enabled": True})
    app.dependency_overrides[get_settings] = lambda: settings
    yield settings
    app.dependency_overrides.pop(get_settings, None)


def _learner(client, email="plan@test.dev"):
    client.post("/api/v1/auth/register", json={"name": "Plan", "email": email,
                                                "password": "Secret123!", "password_confirm": "Secret123!"})
    token = client.post("/api/v1/auth/login", json={"email": email, "password": "Secret123!"}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _call(client, auth, path="", plan_token=None, request_id=None, method="post"):
    headers = dict(auth)
    if plan_token:
        headers["X-Plan-Token"] = plan_token
    if method == "get":
        return client.get(f"/api/v1/plan{path}", headers=headers)
    return client.post(f"/api/v1/plan{path}", headers=headers, json={"request_id": str(request_id or uuid4())})


def _get(client, auth, plan_token=None):
    return _call(client, auth, plan_token=plan_token, method="get")


def test_disabled_by_default_answers_404(client):
    auth = _learner(client)
    for response in (_get(client, auth), _call(client, auth, "/purchase")):
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "plan_unavailable"


def test_learners_only(client, enabled, db_session):
    assert client.get("/api/v1/plan").status_code == 401
    admin = Account(email="admin@test.dev", password_hash=hash_password("Admin123!"), status="active")
    admin.profile = UserProfile(full_name="A")
    db_session.add(admin)
    db_session.flush()
    role = db_session.query(Role).filter_by(role_name="Administrator").one()
    db_session.add(AccountRole(account_id=admin.account_id, role_id=role.role_id))
    db_session.commit()
    token = client.post("/api/v1/auth/login", json={"email": "admin@test.dev", "password": "Admin123!"}).json()["access_token"]
    assert client.get("/api/v1/plan", headers={"Authorization": f"Bearer {token}"}).status_code == 403


def test_free_without_a_token_and_the_offer(client, enabled, clock):
    body = _get(client, _learner(client)).json()
    assert body["plan"] == "free" and body["pro_until"] is None and not body["expired"]
    assert (body["price_vnd"], body["pro_days"], body["history"], body["plan_token"]) == (99000, 30, [], None)


def test_purchase_then_status_and_repeated_confirmation(client, enabled, clock):
    auth = _learner(client)
    request_id = uuid4()
    bought = _call(client, auth, "/purchase", request_id=request_id).json()
    assert bought["plan"] == "pro" and bought["days_left"] == 30 and not bought["can_renew"]
    assert datetime.fromisoformat(bought["pro_until"]) == START + timedelta(days=30)
    assert bought["receipt"] == {"kind": "purchase", "amount_vnd": 99000, "at": bought["history"][0]["at"],
                                 "pro_until": bought["pro_until"]}
    token = bought["plan_token"]
    assert _get(client, auth, token).json()["plan"] == "pro"

    clock(minutes=5)
    again = _call(client, auth, "/purchase", token, request_id).json()
    assert again["pro_until"] == bought["pro_until"] and len(again["history"]) == 1
    assert again["receipt"] == bought["receipt"]

    other = _call(client, auth, "/purchase", token)
    assert other.status_code == 409 and other.json()["error"]["code"] == "plan_already_pro"


def test_renewal_window_and_no_stacking(client, enabled, clock):
    auth = _learner(client)
    token = _call(client, auth, "/purchase").json()["plan_token"]
    early = _call(client, auth, "/renew", token)
    assert early.status_code == 409 and early.json()["error"]["code"] == "plan_renewal_not_open"
    assert early.json()["error"]["details"]["renew_opens_at"] == (START + timedelta(days=23)).isoformat()

    clock(days=24)
    status = _get(client, auth, token).json()
    assert status["can_renew"] and status["days_left"] == 6
    request_id = uuid4()
    renewed = _call(client, auth, "/renew", token, request_id).json()
    assert datetime.fromisoformat(renewed["pro_until"]) == START + timedelta(days=60)
    assert renewed["receipt"]["kind"] == "renewal" and renewed["receipt"]["amount_vnd"] == 99000
    again = _call(client, auth, "/renew", renewed["plan_token"], request_id).json()
    assert again["pro_until"] == renewed["pro_until"] and len(again["history"]) == 2
    assert _call(client, auth, "/renew", renewed["plan_token"]).json()["error"]["code"] == "plan_renewal_not_open"

    # Replaying the older token renews from the same end date, never beyond it.
    replay = _call(client, auth, "/renew", token).json()
    assert replay["pro_until"] == renewed["pro_until"]
    assert datetime.fromisoformat(replay["pro_until"]) - (START + timedelta(days=24)) <= timedelta(days=37)


def test_expiry_returns_to_free_and_allows_a_new_purchase(client, enabled, clock):
    auth = _learner(client)
    token = _call(client, auth, "/purchase").json()["plan_token"]
    clock(days=30)
    expired = _get(client, auth, token).json()
    assert expired["plan"] == "free" and expired["expired"] and expired["days_left"] == 0
    assert datetime.fromisoformat(expired["pro_until"]) == START + timedelta(days=30)
    assert _call(client, auth, "/renew", token).json()["error"]["code"] == "plan_not_pro"
    again = _call(client, auth, "/purchase", token).json()
    assert again["plan"] == "pro" and len(again["history"]) == 2
    assert datetime.fromisoformat(again["pro_until"]) == START + timedelta(days=60)


def test_cancel_switches_to_free_once(client, enabled, clock):
    auth = _learner(client)
    token = _call(client, auth, "/purchase").json()["plan_token"]
    request_id = uuid4()
    cancelled = _call(client, auth, "/cancel", token, request_id).json()
    assert cancelled["plan"] == "free" and not cancelled["expired"] and cancelled["pro_until"] is None
    assert [item["kind"] for item in cancelled["history"]] == ["cancel", "purchase"]
    assert _call(client, auth, "/cancel", cancelled["plan_token"], request_id).json()["history"] == cancelled["history"]
    unchanged = _call(client, auth, "/cancel", cancelled["plan_token"]).json()
    assert unchanged["history"] == cancelled["history"] and unchanged["receipt"] is None
    assert _call(client, auth, "/cancel").json()["plan_token"] is None


def test_request_id_cannot_change_kind(client, enabled, clock):
    auth = _learner(client)
    request_id = uuid4()
    token = _call(client, auth, "/purchase", request_id=request_id).json()["plan_token"]
    reused = _call(client, auth, "/cancel", token, request_id)
    assert reused.status_code == 409 and reused.json()["error"]["code"] == "plan_request_reused"


def test_altered_foreign_or_unrelated_tokens_count_as_free(client, enabled, clock):
    auth = _learner(client)
    token = _call(client, auth, "/purchase").json()["plan_token"]
    head, body, signature = token.split(".")
    altered = f"{head}.{body}.{signature[:-2]}{'AA' if signature[-2:] != 'AA' else 'BB'}"
    secret = enabled.jwt_secret
    claims = jwt.decode(token, options={"verify_signature": False})
    with_jwt_key = jwt.encode(claims, secret, algorithm="HS256")
    access_token = auth["Authorization"].removeprefix("Bearer ")
    for candidate in (altered, with_jwt_key, access_token, "x" * (pro_plan.MAX_TOKEN_LENGTH + 1), "not-a-token"):
        assert _get(client, auth, candidate).json()["plan"] == "free"
    other = _learner(client, "other@test.dev")
    assert _get(client, other, token).json()["plan"] == "free"
    # Pro on the other account starts from Free, so it cannot reuse the first learner's days.
    assert _call(client, other, "/purchase", token).json()["history"][0]["kind"] == "purchase"


def test_history_is_capped(client, enabled, clock):
    auth = _learner(client)
    token = None
    for _ in range(pro_plan.HISTORY_LIMIT + 3):
        token = _call(client, auth, "/purchase", token).json()["plan_token"]
        token = _call(client, auth, "/cancel", token).json()["plan_token"]
    body = _get(client, auth, token).json()
    assert len(body["history"]) == pro_plan.HISTORY_LIMIT and body["history"][0]["kind"] == "cancel"


def test_request_validation(client, enabled):
    auth = _learner(client)
    url = "/api/v1/plan/purchase"
    assert client.post(url, headers=auth, json={"request_id": "nope"}).status_code == 422
    assert client.post(url, headers=auth, json={"request_id": str(uuid4()), "days": 365}).status_code == 422
    assert client.post(url, headers=auth, json={}).status_code == 422


def test_plan_calls_never_write_to_the_database(client, enabled, clock):
    auth = _learner(client)
    writes = []

    def record(conn, cursor, statement, *args):
        if statement.lstrip().split(" ", 1)[0].upper() in {"INSERT", "UPDATE", "DELETE", "MERGE", "TRUNCATE"}:
            writes.append(statement)

    engine = get_engine()
    event.listen(engine, "before_cursor_execute", record)
    try:
        token = _call(client, auth, "/purchase").json()["plan_token"]
        clock(days=25)
        token = _call(client, auth, "/renew", token).json()["plan_token"]
        _get(client, auth, token)
        _call(client, auth, "/cancel", token)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert writes == []
