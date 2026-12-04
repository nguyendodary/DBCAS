"""UC13 — run learner SQL in the embedded editor.

Provisions the question's primary (non-edge) test dataset in the sandbox,
executes the learner statement there via the Sandbox Runner, and returns the
sanitized structured result. Nothing is submitted or scored here — grading is
the submit-answer flow.
"""

import threading
from contextlib import contextmanager, nullcontext

from sqlalchemy.orm import Session

from ..errors import AppError
from ..models import Account
from ..repositories import AssessmentRepository
from ..config import get_settings
from ..schemas import RunSqlRequest, SqlRunResult, StatementResult
from .sandbox_runner import SandboxError, SandboxRunner
from .evidence_context import question_view
from .session_guard import load_owned_active_session, load_served_attempt

# The session row lock used to serialise one learner's runs, but it is now
# released before waiting for the shared sandbox gate. Without this guard one
# learner sending parallel runs could hold every gate slot and lock everyone
# else out with sandbox_busy.
_RUNNING_LEARNERS: set[int] = set()
_RUNNING_LOCK = threading.Lock()


@contextmanager
def _one_run_per_learner(learner_id: int):
    with _RUNNING_LOCK:
        if learner_id in _RUNNING_LEARNERS:
            raise AppError(
                503,
                "sandbox_busy",
                "Your previous SQL run is still in progress. Please retry in a few seconds.",
                headers={"Retry-After": "5"},
            )
        _RUNNING_LEARNERS.add(learner_id)
    try:
        yield
    finally:
        with _RUNNING_LOCK:
            _RUNNING_LEARNERS.discard(learner_id)


def run_learner_sql(
    db: Session,
    session_id: int,
    learner: Account,
    payload: RunSqlRequest,
    runner: SandboxRunner,
) -> SqlRunResult:
    repo = AssessmentRepository(db)
    load_owned_active_session(repo, session_id, learner)
    attempt = load_served_attempt(repo, session_id, payload.question_id)
    question = question_view(attempt)
    if question.question_type != "sql":
        raise AppError(
            422,
            "unsupported_question_type",
            "Only SQL questions can be executed by this endpoint",
        )

    datasets = question.datasets if attempt.question_snapshot else repo.get_datasets_for_question(question.question_id)
    primary = next((d for d in datasets if not d.is_edge_case), None)
    if primary is None:
        raise AppError(
            422,
            "dataset_not_configured",
            "This SQL question has no test dataset configured",
        )

    setup_sql = primary.setup_sql
    # Nothing was written: release the session row lock and the pooled
    # database connection before waiting for the sandbox.
    db.rollback()
    try:
        with _one_run_per_learner(learner.account_id), getattr(runner, "operation_slot", nullcontext)():
            result = _run_in_dataset(runner, setup_sql, payload)
    except SandboxError as exc:
        raise AppError(503, exc.code, exc.message, headers={"Retry-After": "5"}) from None

    return SqlRunResult(
        success=result.success,
        columns=result.columns,
        column_types=result.column_types,
        rows=result.rows,
        row_count=result.row_count,
        execution_time_ms=result.execution_time_ms,
        error_type=result.error_type,
        error_message=result.error_message,
        mode=result.mode,
        statements=[StatementResult(**item) for item in result.statements],
        error_statement_index=result.error_statement_index,
        error_line=result.error_line,
        error_column=result.error_column,
    )


def _run_in_dataset(runner, setup_sql, payload):
    schema = runner.provision_dataset(setup_sql)
    # The flag is derived from server configuration, never from the request.
    settings = get_settings()
    multi_enabled = settings.sandbox_multi_statement
    try:
        if settings.sandbox_writable and multi_enabled:
            return runner.execute_writable_script(payload.sql, schema=schema)
        if multi_enabled:
            return runner.execute_script(payload.sql, schema=schema)
        return runner.execute(payload.sql, schema=schema)
    finally:
        runner.drop_dataset(schema)
