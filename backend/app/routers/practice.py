"""Minimal practice, evaluation and local administration endpoints."""
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session
from ..db import get_db
from ..deps import LearnerOnly, AdminOnly, get_sandbox_runner, get_llm_service
from ..models import Account
from ..schemas import RunSqlRequest, SqlRunResult, SessionStateResult
from ..schemas_operational import AwaitingApproval, EvaluationView, StatusResult, SystemStatus
from ..services import practice_service, evaluation_service, system_settings

router = APIRouter(tags=["practice"])


class TypedLimits(BaseModel):
    single: dict[str, int]
    mixed: dict[str, int]
    mixed_total: int


class CountOptions(BaseModel):
    min: int
    default: int
    max: int
    presets: list[int]
    typed: TypedLimits


class PracticeClo(BaseModel):
    clo_id: int
    clo_code: str
    title: str


class PracticeConcept(BaseModel):
    concept_id: int
    concept_name: str
    subject_area: str
    clos: list[PracticeClo] = Field(default_factory=list)


class PracticeOptions(BaseModel):
    concepts: list[PracticeConcept]
    question_count: CountOptions


def _confirmed_clos(db: Session, *, locale: str = "en") -> dict[int, list[dict]]:
    """Learner-visible CLO labels for each confirmed concept link.

    CLO titles are curriculum metadata; only active outcomes with confirmed
    concept mappings are exposed. No question, answer, or result data is read.
    """
    from sqlalchemy import select
    from ..models import CloConcept, CourseLearningOutcome
    from ..services.taxonomy_localization import localize_clo_title
    rows = db.execute(
        select(
            CloConcept.concept_id,
            CourseLearningOutcome.clo_id,
            CourseLearningOutcome.clo_code,
            CourseLearningOutcome.title,
        )
        .join(CourseLearningOutcome, CourseLearningOutcome.clo_id == CloConcept.clo_id)
        .where(
            CloConcept.status == "confirmed",
            CourseLearningOutcome.status == "active",
        )
        .order_by(CourseLearningOutcome.clo_code, CourseLearningOutcome.clo_id)
    )
    grouped: dict[int, list[dict]] = {}
    for concept_id, clo_id, clo_code, title in rows:
        grouped.setdefault(concept_id, []).append(
            {"clo_id": clo_id, "clo_code": clo_code,
             "title": localize_clo_title(clo_code, title, locale)}
        )
    return grouped


def _request_locale(request: Request) -> str | None:
    from ..services.question_localization import normalize_locale
    raw = request.headers.get("accept-language")
    return normalize_locale(raw) if raw else None


@router.get("/practice/options", response_model=PracticeOptions)
def practice_options(request: Request, _: Account = LearnerOnly, db: Session = Depends(get_db)):
    from sqlalchemy import select
    from ..models import Concept
    from ..services.practice_config import public_config
    from ..services.question_localization import normalize_locale
    from ..services.taxonomy_localization import localize_concept_name, localize_subject_area
    locale = normalize_locale(request.headers.get("accept-language"))
    clos = _confirmed_clos(db, locale=locale)
    return {"concepts": [{"concept_id": c.concept_id,
                          "concept_name": localize_concept_name(c.concept_code, c.concept_name, locale),
                          "subject_area": localize_subject_area(c.subject_area, locale),
                          "clos": clos.get(c.concept_id, [])}
                         for c in db.scalars(select(Concept).order_by(Concept.subject_area, Concept.concept_name))],
            "question_count": public_config()}


@router.post("/practice/preview", response_model=practice_service.PracticePreviewResult)
def preview_practice(payload: practice_service.PracticeStart, request: Request,
                     learner: Account = LearnerOnly, db: Session = Depends(get_db)):
    from ..services.question_localization import normalize_locale
    locale = normalize_locale(request.headers.get("accept-language"))
    return practice_service.preview(db, learner, payload, locale=locale)


@router.post("/practice/start", response_model=SessionStateResult)
def start_practice(payload: practice_service.PracticeStart, request: Request, learner: Account = LearnerOnly,
                   db: Session = Depends(get_db), runner=Depends(get_sandbox_runner), llm=Depends(get_llm_service)):
    from ..services.question_localization import normalize_locale
    from ..services.llm import LLMService
    if isinstance(llm, LLMService):
        llm = llm.with_budget(timeout_seconds=50, max_retries=0)
    return practice_service.start(db, learner, payload, runner, llm, locale=normalize_locale(request.headers.get("accept-language", "vi")))


