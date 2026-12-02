"""Bounded, database-leased grading retry jobs; no external queue required."""
import logging
import time
from datetime import datetime, timedelta, timezone
from contextlib import nullcontext

from ..config import get_settings
from ..models import Account, Attempt
from ..repositories import AssessmentRepository
from .assessment_lifecycle import grade_attempt, persist_grade
from .llm import LLMError
from .sandbox_runner import SandboxError
from ..errors import AppError

logger = logging.getLogger("dbcas.grading.jobs")


def process_one(db, runner, llm=None, *, include_essay=False, settings=None):
    settings = settings or get_settings()
    repo = AssessmentRepository(db)
    job = repo.claim_grading_job(include_essay=include_essay)
    if job is None:
        return False
    from .evidence_context import question_view
    attempt = db.get(Attempt, job.attempt_id)
    admission = getattr(runner, "grading_capacity", None) if question_view(attempt).question_type == "sql" else None
    with admission() if admission else nullcontext(True) as admitted:
        if not admitted:
            db.rollback()  # No SQL started; leave the durable job and retry count untouched.
            return False
        return _process_claimed(db, repo, job, runner, llm, settings)


def _process_claimed(db, repo, job, runner, llm, settings):
    started = time.monotonic()
    job_id = job.job_id
    attempt_id = job.attempt_id
    claim_count = job.attempt_count
    claim_lease_until = job.lease_until
    db.commit()  # durable lease; provider work never holds the claim lock
    attempt = db.get(Attempt, attempt_id)
    db.refresh(attempt)
    session = repo.get_session(attempt.session_id)
    learner = db.get(Account, session.learner_id)
    answer = {key: getattr(attempt, key) for key in ("selected_option_id", "sql_answer", "essay_answer")}
    error = None
    try:
        result = grade_attempt(repo, attempt, learner, answer, runner, llm)
    except (LLMError, SandboxError, AppError) as exc:
        error = exc
    repo.lock_session(session.session_id)
    job = repo.lock_grading_job(job_id)
    if job.status != "processing" or job.attempt_count != claim_count or job.lease_until != claim_lease_until:
        db.rollback()  # another worker recovered this lease; do not publish
        return True
    if error:
        job.last_error_code = error.code
        job.lease_until = None
        if job.attempt_count >= settings.grading_job_max_attempts or isinstance(error, AppError):
            job.status = "failed"
            job.finished_at = datetime.now(timezone.utc)
            attempt.grading_status = "failed"
        else:
            job.status = "pending"
            job.available_at = datetime.now(timezone.utc) + timedelta(seconds=settings.grading_job_retry_seconds * job.attempt_count)
        attempt.grading_detail = {**(attempt.grading_detail or {}), "status": attempt.grading_status, "error_code": error.code}
        if job.status == "failed" and attempt.question.question_type == "essay":
            attempt.grading_detail = {**attempt.grading_detail, "awaiting_instructor": True}
        from .result_version import is_ai_official
        if (job.status == "failed" and attempt.question.question_type != "essay"
                and is_ai_official(session)):
            # No instructor publishes an AI-official result: an answer that
            # cannot be graded scores zero, says why, and stays disputable
            # through a learner review request instead of blocking forever.
            from decimal import Decimal
            attempt.score, attempt.grading_status = Decimal(0), "graded"
            attempt.grading_detail = {**attempt.grading_detail, "terminal_failure": True,
                                      "points_earned": "0"}
        if session.status != "in_progress":
            from .grading_review import reconcile
            reconcile(db, session)
            from .result_version import publish_official_if_ready
            publish_official_if_ready(db, session)
        db.commit()
    else:
        persist_grade(attempt, result)
        job.status = "completed"
        job.finished_at = datetime.now(timezone.utc)
        job.lease_until = None
        job.last_error_code = None
        db.flush()
        if session.status != "in_progress":
            from .competency_service import detect_session_gaps
            detect_session_gaps(db, session, commit=False)
            from .grading_review import reconcile
            reconcile(db, session)
            from .result_version import publish_official_if_ready
            publish_official_if_ready(db, session)
        db.commit()  # completed jobs persist even when no confirmed tags exist
    logger.info(
        "grading_job job=%s attempt=%s duration_ms=%d status=%s attempt_status=%s error=%s",
        job_id, attempt_id, int((time.monotonic() - started) * 1000), job.status,
        attempt.grading_status, error.code if error else "-",
    )
    return True
