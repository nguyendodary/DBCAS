"""Free/Pro plans kept by the browser as a token the API signs.

Pro costs PRO_PRICE_VND for PRO_DAYS days. Payment is simulated: no money
moves, no payment provider is called and nothing is written to the database.
The API signs the learner's plan state (when Pro ends and the latest payments)
with a key derived from JWT_SECRET. The browser keeps that token per account
and sends it back in the X-Plan-Token header; a token that was altered, that
belongs to another account or cannot be read counts as Free.

Repeated requests cannot add time. A purchase needs Free, a renewal opens only
in the last RENEW_WINDOW_DAYS days, and a request_id already in the history
returns the same result. Whatever token a client replays, Pro therefore never
ends more than PRO_DAYS + RENEW_WINDOW_DAYS days from now.
"""

from __future__ import annotations

import hashlib
import hmac
import math
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Optional
from uuid import UUID

import jwt

from ..config import Settings
from ..errors import AppError

PRO_PRICE_VND = 99_000
PRO_DAYS = 30
RENEW_WINDOW_DAYS = 7
HISTORY_LIMIT = 20
MAX_TOKEN_LENGTH = 8192
TOKEN_TYPE = "pro_plan"
_DAY = 86_400
_KINDS = {"purchase", "renewal", "cancel"}
_ENTRY_KEYS = {"id", "kind", "amount_vnd", "at", "pro_until"}


def now() -> datetime:
    """The server clock; tests replace it."""
    return datetime.now(timezone.utc)


@dataclass
class PlanState:
    pro_until: Optional[int] = None  # epoch seconds
    history: list[dict] = field(default_factory=list)


def _key(settings: Settings) -> bytes:
    # Bound to this purpose, so a plan token never verifies as an access token.
    return hmac.new(settings.jwt_secret.encode("utf-8"), b"dbcas-pro-plan-v1", hashlib.sha256).digest()


def _timestamp() -> int:
    return int(now().timestamp())


def _entry_valid(entry) -> bool:
    return (
        isinstance(entry, dict)
        and set(entry) == _ENTRY_KEYS
        and isinstance(entry["id"], str)
        and 0 < len(entry["id"]) <= 64
        and entry["kind"] in _KINDS
        and type(entry["amount_vnd"]) is int
        and entry["amount_vnd"] >= 0
        and type(entry["at"]) is int
        and (entry["pro_until"] is None or type(entry["pro_until"]) is int)
    )


def read(token: Optional[str], account_id: int, settings: Settings) -> PlanState:
    """The signed state, or Free for a missing, altered or foreign token."""
    if not token or len(token) > MAX_TOKEN_LENGTH:
        return PlanState()
    try:
        claims = jwt.decode(token, _key(settings), algorithms=["HS256"], options={"require": ["typ", "sub"]})
    except jwt.PyJWTError:
        return PlanState()
    until, history = claims.get("pro_until"), claims.get("history")
    if (
        claims["typ"] != TOKEN_TYPE
        or claims["sub"] != str(account_id)
        or not (until is None or type(until) is int)
        or not isinstance(history, list)
        or len(history) > HISTORY_LIMIT
        or not all(_entry_valid(entry) for entry in history)
    ):
        return PlanState()
    return PlanState(until, history)


def sign(state: PlanState, account_id: int, settings: Settings) -> Optional[str]:
    if state.pro_until is None and not state.history:
        return None
    claims = {"typ": TOKEN_TYPE, "sub": str(account_id), "pro_until": state.pro_until,
              "history": state.history[-HISTORY_LIMIT:]}
    return jwt.encode(claims, _key(settings), algorithm="HS256")


def _moment(value: Optional[int]) -> Optional[datetime]:
    return None if value is None else datetime.fromtimestamp(value, timezone.utc)


def _payment(entry: dict) -> dict:
    return {"kind": entry["kind"], "amount_vnd": entry["amount_vnd"], "at": _moment(entry["at"]),
            "pro_until": _moment(entry["pro_until"])}


def view(state: PlanState, account_id: int, settings: Settings, receipt: Optional[dict] = None) -> dict:
    current = _timestamp()
    until = state.pro_until
    active = until is not None and until > current
    opens = until - RENEW_WINDOW_DAYS * _DAY if active else None
    return {
        "plan": "pro" if active else "free",
        "pro_until": _moment(until),
        "expired": until is not None and not active,
        "days_left": math.ceil((until - current) / _DAY) if active else 0,
        "can_renew": active and current >= opens,
        "renew_opens_at": _moment(opens),
        "price_vnd": PRO_PRICE_VND,
        "pro_days": PRO_DAYS,
        "history": [_payment(entry) for entry in reversed(state.history)],
        "receipt": _payment(receipt) if receipt else None,
        "plan_token": sign(state, account_id, settings),
    }


def _previous(state: PlanState, request_id: str, kind: str) -> Optional[dict]:
    entry = next((item for item in state.history if item["id"] == request_id), None)
    if entry is not None and entry["kind"] != kind:
        raise AppError(409, "plan_request_reused", "This request was already used for another plan change")
    return entry


def _record(state: PlanState, request_id: str, kind: str, until: Optional[int], amount: int):
    entry = {"id": request_id, "kind": kind, "amount_vnd": amount, "at": _timestamp(), "pro_until": until}
    return PlanState(until, [*state.history, entry][-HISTORY_LIMIT:]), entry


def _active(state: PlanState) -> bool:
    return state.pro_until is not None and state.pro_until > _timestamp()


def purchase(state: PlanState, request_id: UUID):
    """Free (or expired Pro) -> Pro for PRO_DAYS days."""
    previous = _previous(state, str(request_id), "purchase")
    if previous is not None:
        return state, previous
    if _active(state):
        raise AppError(409, "plan_already_pro", "Pro is already active")
    return _record(state, str(request_id), "purchase", _timestamp() + PRO_DAYS * _DAY, PRO_PRICE_VND)


def renew(state: PlanState, request_id: UUID):
    """Add PRO_DAYS days to an active Pro inside its last RENEW_WINDOW_DAYS."""
    previous = _previous(state, str(request_id), "renewal")
    if previous is not None:
        return state, previous
    if not _active(state):
        raise AppError(409, "plan_not_pro", "Pro is not active")
    if state.pro_until - _timestamp() > RENEW_WINDOW_DAYS * _DAY:
        opens = _moment(state.pro_until - RENEW_WINDOW_DAYS * _DAY)
        raise AppError(409, "plan_renewal_not_open", "Renewal opens in the last days of Pro",
                       details={"renew_opens_at": opens.isoformat()})
    return _record(state, str(request_id), "renewal", state.pro_until + PRO_DAYS * _DAY, PRO_PRICE_VND)


def cancel(state: PlanState, request_id: UUID):
    """Back to Free at once; already Free changes nothing."""
    previous = _previous(state, str(request_id), "cancel")
    if previous is not None:
        return state, previous
    if not _active(state):
        return state, None
    return _record(state, str(request_id), "cancel", None, 0)
