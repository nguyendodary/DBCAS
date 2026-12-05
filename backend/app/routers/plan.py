"""Free/Pro plan API; see services/pro_plan.py. Learners only, no database writes."""

from datetime import datetime
from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Header
from pydantic import BaseModel, ConfigDict

from ..config import Settings, get_settings
from ..deps import LearnerOnly
from ..errors import AppError
from ..models import Account
from ..services import pro_plan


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


class PlanStatus(BaseModel):
    plan: Literal["free", "pro"]
    pro_until: Optional[datetime] = None
    expired: bool
    days_left: int
    can_renew: bool
    renew_opens_at: Optional[datetime] = None
    price_vnd: int
    pro_days: int
    history: list[PlanPayment]
    receipt: Optional[PlanPayment] = None
    plan_token: Optional[str] = None


def _token(x_plan_token: Optional[str] = Header(default=None)) -> Optional[str]:
    return x_plan_token


@router.get("", response_model=PlanStatus)
def current_plan(account: Account = LearnerOnly, token: Optional[str] = Depends(_token),
                 settings: Settings = Depends(get_settings)):
    """The learner's plan, Pro end date, renewal window and payments."""
    state = pro_plan.read(token, account.account_id, settings)
    return pro_plan.view(state, account.account_id, settings)


def _change(step):
    def handler(payload: PlanChange, account: Account = LearnerOnly,
                token: Optional[str] = Depends(_token), settings: Settings = Depends(get_settings)):
        state = pro_plan.read(token, account.account_id, settings)
        state, receipt = step(state, payload.request_id)
        return pro_plan.view(state, account.account_id, settings, receipt)
    return handler


router.add_api_route("/purchase", _change(pro_plan.purchase), methods=["POST"], response_model=PlanStatus,
                     summary="Buy Pro (simulated payment)")
router.add_api_route("/renew", _change(pro_plan.renew), methods=["POST"], response_model=PlanStatus,
                     summary="Renew Pro in its last days")
router.add_api_route("/cancel", _change(pro_plan.cancel), methods=["POST"], response_model=PlanStatus,
                     summary="Switch back to Free")
