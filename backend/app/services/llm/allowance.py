"""Daily and monthly learner AI credits shared across HTTP workers and grading jobs."""
from datetime import timedelta, timezone
from decimal import Decimal, ROUND_CEILING
import json

from sqlalchemy import func
from sqlalchemy.orm import Session

from ...models import Account, SystemSetting
from ...repositories import SecurityRepository
from .errors import LLMError

VND_PER_CREDIT = Decimal(12)
VIETNAM = timezone(timedelta(hours=7))


def _key(account_id):
    return f"ai-credits:{account_id}"


def _day(moment):
    return moment.astimezone(VIETNAM).date().isoformat()


def _counts(row, day):
    value = row.value if row else {}
    previous = value.get("day", "")
    daily = value["used"] if previous == day else 0
    # A balance saved before monthly tracking contains just the last day's usage.
    monthly = value.get("monthly", value.get("used", 0)) if previous[:7] == day[:7] else 0
    return daily, monthly


def usage(db, account_id, moment, settings):
    from ..subscription_service import effective_plan, _month_bounds

    account = db.get(Account, account_id)
    if account is None:
        raise LLMError(LLMError.UNAVAILABLE, "Unknown learner for AI accounting")
    limits = {
        "free": {"daily": settings.free_ai_daily_credits, "monthly": settings.free_ai_monthly_credits},
        "pro": {"daily": settings.ai_daily_credits, "monthly": settings.ai_monthly_credits},
    }
    cap = limits[effective_plan(account, moment)]
    row = db.get(SystemSetting, _key(account_id), populate_existing=True)
    daily, monthly = _counts(row, _day(moment))
    month_left = max(0, cap["monthly"] - monthly)
    return {
        "ai_limits": limits,
        "ai_daily_credits": cap["daily"],
        "ai_credits_remaining": max(0, min(cap["daily"] - daily, month_left)),
        "ai_monthly_credits": cap["monthly"],
        "ai_monthly_remaining": month_left,
        "ai_monthly_reset_at": _month_bounds(moment)[1],
        "ai_reset_at": (moment.astimezone(VIETNAM) + timedelta(days=1)).replace(
            hour=0, minute=0, second=0, microsecond=0),
    }


def _credits(usd, settings):
    cost = usd * settings.demo_usd_to_vnd / VND_PER_CREDIT
    return max(1, int(cost.to_integral_value(rounding=ROUND_CEILING)))


def reserve(bind, settings, account_id, body, *, deepseek, clock=None):
    """Commit a conservative charge before sending. No lock spans HTTP."""
    output = body.get("max_completion_tokens", body.get("max_tokens"))
    rates = [Decimal(str(rate)) for rate in (
        settings.llm_input_usd_per_million, settings.llm_output_usd_per_million)]
    if not output or any(not rate.is_finite() or rate <= 0 for rate in rates):
        raise LLMError(LLMError.UNAVAILABLE, "AI pricing or completion limit unavailable")
    # Include the actual schema, message serialization and framing overhead.
    size = len(json.dumps(body, ensure_ascii=False).encode("utf-8")) + 256
    factor = Decimal(1)
    if deepseek:
        rates[0] = max(rates[0], Decimal(str(settings.llm_cache_hit_usd_per_million)))
        factor = Decimal(str(settings.llm_peak_multiplier))
    estimate = (size * rates[0] + output * rates[1]) * factor / Decimal(1_000_000)
    held = _credits(estimate, settings)
    key = _key(account_id)
    with Session(bind=bind) as db:
        SecurityRepository(db).lock(key)
        moment = clock() if clock else db.scalar(func.clock_timestamp())
        day = _day(moment)
        balance = usage(db, account_id, moment, settings)
        if held > balance["ai_monthly_remaining"]:
            raise LLMError(LLMError.RATE_LIMITED, "Insufficient monthly AI credits")
        if held > balance["ai_credits_remaining"]:
            raise LLMError(LLMError.RATE_LIMITED, "Insufficient daily AI credits")
        row = db.get(SystemSetting, key)
        used, monthly = _counts(row, day)
        if row is None:
            row = SystemSetting(setting_key=key)
            db.add(row)
        row.value = {"day": day, "used": used + held, "monthly": monthly + held}
        row.updated_at = func.now()
        db.commit()

    def settle(db, amount):
        # Unknown usage or a crashed worker keeps the reservation. Never
        # refund yesterday's request against a new day's balance.
        if amount is None:
            return
        SecurityRepository(db).lock(key)
        row = db.get(SystemSetting, key)
        if row and row.value["day"][:7] == day[:7]:
            delta = _credits(amount, settings) - held
            value = dict(row.value)
            value["monthly"] += delta
            if value["day"] == day:
                value["used"] += delta
            row.value = value
            row.updated_at = func.now()

    return settle
