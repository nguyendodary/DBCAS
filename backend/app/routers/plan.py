"""Free/Pro plan API; see services/subscription_service.py. Learners only."""

from datetime import datetime
from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from ..config import Settings, get_settings
from ..db import get_db
from ..deps import LearnerOnly
from ..errors import AppError
from ..models import Account
from ..services import subscription_service


def _enabled(settings: Settings = Depends(get_settings)) -> None:
    if not settings.free_pro_enabled:
        raise AppError(404, "plan_unavailable", "Plans are not available on this server")


router = APIRouter(prefix="/plan", tags=["plan"], dependencies=[Depends(_enabled)])


class PlanChange(BaseModel):
    """A client-generated id; repeating it repeats the same result."""

    model_config = ConfigDict(extra="forbid")
    request_id: UUID


class PlanPayment(BaseModel):
    kind: Literal["purchase", "renewal", "cancel"]
    amount_vnd: int
    at: datetime
    pro_until: Optional[datetime] = None


class CreditLimits(BaseModel):
    daily: int
    monthly: int


class PlanStatus(BaseModel):
    plan: Literal["free", "pro"]
    pro_until: Optional[datetime] = None
    expired: bool
    days_left: int
    can_renew: bool
    renew_opens_at: Optional[datetime] = None
    price_vnd: int
    pro_days: int
    free_limit: int
    free_used: int
    free_remaining: int
    ai_daily_credits: int
    ai_credits_remaining: int
    ai_reset_at: datetime
    ai_monthly_credits: int
    ai_monthly_remaining: int
    ai_monthly_reset_at: datetime
    ai_limits: dict[Literal["free", "pro"], CreditLimits]
    history: list[PlanPayment]
    receipt: Optional[PlanPayment] = None


@router.get("", response_model=PlanStatus)
def current_plan(account: Account = LearnerOnly, db: Session = Depends(get_db),
                 settings: Settings = Depends(get_settings)):
    """The learner's plan, Free allowance, Pro end date, renewal window and payments."""
    return subscription_service.view(db, account, settings)


def _change(step):
    def handler(payload: PlanChange, account: Account = LearnerOnly, db: Session = Depends(get_db),
                settings: Settings = Depends(get_settings)):
        receipt = step(db, account, payload.request_id)
        db.commit()
        current = db.get(Account, account.account_id, populate_existing=True)
        return subscription_service.view(db, current, settings, receipt)
    return handler


router.add_api_route("/purchase", _change(subscription_service.purchase), methods=["POST"],
                     response_model=PlanStatus, summary="Buy Pro (simulated payment)")
router.add_api_route("/renew", _change(subscription_service.renew), methods=["POST"],
                     response_model=PlanStatus, summary="Renew Pro in its last days")
router.add_api_route("/cancel", _change(subscription_service.cancel), methods=["POST"],
                     response_model=PlanStatus, summary="Switch back to Free")
