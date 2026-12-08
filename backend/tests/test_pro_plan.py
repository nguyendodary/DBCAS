"""Free/Pro plan API: plan state and simulated payments stored in the database."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from app.config import get_settings
from app.main import app
from app.models import Account, AccountRole, ProPurchase, Role, UserProfile
from app.security import hash_password
from app.services import subscription_service

START = datetime(2026, 12, 1, 3, 0, tzinfo=timezone.utc)


@pytest.fixture()
def clock(monkeypatch):
    moment = {"now": START}
    monkeypatch.setattr(subscription_service, "now", lambda: moment["now"])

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


def _call(client, auth, path="", request_id=None, method="post"):
    if method == "get":
        return client.get(f"/api/v1/plan{path}", headers=auth)
    return client.post(f"/api/v1/plan{path}", headers=auth, json={"request_id": str(request_id or uuid4())})


def _get(client, auth):
    return _call(client, auth, method="get")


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


def test_free_status_allowance_and_the_offer(client, enabled, clock):
    body = _get(client, _learner(client)).json()
    assert body["plan"] == "free" and body["pro_until"] is None and not body["expired"]
    assert (body["price_vnd"], body["pro_days"], body["history"]) == (99000, 30, [])
    assert (body["free_limit"], body["free_used"], body["free_remaining"]) == (10, 0, 10)
    assert "plan_token" not in body


def test_purchase_then_status_and_repeated_confirmation(client, enabled, clock, db_session):
    auth = _learner(client)
    request_id = uuid4()
    bought = _call(client, auth, "/purchase", request_id=request_id).json()
    assert bought["plan"] == "pro" and bought["days_left"] == 30 and not bought["can_renew"]
    assert datetime.fromisoformat(bought["pro_until"]) == START + timedelta(days=30)
    assert bought["receipt"] == {"kind": "purchase", "amount_vnd": 99000, "at": bought["history"][0]["at"],
                                 "pro_until": bought["pro_until"]}
    assert _get(client, auth).json()["plan"] == "pro"

    clock(minutes=5)
    again = _call(client, auth, "/purchase", request_id).json()
    assert again["pro_until"] == bought["pro_until"] and len(again["history"]) == 1
    assert again["receipt"] == bought["receipt"]

    other = _call(client, auth, "/purchase")
    assert other.status_code == 409 and other.json()["error"]["code"] == "plan_already_pro"
    rows = list(db_session.scalars(select(ProPurchase)))
    assert len(rows) == 1 and rows[0].amount_vnd == 99000 and rows[0].simulated and rows[0].kind == "purchase"
    account = db_session.get(Account, rows[0].account_id)
    assert account.plan == "pro" and account.pro_expires_at == START + timedelta(days=30)


def test_renewal_window_and_no_stacking(client, enabled, clock):
    auth = _learner(client)
    _call(client, auth, "/purchase")
    early = _call(client, auth, "/renew")
    assert early.status_code == 409 and early.json()["error"]["code"] == "plan_renewal_not_open"
    assert early.json()["error"]["details"]["renew_opens_at"] == (START + timedelta(days=23)).isoformat()

    clock(days=24)
    status = _get(client, auth).json()
    assert status["can_renew"] and status["days_left"] == 6
    request_id = uuid4()
    renewed = _call(client, auth, "/renew", request_id).json()
    assert datetime.fromisoformat(renewed["pro_until"]) == START + timedelta(days=60)
    assert renewed["receipt"]["kind"] == "renewal" and renewed["receipt"]["amount_vnd"] == 99000
    again = _call(client, auth, "/renew", request_id).json()
    assert again["pro_until"] == renewed["pro_until"] and len(again["history"]) == 2
    assert _call(client, auth, "/renew").json()["error"]["code"] == "plan_renewal_not_open"


def test_expiry_returns_to_free_and_allows_a_new_purchase(client, enabled, clock):
    auth = _learner(client)
    _call(client, auth, "/purchase")
    clock(days=30)
    expired = _get(client, auth).json()
    assert expired["plan"] == "free" and expired["expired"] and expired["days_left"] == 0
    assert datetime.fromisoformat(expired["pro_until"]) == START + timedelta(days=30)
    assert _call(client, auth, "/renew").json()["error"]["code"] == "plan_not_pro"
    again = _call(client, auth, "/purchase").json()
    assert again["plan"] == "pro" and len(again["history"]) == 2
    assert datetime.fromisoformat(again["pro_until"]) == START + timedelta(days=60)


def test_cancel_switches_to_free_once(client, enabled, clock):
    auth = _learner(client)
    _call(client, auth, "/purchase")
    clock(hours=1)
    request_id = uuid4()
    cancelled = _call(client, auth, "/cancel", request_id).json()
    assert cancelled["plan"] == "free" and not cancelled["expired"] and cancelled["pro_until"] is None
    assert cancelled["receipt"]["kind"] == "cancel"
    assert [item["kind"] for item in cancelled["history"]] == ["cancel", "purchase"]
    repeated = _call(client, auth, "/cancel", request_id).json()
    assert repeated["history"] == cancelled["history"] and repeated["receipt"] is None


def test_request_id_cannot_change_kind_or_account(client, enabled, clock):
    auth = _learner(client)
    request_id = uuid4()
    _call(client, auth, "/purchase", request_id=request_id)
    reused = _call(client, auth, "/cancel", request_id)
    assert reused.status_code == 409 and reused.json()["error"]["code"] == "plan_request_reused"
    other = _call(client, _learner(client, "other@test.dev"), "/purchase", request_id)
    assert other.status_code == 409 and other.json()["error"]["code"] == "plan_request_reused"


def test_history_is_capped(client, enabled, clock):
    auth = _learner(client)
    for _ in range(subscription_service.HISTORY_LIMIT + 3):
        _call(client, auth, "/purchase")
        clock(minutes=1)
        _call(client, auth, "/cancel")
        clock(minutes=1)
    body = _get(client, auth).json()
    assert len(body["history"]) == subscription_service.HISTORY_LIMIT and body["history"][0]["kind"] == "cancel"


def test_request_validation(client, enabled):
    auth = _learner(client)
    url = "/api/v1/plan/purchase"
    assert client.post(url, headers=auth, json={"request_id": "nope"}).status_code == 422
    assert client.post(url, headers=auth, json={"request_id": str(uuid4()), "days": 365}).status_code == 422
    assert client.post(url, headers=auth, json={}).status_code == 422


def test_each_payment_is_one_simulated_row(client, enabled, clock, db_session):
    auth = _learner(client)
    _call(client, auth, "/purchase")
    clock(days=25)
    _call(client, auth, "/renew")
    _call(client, auth, "/cancel")
    rows = list(db_session.scalars(select(ProPurchase).order_by(ProPurchase.purchase_id)))
    assert [row.kind for row in rows] == ["purchase", "renewal"]
    assert all(row.simulated and row.amount_vnd == 99000 for row in rows)
    assert all(row.cancelled_at == START + timedelta(days=25) for row in rows)
    assert db_session.scalar(select(func.count()).select_from(ProPurchase)) == 2
