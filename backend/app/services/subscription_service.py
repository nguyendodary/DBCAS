"""Free/Pro plans stored in the database.

Free allows FREE_MONTHLY_SESSION_LIMIT new sessions per Vietnam calendar month
(settings.free_monthly_session_limit). Both plans meter learner AI calls. Pro costs
PRO_PRICE_VND for PRO_DAYS days. Payment is simulated: no money moves and no
payment provider is called, but every purchase and renewal is a pro_purchase
row (the revenue the admin financial report sums), and account.plan /
account.pro_expires_at hold the current plan.

A purchase needs Free (or an expired Pro), a renewal opens only in the last
RENEW_WINDOW_DAYS days, and a request_id already recorded returns the same
result, so repeating a request never adds time. Cancelling switches back to
Free at once and closes every open purchase window (cancelled_at), so sessions
started afterwards count towards the Free allowance again.

Everything here is inactive unless settings.free_pro_enabled: the plan API
answers 404 and no session limit applies.
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Optional
from uuid import UUID

from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session

from ..config import Settings, get_settings
from ..errors import AppError
from ..models import Account, AssessmentSession, ProPurchase
from ..repositories import SecurityRepository
from .llm.allowance import usage

PRO_PRICE_VND = 99_000
PRO_DAYS = 30
RENEW_WINDOW_DAYS = 7
HISTORY_LIMIT = 20
VIETNAM_TIME = timezone(timedelta(hours=7))


def now() -> datetime:
    """The server clock; tests replace it."""
    return datetime.now(timezone.utc)


def _active_until(account: Account, moment: datetime) -> Optional[datetime]:
    until = account.pro_expires_at
    return until if account.plan == "pro" and until is not None and until > moment else None


def effective_plan(account: Account, moment: datetime) -> str:
    return "pro" if _active_until(account, moment) else "free"


def _month_bounds(moment: datetime) -> tuple[datetime, datetime]:
    local = moment.astimezone(VIETNAM_TIME)
    beginning = local.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    following = (beginning.replace(year=beginning.year + 1, month=1)
                 if beginning.month == 12 else beginning.replace(month=beginning.month + 1))
    return beginning.astimezone(timezone.utc), following.astimezone(timezone.utc)


def free_sessions_used(db: Session, account_id: int, moment: datetime) -> int:
    """Sessions started while Free during the Vietnam calendar month of moment.

    A session started inside a purchase window (purchased_at up to the earlier
    of expires_at and cancelled_at) was started as Pro and does not count.
    """
    start, end = _month_bounds(moment)
    window_end = func.least(ProPurchase.expires_at, func.coalesce(ProPurchase.cancelled_at, ProPurchase.expires_at))
    started_as_pro = exists(select(ProPurchase.purchase_id).where(
        ProPurchase.account_id == account_id,
        ProPurchase.purchased_at <= AssessmentSession.started_at,
        AssessmentSession.started_at < window_end,
    ))
    return db.scalar(select(func.count()).select_from(AssessmentSession).where(
        AssessmentSession.learner_id == account_id,
        AssessmentSession.started_at >= start,
        AssessmentSession.started_at < end,
        ~started_as_pro,
    )) or 0


def _lock(db: Session, account: Account) -> Account:
    """One per-account transaction lock held through the caller's commit."""
    SecurityRepository(db).lock(f"plan-session:{account.account_id}")
    # Permit the independent cost recorder to acquire its FK key-share lock.
    return db.get(Account, account.account_id, with_for_update={"key_share": True}, populate_existing=True)


def require_new_session(db: Session, account: Account, settings: Optional[Settings] = None,
                        *, ai_generation=False) -> None:
    """Check plan and allowance under the same lock as purchase/cancellation."""
    settings = settings or get_settings()
    if not settings.free_pro_enabled:
        return
    current = _lock(db, account)
    moment = now()
    if effective_plan(current, moment) == "pro":
        return
    if ai_generation:
        raise AppError(403, "pro_required", "AI question generation requires an active Pro plan")
    limit = settings.free_monthly_session_limit
    if free_sessions_used(db, current.account_id, moment) >= limit:
        raise AppError(403, "free_limit_reached",
                       f"The {limit} free sessions for this month are used. Upgrade to Pro or wait until next month.",
                       details={"free_limit": limit})


# ------------------------------------------------------------------ plan API


def _payment(kind: str, amount: int, at: datetime, pro_until: Optional[datetime]) -> dict:
    return {"kind": kind, "amount_vnd": amount, "at": at, "pro_until": pro_until}


def _row_payment(row: ProPurchase) -> dict:
    return _payment(row.kind, row.amount_vnd, row.purchased_at, row.expires_at)


