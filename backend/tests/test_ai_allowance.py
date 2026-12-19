"""Exercise the real retry loop and separate database transactions without paid calls."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Barrier

import httpx
import pytest
from sqlalchemy import select

from app.config import Settings
from app.models import Account, OperatingCost
from app.services.llm import ChatCompletionsProvider, ChatMessage, LLMError, LLMService
from app.services.llm.allowance import usage
from app.services.llm.costs import make_cost_observer
from app.services.llm.service import for_learner
from app.services.subscription_service import require_new_session

NOW = datetime(2026, 12, 19, 16, 59, tzinfo=timezone.utc)


def learner(db, email="ai-credit@test.dev"):
    user = Account(email=email, password_hash="test", plan="pro", pro_expires_at=NOW + timedelta(days=30))
    db.add(user)
    db.commit()
    return user


def service(db, handler, *, limit=2, rate=0.1, clock=lambda: NOW, cache=None, enabled=True):
    settings = Settings(free_pro_enabled=enabled, ai_daily_credits=limit, llm_input_usd_per_million=rate,
                        llm_output_usd_per_million=1, demo_usd_to_vnd=26000)
    provider = ChatCompletionsProvider("https://ai.example/v1", "test-key",
        transport=httpx.MockTransport(handler), sleeper=lambda _: None, max_retries=1,
        on_attempt=make_cost_observer(db.get_bind(), settings, clock=clock))
    return LLMService(settings, provider=provider, cache=cache), settings


def call(llm, account_id, tokens=100):
    scoped = for_learner(llm, account_id).with_budget(max_retries=1)
    return scoped.generate_structured("ai_practice", [ChatMessage("user", "question")], max_tokens=tokens)


def success(request):
    assert b"account_id" not in request.content
    return httpx.Response(200, json={"usage": {"prompt_tokens": 30, "completion_tokens": 10},
                                    "choices": [{"message": {"content": '{"ok":true}'}}]})


def test_refund_isolation_reset_and_oversized_request(db_session):
    db = db_session
    one, two = learner(db), learner(db, "second@test.dev")
    moment = [NOW]
    llm, settings = service(db, success, clock=lambda: moment[0])
    require_new_session(db, one, settings)
    with pytest.raises(LLMError, match="credits"):
        call(llm, one.account_id, 2000)
    assert db.scalar(select(OperatingCost)) is None
    assert call(llm, one.account_id, 600)["ok"]  # two credits reserved, one consumed
    assert usage(db, one.account_id, NOW, settings)["ai_credits_remaining"] == 1
    assert call(llm, one.account_id)["ok"]
    with pytest.raises(LLMError, match="credits"):
        call(llm, one.account_id)
    assert call(llm, two.account_id)["ok"]
    assert usage(db, one.account_id, NOW, settings)["ai_reset_at"] == NOW + timedelta(minutes=1)
    moment[0] += timedelta(minutes=1)
    assert call(llm, one.account_id)["ok"]
    assert list(db.scalars(select(OperatingCost.account_id).order_by(OperatingCost.cost_id))) == [
        one.account_id, one.account_id, two.account_id, one.account_id]


@pytest.mark.parametrize("daily, monthly", [(1, 10), (10, 1)])
def test_concurrent_calls_share_one_credit(db_session, daily, monthly):
    user_id = learner(db_session).account_id
    llm, settings = service(db_session, success, limit=daily)
    settings.ai_monthly_credits = monthly
    barrier = Barrier(4)

    def run(_):
        barrier.wait(timeout=10)
        try:
            return call(llm, user_id)["ok"]
        except LLMError as exc:
            assert exc.code == LLMError.RATE_LIMITED
            return False

    with ThreadPoolExecutor(max_workers=4) as pool:
        assert sum(pool.map(run, range(4))) == 1
    assert len(list(db_session.scalars(select(OperatingCost)))) == 1


def test_retry_must_reserve_again_and_unknown_usage_stays_charged(db_session):
    user_id = learner(db_session).account_id
    sent = []

    def retry(request):
        sent.append(request)
        return httpx.Response(429, json={"error": "limited"})

    llm, settings = service(db_session, retry, limit=1)
    with pytest.raises(LLMError, match="credits"):
        call(llm, user_id)
    assert len(sent) == 1
    assert usage(db_session, user_id, NOW, settings)["ai_credits_remaining"] == 0
    assert db_session.scalar(select(OperatingCost)).amount_usd is None


def test_missing_prices_no_paid_call_cache_and_disabled_plans(db_session):
    user_id = learner(db_session).account_id
    llm, _ = service(db_session, success, rate=0)
    with pytest.raises(LLMError, match="pricing"):
        call(llm, user_id)
    class Cache:
        def find(self, key):
            return {"ok": True}

    cached, settings = service(db_session, success, cache=Cache())
    assert call(cached, user_id)["ok"]
    assert db_session.scalar(select(OperatingCost)) is None
    disabled, _ = service(db_session, success, rate=0, enabled=False)
    assert call(disabled, user_id)["ok"]
    assert usage(db_session, user_id, NOW, settings)["ai_credits_remaining"] == 2


def test_mode_two_enforced_before_generation_and_bypassed_only_when_plans_off(db_session, monkeypatch):
    from app.errors import AppError
    from app.services import practice_service, subscription_service
    from test_ai_adaptive_practice import _payload
    from test_learner_practice import fixture

    _, user, concepts = fixture(db_session)
    settings = Settings(free_pro_enabled=True)
    monkeypatch.setattr(subscription_service, "get_settings", lambda: settings)
    with pytest.raises(AppError) as error:
        practice_service.start(db_session, user, _payload(concepts[0]))
    assert error.value.status_code == 403 and error.value.code == "pro_required"
    require_new_session(db_session, user, settings, ai_generation=False)
    require_new_session(db_session, user, Settings(free_pro_enabled=False), ai_generation=True)


def test_missing_learner_for_metered_request_is_blocked(db_session):
    llm, _ = service(db_session, success)
    with pytest.raises(LLMError, match="Missing learner"):
        llm.generate_structured("attempt_evaluation", [ChatMessage("user", "question")], max_tokens=100)
    assert db_session.scalar(select(OperatingCost)) is None


def test_pro_mode_two_uses_bank_after_last_credit_without_http(db_session, monkeypatch):
    from app.models import SelectionLog
    from app.services import practice_service, subscription_service
    from test_ai_adaptive_practice import _payload
    from test_learner_practice import fixture

    _, user, concepts = fixture(db_session)
    user.plan = "pro"
    user.pro_expires_at = NOW + timedelta(days=30)
    db_session.commit()
    sent = []

    def respond(request):
        sent.append(request)
        return success(request)

    llm, settings = service(db_session, respond, limit=1)
    settings.llm_api_key = "test-only"
    settings.llm_base_url = "https://ai.example/v1"
    settings.llm_model = "metered"
    monkeypatch.setattr(subscription_service, "get_settings", lambda: settings)
    monkeypatch.setattr(subscription_service, "now", lambda: NOW)
    assert call(llm, user.account_id)["ok"]
    assert subscription_service.view(db_session, user, settings)["ai_credits_remaining"] == 0
    state = practice_service.start(db_session, user, _payload(concepts[0]), llm=llm, locale="en")
    assert state.current_question.source == "bank"
    log = db_session.scalar(select(SelectionLog).where(SelectionLog.session_id == state.session_id))
    assert log.decision_detail["fallback_reason"] == LLMError.RATE_LIMITED
    assert len(sent) == 1


def test_plan_change_and_expiry_keep_usage(db_session):
    user = learner(db_session)
    llm, settings = service(db_session, success, limit=100)
    user.plan = "free"
    db_session.commit()

    def balance():
        data = usage(db_session, user.account_id, NOW, settings)
        return data["ai_credits_remaining"], data["ai_monthly_remaining"]

    assert balance() == (10, 100)
    assert call(llm, user.account_id)["ok"]
    user.plan = "pro"
    db_session.commit()
    assert balance() == (99, 2999)
    user.pro_expires_at = NOW
    db_session.commit()
    assert balance() == (9, 99)


def test_month_limit_survives_midnight_and_resets_at_vietnam_new_year(db_session):
    user = learner(db_session)
    user.plan = "free"
    db_session.commit()
    moment = [NOW.replace(day=30)]
    llm, settings = service(db_session, success, clock=lambda: moment[0])
    settings.free_ai_monthly_credits = 1
    assert call(llm, user.account_id)["ok"]
    moment[0] += timedelta(days=1)
    data = usage(db_session, user.account_id, moment[0], settings)
    assert data["ai_credits_remaining"] == data["ai_monthly_remaining"] == 0
    assert data["ai_monthly_reset_at"] == moment[0] + timedelta(minutes=1)
    with pytest.raises(LLMError, match="monthly"):
        call(llm, user.account_id)
    moment[0] += timedelta(minutes=1)
    assert call(llm, user.account_id)["ok"]


@pytest.mark.parametrize("last_day", [False, True])
def test_late_refund_respects_both_periods(db_session, last_day):
    from app.services.llm.allowance import reserve

    uid = learner(db_session).account_id
    _, settings = service(db_session, success)
    start = NOW.replace(day=31) if last_day else NOW
    def hold(moment):
        return reserve(db_session.get_bind(), settings, uid, {"max_tokens": 600},
                       deepseek=False, clock=lambda: moment)
    settle = hold(start)
    tomorrow = start + timedelta(minutes=1)
    hold(tomorrow)
    settle(db_session, 0)
    db_session.commit()
    data = usage(db_session, uid, tomorrow, settings)
    assert data["ai_credits_remaining"] == 0
    assert data["ai_monthly_remaining"] == (2998 if last_day else 2997)