@router.get("/evaluations/overall", response_model=EvaluationView | AwaitingApproval)
def overall_evaluation(request: Request, learner: Account = LearnerOnly, db: Session = Depends(get_db)):
    return evaluation_service.view(db, learner.account_id, locale=_request_locale(request))


@router.post("/evaluations/overall/retry", response_model=EvaluationView | AwaitingApproval)
def retry_overall(request: Request, learner: Account = LearnerOnly, db: Session = Depends(get_db)):
    return evaluation_service.view(db, learner.account_id, retry=True, locale=_request_locale(request))


@router.get("/evaluations/attempts/{session_id}", response_model=EvaluationView | AwaitingApproval)
def attempt_evaluation(session_id: int, request: Request, learner: Account = LearnerOnly,
                       db: Session = Depends(get_db)):
    return evaluation_service.view(db, learner.account_id, session_id, locale=_request_locale(request))


@router.post("/evaluations/attempts/{session_id}/retry", response_model=EvaluationView | AwaitingApproval)
def retry_attempt(session_id: int, request: Request, learner: Account = LearnerOnly,
                  db: Session = Depends(get_db)):
    return evaluation_service.view(db, learner.account_id, session_id, retry=True, locale=_request_locale(request))


@router.get("/admin/system", response_model=SystemStatus)
def system_status(_: Account = AdminOnly, db: Session = Depends(get_db)):
    return system_settings.status(db)


class AdminPasswordReset(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: str

    @field_validator("password")
    @classmethod
    def password_policy(cls, value):
        from ..schemas import _validate_password
        return _validate_password(value)


@router.post("/admin/accounts/{account_id}/reset-password", response_model=StatusResult)
def reset_account_password(account_id: int, payload: AdminPasswordReset, admin: Account = AdminOnly,
                           db: Session = Depends(get_db)):
    from datetime import datetime, timezone
    from sqlalchemy import update
    from ..models import RefreshSession, PasswordResetToken, PasswordResetAudit
    from ..repositories import AccountRepository
    from ..security import hash_chosen_password
    from ..errors import AppError
    target = AccountRepository(db).get_for_update(account_id)
    if not target: raise AppError(404, "account_not_found", "Không tìm thấy tài khoản.")
    if account_id == admin.account_id or (any(r.role_name == "Administrator" for r in target.roles) and not admin.can_manage_roles):
        raise AppError(403, "forbidden", "Không thể đặt lại mật khẩu cho tài khoản này.")
    now = datetime.now(timezone.utc)
    target.password_hash, target.password_set, target.password_changed_at = hash_chosen_password(payload.password), True, now
    db.execute(update(RefreshSession).where(RefreshSession.account_id == account_id, RefreshSession.revoked_at.is_(None)).values(revoked_at=now))
    db.execute(update(PasswordResetToken).where(PasswordResetToken.account_id == account_id, PasswordResetToken.revoked_at.is_(None)).values(revoked_at=now))
    db.add(PasswordResetAudit(account_id=account_id, event="completed"))
    db.commit()
    return {"status": "ok"}


@router.post("/admin/grading-reviews/{session_id}/run-sql", response_model=SqlRunResult)
def verify_sql(session_id: int, payload: RunSqlRequest, _: Account = AdminOnly,
               db: Session = Depends(get_db), runner=Depends(get_sandbox_runner)):
    from ..repositories import AssessmentRepository
    from ..services.evidence_context import question_view
    from ..errors import AppError
    from ..services.sandbox_runner import SandboxError
    session = AssessmentRepository(db).get_session(session_id)
    attempt = AssessmentRepository(db).get_attempt(session_id, payload.question_id)
    if not session or not attempt: raise AppError(404, "attempt_not_found", "Không tìm thấy bài làm.")
    question = question_view(attempt)
    if question.question_type != "sql": raise AppError(422, "unsupported_question_type", "Chỉ chạy câu SQL.")
    primary = next((d for d in question.datasets if not d.is_edge_case), None)
    if not primary: raise AppError(422, "dataset_not_configured", "Câu hỏi chưa có dữ liệu SQL.")
    try:
        schema = runner.provision_dataset(primary.setup_sql)
        try: result = runner.execute(payload.sql, schema=schema)
        finally: runner.drop_dataset(schema)
    except SandboxError as exc:
        raise AppError(503, exc.code, "Sandbox tạm thời chưa sẵn sàng. Hãy thử lại.") from None
    return SqlRunResult(**{key: getattr(result, key) for key in SqlRunResult.model_fields})