def _history(db: Session, account_id: int) -> list[dict]:
    rows = db.scalars(select(ProPurchase).where(ProPurchase.account_id == account_id)
                      .order_by(ProPurchase.purchased_at.desc(), ProPurchase.purchase_id.desc())
                      .limit(HISTORY_LIMIT))
    entries, cancels = [], set()
    for row in rows:
        if row.cancelled_at is not None and row.cancelled_at not in cancels:
            cancels.add(row.cancelled_at)
            entries.append(_payment("cancel", 0, row.cancelled_at, None))
        entries.append(_row_payment(row))
    entries.sort(key=lambda entry: entry["at"], reverse=True)
    return entries[:HISTORY_LIMIT]


def view(db: Session, account: Account, settings: Settings, receipt: Optional[dict] = None) -> dict:
    moment = now()
    until = _active_until(account, moment)
    opens = until - timedelta(days=RENEW_WINDOW_DAYS) if until else None
    used = free_sessions_used(db, account.account_id, moment)
    limit = settings.free_monthly_session_limit
    return {
        **usage(db, account.account_id, moment, settings),
        "plan": "pro" if until else "free",
        "pro_until": until or account.pro_expires_at,
        "expired": until is None and account.pro_expires_at is not None,
        "days_left": math.ceil((until - moment).total_seconds() / 86_400) if until else 0,
        "can_renew": until is not None and moment >= opens,
        "renew_opens_at": opens,
        "price_vnd": PRO_PRICE_VND,
        "pro_days": PRO_DAYS,
        "free_limit": limit,
        "free_used": used,
        "free_remaining": max(0, limit - used),
        "history": _history(db, account.account_id),
        "receipt": receipt,
    }


def _previous(db: Session, account: Account, request_id: UUID, kind: str) -> Optional[ProPurchase]:
    row = db.scalar(select(ProPurchase).where(ProPurchase.checkout_request_id == request_id))
    if row is not None and (row.account_id != account.account_id or row.kind != kind):
        raise AppError(409, "plan_request_reused", "This request was already used for another plan change")
    return row


def _record(db: Session, account: Account, request_id: UUID, kind: str, until: datetime, moment: datetime) -> dict:
    account.plan = "pro"
    account.pro_expires_at = until
    row = ProPurchase(account_id=account.account_id, kind=kind, amount_vnd=PRO_PRICE_VND,
                      checkout_request_id=request_id, simulated=True,
                      purchased_at=moment, expires_at=until)
    db.add(row)
    db.flush()
    return _row_payment(row)


def purchase(db: Session, account: Account, request_id: UUID) -> Optional[dict]:
    """Free (or expired Pro) -> Pro for PRO_DAYS days."""
    current = _lock(db, account)
    previous = _previous(db, current, request_id, "purchase")
    if previous is not None:
        return _row_payment(previous)
    moment = now()
    if _active_until(current, moment):
        raise AppError(409, "plan_already_pro", "Pro is already active")
    return _record(db, current, request_id, "purchase", moment + timedelta(days=PRO_DAYS), moment)


def renew(db: Session, account: Account, request_id: UUID) -> Optional[dict]:
    """Add PRO_DAYS days to an active Pro inside its last RENEW_WINDOW_DAYS."""
    current = _lock(db, account)
    previous = _previous(db, current, request_id, "renewal")
    if previous is not None:
        return _row_payment(previous)
    moment = now()
    until = _active_until(current, moment)
    if until is None:
        raise AppError(409, "plan_not_pro", "Pro is not active")
    opens = until - timedelta(days=RENEW_WINDOW_DAYS)
    if moment < opens:
        raise AppError(409, "plan_renewal_not_open", "Renewal opens in the last days of Pro",
                       details={"renew_opens_at": opens.isoformat()})
    return _record(db, current, request_id, "renewal", until + timedelta(days=PRO_DAYS), moment)


def cancel(db: Session, account: Account, request_id: UUID) -> Optional[dict]:
    """Back to Free at once; already Free changes nothing."""
    current = _lock(db, account)
    _previous(db, current, request_id, "cancel")  # an id used for a payment cannot cancel
    moment = now()
    if _active_until(current, moment) is None:
        return None
    for row in db.scalars(select(ProPurchase).where(
            ProPurchase.account_id == current.account_id,
            ProPurchase.cancelled_at.is_(None),
            ProPurchase.expires_at > moment)):
        row.cancelled_at = max(moment, row.purchased_at)
    current.plan = "free"
    current.pro_expires_at = None
    db.flush()
    return _payment("cancel", 0, moment, None)
