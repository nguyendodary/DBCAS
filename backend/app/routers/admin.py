import asyncio
import threading
import uuid
from datetime import datetime, timezone
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import AdminOnly, RoleManagerOnly, get_llm_service, get_sandbox_runner
from ..errors import AppError
from ..models import Account, AiPromptContent
from ..repositories import CurriculumRepository
from ..schemas_analytics import StatisticsDashboard
from ..schemas_operational import (
    AdminPromptView,
    CapabilityResult,
    GradingSummary,
    GradingDetail,
)
from ..schemas import (
    AccountStatusUpdate,
    AccountRoleUpdate,
    AccountRoleChangeResult,
    AccountRoleAuditItem,
    RoleManagementCapability,
    AccountSummary,
    AdminLearnerItem,
    AdminLearnerSessionsResult,
    CandidateGenerateRequest,
    CandidateApprovalRequest,
    CloAiSuggestResult,
    CloResult,
    CloUpdateRequest,
    CloUpsertRequest,
    CohortOverviewResult,
    CompetencyProfileResult,
    ConceptDetail,
    ConceptPrerequisitesResult,
    ConceptUpdateRequest,
    ConceptUpsertRequest,
    DocumentCandidateGenerateRequest,
    DocumentApprovalRequest,
    DocumentCloSelection,
    DocumentDetail,
    DocumentSummary,
    DocumentUploadRequest,
    ProvisionAccountRequest,
    QuestionCandidateDetail,
    QuestionCandidateItem,
    QuestionDetail,
    QuestionAiReviewRequest,
    QuestionListItem,
    QuestionStatusUpdate,
    QuestionUpsertRequest,
    QuestionTranslationDraftResult,
    SetCloConceptsRequest,
    SetPrerequisitesRequest,
    TagSuggestionResult,
    GradeReviewRequest, PublishResultsRequest, CumulativeCompetencyResult,
    ReviewClaimRequest, ReviewDecisionRequest, ReviewQueueItem, ReviewRequestDetail,
    QuestionReportCreate, QuestionReportResolve, ReviewDeviationCreate,
    ReviewDeviationConfirmation,
)
from ..services import (
    ai_admin_service,
    ai_stage_service,
    analytics_service,
    auth_service,
    concept_graph_service,
    curriculum_service,
    document_generation,
    document_service,
    question_service,
    review_flow,
    review_regrade,
)
from ..services.subscription_service import effective_plan
from ..services.llm.service import LLMService
from ..services.sandbox_runner import SandboxRunner
from ..config import Settings, get_settings
from ..deps import get_translation_llm
from ..services import question_translation

router = APIRouter(prefix="/admin", tags=["admin"])


class AdminAccountSummary(AccountSummary):
    """Admin roster includes the effective subscription, not only account identity."""

    plan: Literal["free", "pro"]
    pro_expires_at: Optional[datetime] = None


@router.get("/grading-reviews", response_model=list[GradingSummary])
def grading_review_queue(_: Account = AdminOnly, db: Session = Depends(get_db),
                         limit: int = Query(100, ge=1, le=100), offset: int = Query(0, ge=0)):
    from ..services import grading_review
    return grading_review.list_pending(db, limit=limit, offset=offset)


@router.get("/grading-reviews/{session_id}", response_model=GradingDetail)
def grading_review_detail(session_id: int, _: Account = AdminOnly, db: Session = Depends(get_db)):
    from ..services import grading_review
    return grading_review.detail(db, session_id)


@router.post("/grading-reviews/{session_id}/attempts/{attempt_id}", response_model=GradingDetail)
def review_submitted_grade(session_id: int, attempt_id: int, payload: GradeReviewRequest,
                           admin: Account = AdminOnly, db: Session = Depends(get_db)):
    from ..services import grading_review
    return grading_review.approve(db, session_id, attempt_id, payload, admin)


@router.post("/grading-reviews/{session_id}/publish", response_model=GradingDetail)
def publish_verified_results(session_id: int, payload: PublishResultsRequest,
                             admin: Account = AdminOnly, db: Session = Depends(get_db)):
    from ..services import grading_review
    return grading_review.publish(db, session_id, payload, admin)


@router.post("/grading-reviews/{session_id}/retry", response_model=GradingDetail)
def retry_failed_grading(session_id: int, payload: PublishResultsRequest,
                          admin: Account = AdminOnly, db: Session = Depends(get_db)):
    from ..services import grading_review
    return grading_review.retry_failed(db, session_id, payload, admin)


@router.get("/review-requests", response_model=list[ReviewQueueItem])
def review_request_queue(
    status: Optional[Literal["REQUESTED", "IN_REVIEW", "REGRADED", "REJECTED", "EXPIRED"]] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Review queue ordered by request time; filter by workflow status."""
    return review_flow.list_queue(db, status=status, limit=limit, offset=offset)


@router.get("/review-requests/{review_request_id}", response_model=ReviewRequestDetail)
def review_request_detail(
    review_request_id: int, _: Account = AdminOnly, db: Session = Depends(get_db)
):
    return review_flow.detail(db, review_request_id)


@router.post("/review-requests/{review_request_id}/claim", response_model=ReviewRequestDetail)
def claim_review_request(
    review_request_id: int,
    payload: ReviewClaimRequest,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Lease the case to this administrator for 30 minutes (SELECT FOR UPDATE)."""
    return review_flow.claim(db, review_request_id, payload.expected_revision, admin)


@router.post("/review-requests/{review_request_id}/decision", response_model=ReviewRequestDetail)
def decide_review_request(
    review_request_id: int,
    payload: ReviewDecisionRequest,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
    llm: LLMService = Depends(get_llm_service),
):
    """REJECT keeps V1; APPROVE creates V2 then runs the two-AI rewrite."""
    if payload.outcome == "APPROVE":
        return review_regrade.approve(db, review_request_id, payload, admin, llm)
    return review_flow.decide(
        db, review_request_id, payload.expected_revision,
        payload.outcome, payload.note, admin,
    )


@router.post("/review-requests/{review_request_id}/question-reports",
             response_model=ReviewRequestDetail)
def add_question_report(
    review_request_id: int,
    payload: QuestionReportCreate,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Machine-graded MCQ/SQL: report a wrong question/answer, never edit its score."""
    return review_regrade.add_question_report(db, review_request_id, payload, admin)


@router.post("/question-reports/{question_report_id}/resolve", response_model=ReviewRequestDetail)
def resolve_question_report(
    question_report_id: int,
    payload: QuestionReportResolve,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return review_regrade.resolve_question_report(db, question_report_id, payload, admin)


@router.post("/review-requests/{review_request_id}/deviations",
             response_model=ReviewRequestDetail)
def register_deviation(
    review_request_id: int,
    payload: ReviewDeviationCreate,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Register a >30% change; second admin or the long-reason path is required."""
    return review_regrade.add_deviation(db, review_request_id, payload, admin)


@router.post("/review-requests/{review_request_id}/deviations/{deviation_id}/confirm",
             response_model=ReviewDeviationConfirmation)
def confirm_deviation(
    review_request_id: int,
    deviation_id: int,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return review_regrade.confirm_deviation(db, review_request_id, deviation_id, admin)


@router.post("/review-requests/{review_request_id}/analysis-retry",
             response_model=ReviewRequestDetail)
def retry_review_analysis(
    review_request_id: int,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
    llm: LLMService = Depends(get_llm_service),
):
    """Retry the two-AI rewrite after ANALYSIS_FAILED; V1 stays official meanwhile."""
    return review_regrade.retry_analysis(db, review_request_id, admin, llm)


@router.get("/learners/{account_id}/competency/cumulative", response_model=CumulativeCompetencyResult)
def learner_cumulative_competency(account_id: int, _: Account = AdminOnly, db: Session = Depends(get_db)):
    from ..repositories import AnalyticsRepository
    from ..services.cumulative_competency import profile
    if AnalyticsRepository(db).get_learner_account(account_id) is None:
        raise AppError(404, "learner_not_found", "Learner not found")
    return profile(db, account_id)


@router.post("/accounts", status_code=201, response_model=AccountSummary)
def provision_account(
    payload: ProvisionAccountRequest,
    actor: Account = RoleManagerOnly,
    db: Session = Depends(get_db),
):
    """UC04 — an authorized role manager provisions disabled administrators."""
    return auth_service.provision_account(db, payload, actor)


@router.get("/accounts", response_model=list[AdminAccountSummary])
def list_accounts(
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """UC04 — the full account roster (needed to find disabled accounts)."""
    now = datetime.now(timezone.utc)
    result = []
    for account in CurriculumRepository(db).list_accounts():
        plan = effective_plan(account, now)
        result.append(AdminAccountSummary(
            **auth_service.to_summary(account).model_dump(),
            plan=plan,
            pro_expires_at=account.pro_expires_at if plan == "pro" else None,
        ))
    return result


@router.get("/role-management/capability", response_model=RoleManagementCapability)
def role_management_capability(admin: Account = AdminOnly):
    """Return only the authenticated administrator's role-management capability."""
    return auth_service.role_management_capability(admin)


@router.patch("/accounts/{account_id}/role", response_model=AccountRoleChangeResult)
def set_account_role(
    account_id: int,
    payload: AccountRoleUpdate,
    actor: Account = RoleManagerOnly,
    db: Session = Depends(get_db),
):
    return auth_service.set_account_role(db, account_id, payload, actor)


@router.get("/accounts/role-audit", response_model=list[AccountRoleAuditItem])
def role_audit(
    _: Account = RoleManagerOnly,
    db: Session = Depends(get_db),
    limit: int = Query(100, ge=1, le=100),
    offset: int = Query(0, ge=0),
):
    return auth_service.list_role_audit(db, limit=limit, offset=offset)


@router.patch("/accounts/{account_id}", response_model=AccountSummary)
def set_account_status(
    account_id: int,
    payload: AccountStatusUpdate,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """UC04 — activate a manually verified account, or disable one."""
    return auth_service.set_account_status(db, account_id, payload.status, admin)


@router.put(
    "/concepts/{concept_id}/prerequisites",
    response_model=ConceptPrerequisitesResult,
)
def set_concept_prerequisites(
    concept_id: int,
    payload: SetPrerequisitesRequest,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """UC05 — Administrator replaces a concept's direct prerequisite set in
    the skill graph. Self-edges and duplicate ids are rejected (422), unknown
    concepts 404, and any set that would close a dependency cycle 409."""
    return concept_graph_service.set_concept_prerequisites(
        db, concept_id, payload.prerequisite_concept_ids
    )


# ---------- UC05 — CLOs, the concept model, and confirmed mappings ----------


@router.get("/concepts", response_model=list[ConceptDetail])
def list_concepts(
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return curriculum_service.list_concepts(db)


@router.post("/concepts", status_code=201, response_model=ConceptDetail)
def create_concept(
    payload: ConceptUpsertRequest,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return curriculum_service.create_concept(db, payload)


@router.patch("/concepts/{concept_id}", response_model=ConceptDetail)
def update_concept(
    concept_id: int,
    payload: ConceptUpdateRequest,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return curriculum_service.update_concept(db, concept_id, payload)


@router.delete("/concepts/{concept_id}", status_code=204)
def delete_concept(
    concept_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """409 while any table still references the concept (FKs are RESTRICT)."""
    return curriculum_service.delete_concept(db, concept_id)


@router.get("/clos", response_model=list[CloResult])
def list_clos(
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return curriculum_service.list_clos(db)


@router.post("/clos", status_code=201, response_model=CloResult)
def create_clo(
    payload: CloUpsertRequest,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return curriculum_service.create_clo(db, payload, admin)


@router.patch("/clos/{clo_id}", response_model=CloResult)
def update_clo(
    clo_id: int,
    payload: CloUpdateRequest,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return curriculum_service.update_clo(db, clo_id, payload)


@router.delete("/clos/{clo_id}", status_code=204)
def delete_clo(
    clo_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """409 while the CLO still has concept mappings."""
    return curriculum_service.delete_clo(db, clo_id)


@router.put("/clos/{clo_id}/concepts", response_model=CloResult)
def set_clo_concepts(
    clo_id: int,
    payload: SetCloConceptsRequest,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Replace the admin-confirmed concept mapping set for a CLO."""
    return curriculum_service.set_clo_concepts(db, clo_id, payload.concept_ids)


# ---------- UC06 — AI-suggested CLO→concept mappings ----------


@router.post("/clos/{clo_id}/ai-suggest", response_model=CloAiSuggestResult)
def suggest_clo_concepts(
    clo_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
    llm: LLMService = Depends(get_llm_service),
):
    """Ask the model for concept links; they are stored pending and only
    take effect once an admin confirms them."""
    return ai_admin_service.suggest_clo_concepts(db, clo_id, llm)


@router.post(
    "/clos/{clo_id}/concepts/{concept_id}/confirm",
    response_model=CloResult,
)
def confirm_clo_link(
    clo_id: int,
    concept_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Accept one AI suggestion in place ('ai' provenance is kept)."""
    return ai_admin_service.confirm_clo_link(db, clo_id, concept_id)


@router.delete("/clos/{clo_id}/concepts/{concept_id}", response_model=CloResult)
def reject_clo_link(
    clo_id: int,
    concept_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Reject a pending suggestion. Confirmed mappings must go through
    PUT /clos/{id}/concepts — 409 here."""
    return ai_admin_service.delete_clo_link(db, clo_id, concept_id)


# ---------- UC07 — question bank management ----------


@router.get("/question-translation/capability", response_model=CapabilityResult)
def question_translation_capability(_: Account = AdminOnly, settings: Settings = Depends(get_settings)):
    return question_translation.capability(settings)


@router.post("/question-translation/draft", response_model=QuestionTranslationDraftResult)
def prepare_question_translation(payload: QuestionUpsertRequest, admin: Account = AdminOnly,
                                 settings: Settings = Depends(get_settings), llm: LLMService = Depends(get_translation_llm)):
    """Prepare display prose only. Does not write or approve any bank record."""
    return question_translation.prepare(payload, admin.account_id, settings, llm)


@router.get("/questions", response_model=list[QuestionListItem])
def list_questions(
    response: Response,
    concept_id: Optional[int] = None,
    question_type: Optional[Literal["mcq", "sql", "essay"]] = None,
    difficulty: Optional[int] = Query(None, ge=1, le=5),
    status: Optional[Literal["draft", "validated", "retired", "rejected"]] = None,
    q: Optional[str] = None,
    tag: Optional[str] = None,
    clo_id: Optional[int] = Query(None, ge=1),
    topic: Optional[str] = Query(None, max_length=100),
    limit: Optional[int] = Query(None, ge=1, le=100),
    offset: int = Query(0, ge=0),
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Search/filter the bank by concept, format, difficulty, status,
    curation tag, or prompt text. ``X-Total-Count`` carries the number of
    matches so the client can page with ``limit``/``offset``."""
    items, total = question_service.search_questions_page(
        db,
        concept_id=concept_id,
        question_type=question_type,
        difficulty=difficulty,
        status=status,
        q=q,
        tag=tag,
        clo_id=clo_id, topic=topic, limit=limit, offset=offset,
    )
    response.headers["X-Total-Count"] = str(total)
    return items


@router.post("/questions", status_code=201, response_model=QuestionDetail)
def create_question(
    payload: QuestionUpsertRequest,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return question_service.create_question(db, payload, admin)


@router.get("/questions/{question_id}", response_model=QuestionDetail)
def get_question(
    question_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return question_service.get_question(db, question_id)


@router.put("/questions/{question_id}", response_model=QuestionDetail)
def replace_question(
    question_id: int,
    payload: QuestionUpsertRequest,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Full replace of content + children; a validated item is demoted to
    draft so the changed material is re-validated before serving."""
    return question_service.replace_question(db, question_id, payload)


@router.patch("/questions/{question_id}", response_model=QuestionDetail)
def set_question_status(
    question_id: int,
    payload: QuestionStatusUpdate,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
    runner: SandboxRunner = Depends(get_sandbox_runner),
):
    """draft | validated | rejected. 'validated' requires a complete item
    (type-specific children + a confirmed concept tag) — 422 otherwise."""
    return question_service.set_question_status(db, question_id, payload.status, runner)


@router.delete("/questions/{question_id}", status_code=204)
def delete_question(
    question_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """409 while attempts/selection logs reference the question."""
    return question_service.delete_question(db, question_id)


# ---------- UC08 — AI-recommended tags & evaluation criteria ----------


@router.post(
    "/questions/{question_id}/ai-tags",
    response_model=TagSuggestionResult,
)
def suggest_question_tags(
    question_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
    llm: LLMService = Depends(get_llm_service),
):
    """Model proposes tags + difficulty + evaluation criteria. Tags are
    stored unconfirmed ('ai'); they never satisfy the validated-item
    checklist until an admin confirms them."""
    return ai_admin_service.suggest_question_tags(db, question_id, llm)


@router.post(
    "/questions/{question_id}/tags/{concept_id}/confirm",
    response_model=QuestionDetail,
)
def confirm_question_tag(
    question_id: int,
    concept_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Confirm one tag (AI-suggested or not)."""
    return ai_admin_service.confirm_question_tag(db, question_id, concept_id)


@router.delete(
    "/questions/{question_id}/tags/{concept_id}",
    response_model=QuestionDetail,
)
def reject_question_tag(
    question_id: int,
    concept_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Reject an unconfirmed suggestion; confirmed tags go through the
    question PUT so the validated-tag rule is re-checked."""
    return ai_admin_service.reject_question_tag(db, question_id, concept_id)


# ---------- UC10 — AI question candidates ----------


@router.post("/questions/{question_id}/ai-review", response_model=QuestionDetail)
def review_question_suggestion(question_id: int, payload: QuestionAiReviewRequest,
                               _: Account = AdminOnly, db: Session = Depends(get_db)):
    return ai_admin_service.review_question_suggestion(db, question_id, payload)


@router.get(
    "/question-candidates",
    response_model=list[QuestionCandidateItem],
)
def list_question_candidates(
    status: Optional[Literal["pending", "validated", "approved", "rejected"]] = None,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Candidate queue — rejected drafts are hidden unless filtered for."""
    return ai_admin_service.list_candidates(db, status)


@router.post(
    "/question-candidates/generate",
    status_code=201,
    response_model=list[QuestionCandidateDetail],
)
def generate_question_candidates(
    payload: CandidateGenerateRequest,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
    llm: LLMService = Depends(get_llm_service),
    runner: SandboxRunner = Depends(get_sandbox_runner),
):
    """Draft candidates for one concept/type. Each runs the deterministic
    pre-review checks immediately; 'validated' means checks passed — the
    admin still has to approve before the item enters the bank."""
    return ai_admin_service.generate_candidates(
        db, payload, admin, llm, runner
    )


@router.get(
    "/question-candidates/{candidate_id}",
    response_model=QuestionCandidateDetail,
)
def get_question_candidate(
    candidate_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return ai_admin_service.get_candidate(db, candidate_id)


@router.post(
    "/question-candidates/{candidate_id}/validate",
    response_model=QuestionCandidateDetail,
)
def revalidate_question_candidate(
    candidate_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
    runner: SandboxRunner = Depends(get_sandbox_runner),
):
    """Re-run completeness/duplicate/SQL-execution checks."""
    return ai_admin_service.validate_candidate(db, candidate_id, runner)


@router.post(
    "/question-candidates/{candidate_id}/approve",
    response_model=QuestionCandidateDetail,
)
def approve_question_candidate(
    candidate_id: int,
    payload: Optional[CandidateApprovalRequest] = None,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
    runner: SandboxRunner = Depends(get_sandbox_runner),
):
    """Promote a validated candidate into the bank (validated question +
    confirmed ai tag). 409 until the checks pass."""
    return ai_admin_service.approve_candidate(db, candidate_id, admin, payload, runner)


@router.post(
    "/question-candidates/{candidate_id}/reject",
    response_model=QuestionCandidateDetail,
)
def reject_question_candidate(
    candidate_id: int,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Hide the draft from active review (kept for audit)."""
    return ai_admin_service.reject_candidate(db, candidate_id, admin)


# ---------- course documents for document-grounded generation ----------


def _document_upload_size(request: Request) -> None:
    document_service.check_content_length(request.headers.get("content-length"))


@router.post("/documents", status_code=201, response_model=DocumentDetail)
def upload_document(
    payload: DocumentUploadRequest,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
    _: None = Depends(_document_upload_size),
):
    """Ingest a TXT/MD/PDF upload. Only extracted text and metadata are stored."""
    return document_service.ingest(db, payload, admin)


@router.get("/documents", response_model=list[DocumentSummary])
def list_documents(
    status: Optional[Literal["draft", "approved", "archived"]] = None,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return document_service.list_documents(db, status)


@router.get("/documents/{document_id}", response_model=DocumentDetail)
def get_document(
    document_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return document_service.get_document(db, document_id)


@router.post("/documents/{document_id}/approve", response_model=DocumentDetail)
def approve_document(
    document_id: int,
    payload: DocumentApprovalRequest,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Approve a document for generation after an explicit privacy confirmation.

    Redaction is best-effort only, so the administrator must confirm the
    document contains no personal data. The confirmation is recorded with the
    approving admin id and timestamp on the document row.
    """
    return document_service.approve_document(db, document_id, admin, payload)


@router.post("/documents/{document_id}/archive", response_model=DocumentDetail)
def archive_document(
    document_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    return document_service.archive_document(db, document_id)


@router.put("/documents/{document_id}/clos", response_model=DocumentDetail)
def set_document_clos(
    document_id: int,
    payload: DocumentCloSelection,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Attach the document to active CLOs; an empty list detaches all of them."""
    return document_service.set_document_clos(db, document_id, payload, admin)


# ---------- document-grounded question drafts ----------


@router.post(
    "/document-candidates/generate",
    status_code=201,
    response_model=list[QuestionCandidateDetail],
)
async def generate_document_candidates(
    payload: DocumentCandidateGenerateRequest,
    request: Request,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
    llm: LLMService = Depends(get_llm_service),
    runner: SandboxRunner = Depends(get_sandbox_runner),
):
    """Draft questions from selected, approved chunks for one confirmed CLO.

    The 500 ms standard-request target does not apply to this LLM-backed flow.
    Retrieval and generation are bounded, the blocking work runs in a worker
    thread so the event loop stays responsive, and a disconnected client is
    observed through ``cancel`` so the work stops at the next phase boundary.
    Each draft carries a CLO and a verbatim chunk citation and stays outside the
    bank until an administrator approves it through the candidate review flow.
    """
    cancel = threading.Event()

    async def watch_disconnect():
        while not cancel.is_set():
            try:
                if await request.is_disconnected():
                    cancel.set()
                    return
                await asyncio.sleep(0.25)
            except asyncio.CancelledError:
                return
            except Exception:
                return

    watcher = asyncio.create_task(watch_disconnect())
    try:
        return await run_in_threadpool(
            document_generation.generate, db, payload, admin, llm, runner, cancel
        )
    finally:
        cancel.set()
        watcher.cancel()


# ---------- UC09 — adaptive assessment configuration ----------


# ---------- UC11 — cohort analytics & learner drill-down (DBCAS-25) ----------


@router.get("/analytics/statistics", response_model=StatisticsDashboard)
def administrator_statistics(_: Account = AdminOnly, db: Session = Depends(get_db),
                             learner_id: int | None = Query(None, ge=1),
                             assessment_id: int | None = Query(None, ge=1),
                             limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0)):
    """Published formal cohort or learner dashboard; ranking is administrator-only."""
    from ..services.statistics_service import dashboard
    return dashboard(db, learner_id=learner_id, assessment_id=assessment_id, include_ranking=True, limit=limit, offset=offset)


@router.get("/analytics/cohort", response_model=CohortOverviewResult)
def cohort_overview(
    assessment_id: Optional[int] = None,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Cohort-wide per-concept standing: averages, below-benchmark counts,
    and gap prevalence over each learner's latest finalized result."""
    return analytics_service.cohort_overview(db, assessment_id)


@router.get("/learners", response_model=list[AdminLearnerItem])
def list_learners(
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Learner roster with activity counts for the drill-down picker."""
    return analytics_service.list_learners(db)


@router.get(
    "/learners/{account_id}/sessions",
    response_model=AdminLearnerSessionsResult,
)
def learner_sessions(
    account_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """One learner's assessment history (404 for non-learner ids)."""
    return analytics_service.learner_sessions(db, account_id)


@router.get(
    "/sessions/{session_id}/competency",
    response_model=CompetencyProfileResult,
)
def admin_session_competency(
    session_id: int,
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Per-learner radar data: the same deterministic competency profile
    the learner sees, without the ownership restriction."""
    return analytics_service.session_competency(db, session_id)


@router.get("/prompts/{prompt_record_id}", response_model=AdminPromptView)
def read_prompt(
    prompt_record_id: int,
    request: Request,
    admin: Account = AdminOnly,
    db: Session = Depends(get_db),
):
    """Read one retained prompt (administrator only).

    Every attempt writes a ``prompt_access_audit`` row: GRANTED, DENIED_EXPIRED
    or DENIED_PURGED. Prompt text goes only into the response body — it is never
    logged and never appears in a learner-facing response.
    """
    request_id = None
    raw_request_id = request.headers.get("x-request-id")
    if raw_request_id:
        try:
            request_id = uuid.UUID(raw_request_id)
        except ValueError:
            request_id = None
    result, record = ai_stage_service.record_prompt_access(
        db, prompt_record_id, admin.account_id, request_id=request_id
    )
    if record is None or result != "GRANTED":
        raise ai_stage_service.prompt_unavailable_error()
    content = db.get(AiPromptContent, prompt_record_id)
    return AdminPromptView(
        prompt_record_id=prompt_record_id,
        stage=record.stage,
        prompt_hash=record.prompt_hash,
        prompt_text=content.prompt_text if content else None,
        model_identifier=content.model_identifier if content else None,
        created_at=record.created_at,
        expires_at=record.expires_at,
        purged_at=record.purged_at,
    )


@router.get("/financial-report", response_model=dict[str, Any])
def get_financial_report(
    month: str = Query(
        ...,
        pattern=r"^(19|20)\d{2}-(0[1-9]|1[0-2])$",
        description="Reporting month in YYYY-MM format",
    ),
    _: Account = AdminOnly,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    from datetime import datetime, timedelta, timezone
    from decimal import Decimal, ROUND_HALF_UP
    from sqlalchemy import text

    # Month boundaries follow Vietnam time.
    year, month_number = map(int, month.split("-"))
    vietnam_tz = timezone(timedelta(hours=7))

    start_local = datetime(year, month_number, 1, tzinfo=vietnam_tz)

    if month_number == 12:
        end_local = datetime(year + 1, 1, 1, tzinfo=vietnam_tz)
    else:
        end_local = datetime(year, month_number + 1, 1, tzinfo=vietnam_tz)

    start_at = start_local.astimezone(timezone.utc)
    end_at = end_local.astimezone(timezone.utc)
    input_rate = Decimal(str(settings.llm_input_usd_per_million))
    output_rate = Decimal(str(settings.llm_output_usd_per_million))

    params = {
        "start_at": start_at,
        "end_at": end_at,
        "input_rate": input_rate,
        "output_rate": output_rate,
    }

    # Total revenue from simulated Pro purchases.
    purchases = db.execute(
        text("""
            SELECT
                COUNT(*) AS purchase_count,
                COALESCE(SUM(amount_vnd), 0) AS revenue_vnd,
                COALESCE(SUM(amount_usd), 0) AS legacy_revenue_usd
            FROM pro_purchase
            WHERE purchased_at >= :start_at
              AND purchased_at < :end_at
              AND simulated = TRUE
        """),
        {"start_at": start_at, "end_at": end_at},
    ).mappings().one()

    priced_cte = """
        WITH priced_costs AS (
            SELECT
                kind,
                task_type,
                prompt_tokens,
                completion_tokens,
                (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS vn_date,
                CASE
                    WHEN kind = 'ai' AND amount_usd IS NOT NULL THEN amount_usd
                    WHEN kind = 'ai'
                         AND prompt_tokens IS NOT NULL
                         AND completion_tokens IS NOT NULL
                         AND (:input_rate > 0 OR :output_rate > 0)
                        THEN (
                            CAST(prompt_tokens AS NUMERIC) * :input_rate
                            + CAST(completion_tokens AS NUMERIC) * :output_rate
                        ) / 1000000.0
                    WHEN kind = 'hosting' THEN amount_usd
                    ELSE NULL
                END AS effective_usd
            FROM operating_cost
            WHERE created_at >= :start_at
              AND created_at < :end_at
        )
    """

    # Total recorded AI and hosting costs (falling back to token pricing for legacy unpriced rows).
    costs = db.execute(
        text(f"""
            {priced_cte}
            SELECT
                COALESCE(SUM(effective_usd) FILTER (WHERE kind = 'ai'), 0) AS ai_cost,
                COALESCE(SUM(effective_usd) FILTER (WHERE kind = 'hosting'), 0) AS hosting_cost,
                COUNT(*) FILTER (WHERE kind = 'ai') AS ai_calls,
                COUNT(*) FILTER (WHERE kind = 'ai' AND effective_usd IS NULL)
                    AS unpriced_ai_calls,
                COALESCE(SUM(prompt_tokens) FILTER (WHERE kind = 'ai'), 0) AS prompt_tokens,
                COALESCE(SUM(completion_tokens) FILTER (WHERE kind = 'ai'), 0)
                    AS completion_tokens
            FROM priced_costs
        """),
        params,
    ).mappings().one()

    daily_purchases = db.execute(
        text("""
            SELECT
                (purchased_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS vn_date,
                COALESCE(SUM(amount_vnd), 0) AS revenue_vnd,
                COALESCE(SUM(amount_usd), 0) AS legacy_revenue_usd
            FROM pro_purchase
            WHERE purchased_at >= :start_at
              AND purchased_at < :end_at
              AND simulated = TRUE
            GROUP BY 1
            ORDER BY 1
        """),
        {"start_at": start_at, "end_at": end_at},
    ).mappings().all()

    daily_costs = db.execute(
        text(f"""
            {priced_cte}
            SELECT
                vn_date,
                COUNT(*) AS ai_calls,
                COALESCE(SUM(effective_usd), 0) AS ai_cost
            FROM priced_costs
            WHERE kind = 'ai'
            GROUP BY 1
            ORDER BY 1
        """),
        params,
    ).mappings().all()

    task_costs = db.execute(
        text(f"""
            {priced_cte}
            SELECT
                task_type,
                COUNT(*) AS calls,
                COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
                COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
                COALESCE(SUM(effective_usd), 0) AS ai_cost
            FROM priced_costs
            WHERE kind = 'ai'
            GROUP BY 1
            ORDER BY ai_cost DESC, calls DESC, task_type ASC
        """),
        params,
    ).mappings().all()

    rate = settings.demo_usd_to_vnd
    vnd = lambda value: (Decimal(value) * rate).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    revenue = Decimal(purchases["revenue_vnd"]) + vnd(purchases["legacy_revenue_usd"])
    ai_cost = vnd(costs["ai_cost"])
    hosting_cost = vnd(costs["hosting_cost"])
    balance = revenue - ai_cost - hosting_cost

    daily_map: dict[str, dict[str, Any]] = {}
    for row in daily_purchases:
        key = row["vn_date"].isoformat()
        day_rev = Decimal(row["revenue_vnd"]) + vnd(row["legacy_revenue_usd"])
        daily_map[key] = {
            "date": key,
            "revenue": int(day_rev),
            "ai_cost": 0,
            "ai_cost_usd": "0",
            "ai_calls": 0,
        }
    for row in daily_costs:
        key = row["vn_date"].isoformat()
        entry = daily_map.setdefault(
            key,
            {"date": key, "revenue": 0, "ai_cost": 0, "ai_cost_usd": "0", "ai_calls": 0},
        )
        entry["ai_cost"] = int(vnd(row["ai_cost"]))
        entry["ai_cost_usd"] = str(Decimal(row["ai_cost"]).normalize() if row["ai_cost"] else 0)
        entry["ai_calls"] = int(row["ai_calls"])
    daily = [daily_map[key] for key in sorted(daily_map)]

    by_task = [
        {
            "task_type": row["task_type"],
            "calls": int(row["calls"]),
            "prompt_tokens": int(row["prompt_tokens"]),
            "completion_tokens": int(row["completion_tokens"]),
            "ai_cost": int(vnd(row["ai_cost"])),
            "ai_cost_usd": str(Decimal(row["ai_cost"]).normalize() if row["ai_cost"] else 0),
        }
        for row in task_costs
    ]

    return {
        "month": month,
        "timezone": "Asia/Ho_Chi_Minh",
        "currency": "VND",
        "demo_usd_to_vnd": str(rate),
        "purchase_count": purchases["purchase_count"],
        "revenue": int(revenue),
        "ai_cost": int(ai_cost),
        "ai_cost_usd": str(costs["ai_cost"]),
        "ai_calls": int(costs["ai_calls"]),
        "prompt_tokens": int(costs["prompt_tokens"]),
        "completion_tokens": int(costs["completion_tokens"]),
        "unpriced_ai_calls": costs["unpriced_ai_calls"],
        "hosting_cost": int(hosting_cost),
        "hosting_cost_usd": str(costs["hosting_cost"]),
        "balance": int(balance),
        "daily": daily,
        "by_task": by_task,
    }
