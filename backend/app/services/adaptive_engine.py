"""Adaptive session engine (UC12 / FR-15).

Session lifecycle
-----------------
``start_session`` creates an in-progress session (``expires_at = now +
assessment.duration_min``) and serves question 1. Resuming is
idempotent: a second call returns the learner's existing live session.

``serve_next`` returns the pending attempt as-is when one exists, so the
UI can re-request the current question safely; otherwise it picks and
persists the next Attempt plus one ``selection_log`` audit row.

``finish_session`` finalizes to ``completed`` (or ``timed_out`` once the
window has elapsed) and recomputes competency + gaps deterministically.

Adaptive policy — fully deterministic, mirroring the documented flow
-------------------------------------------------------------------
* Questions 1-3 are basic MCQs (difficulty <= 2) from the validated bank,
  spread over the assessment's target concepts.
* From question 4 the verdict of the opening phase biases difficulty
  (3 correct -> raise, 2 -> medium, 0-1 -> basic in weak concepts), and
  every subsequent pick uses the accumulated evidence: correct answers
  raise that concept's difficulty, misses probe weak or still-uncovered
  target concepts.
* The configured question mix is met through quota pressure: a sql or
  essay type is picked once ``need_type / slots_left >= 0.5`` (and always
  when slots run out). MCQs fill all other slots, so sessions reach the
  10/2/1-style targets whenever the bank can supply them.
* Only ``status='validated'`` questions with a confirmed tag to a target
  concept, inside that concept's configured difficulty range, are
  eligible — AI drafts can never be served directly (NFR-09).
* Every decision is written to ``selection_log`` (FR-15). ``is_fallback``
  marks serves where the intended type or difficulty was unavailable and
  the engine fell back so no session is blocked.
"""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Optional

from sqlalchemy.orm import Session

from ..errors import AppError
from ..models import Account, Assessment, AssessmentSession, Attempt, Question
from ..repositories import AssessmentRepository
from ..schemas import (
    EvidenceItem,
    EvidenceRubric,
    EvidenceResult,
    McqOptionResult,
    ConceptRef,
    ServedMcqOption,
    ServedQuestion,
    ServeResult,
    SessionStateResult,
)
from .session_guard import (
    load_owned_active_session,
    load_owned_finalized_session,
)

from .evidence_context import capture_assessment, capture_question, question_view, assessment_view

OPENING_SIZE = 3
OPENING_MAX_DIFFICULTY = 2
QUOTA_PRESSURE_THRESHOLD = Decimal("0.5")


# ---------------------------------------------------------------- DTOs


def _served_question(repo: AssessmentRepository, attempt: Attempt, locale="en") -> ServedQuestion:
    q = question_view(attempt, locale)
    concepts = [t.concept.concept_name for t in q.concept_tags if t.confirmed and t.concept]
    options = [
        ServedMcqOption(
            option_id=o.option_id,
            option_label=o.option_label,
            option_text=o.option_text,
        )
        for o in q.options
    ] if q.question_type == "mcq" else []
    schema_sql = None
    if q.question_type == "sql":
        dataset = next(
            (d for d in (q.datasets if attempt.question_snapshot else repo.get_datasets_for_question(q.question_id))
             if not d.is_edge_case),
            None,
        )
        schema_sql = dataset.setup_sql if dataset else None
    return ServedQuestion(
        attempt_id=attempt.attempt_id,
        seq_no=attempt.seq_no,
        question_id=q.question_id,
        question_type=q.question_type,
        source=(attempt.question_snapshot or {}).get("source", "bank"),
        content_locale=getattr(q, "content_locale", "en"),
        prompt=q.prompt,
        difficulty_level=q.difficulty_level,
        points=q.points,
        concepts=concepts,
        options=options,
        schema_sql=schema_sql,
        submitted_at=attempt.submitted_at,
        selected_option_id=attempt.selected_option_id,
        sql_answer=attempt.sql_answer,
        essay_answer=attempt.essay_answer,
        score=attempt.score,
        draft=attempt.draft_answer,
        draft_revision=attempt.draft_revision,
        grading_status=attempt.grading_status,
    )


def _draft_has_answer(attempt) -> bool:
    draft = attempt.draft_answer or {}
    return any(value is not None and (not isinstance(value, str) or value.strip())
               for value in draft.values())


def progress(session: AssessmentSession, attempts: list[Attempt]):
    """Dispatch frozen progress by runner mode; old sessions keep batch rules."""
    runner_mode = (session.config_snapshot or {}).get("runner_mode")
    if runner_mode == "ai_adaptive":
        from .ai_adaptive import progress as ai_progress
        return ai_progress(session, attempts)
    if runner_mode == "adaptive":
        from .continuous_adaptive import progress as continuous_progress
        return continuous_progress(session, attempts)
    from .batch_adaptive import progress as batch_progress
    return batch_progress(session, attempts)


def _state(
    repo: AssessmentRepository,
    session: AssessmentSession,
    assessment: Assessment = None,
    display_locale: str | None = None,
    title_locale: str | None = None,
) -> SessionStateResult:
    from .result_version import version_meta
    assessment = assessment_view(session, repo)
    attempts = repo.session_attempts(session.session_id)
    pending = next((a for a in attempts if a.submitted_at is None), None)
    snapshot = session.config_snapshot or {}
    runner_mode = snapshot.get("runner_mode")
    fixed = runner_mode == "fixed"
    ability_estimate, study_suggestions = None, []
    if runner_mode == "ai_adaptive":
        from .ai_adaptive import estimate, study_suggestions as suggestions_for
        ability_estimate = estimate(session, attempts)
        study_suggestions = suggestions_for(repo.db, session)
    elif runner_mode == "adaptive":
        from .continuous_adaptive import estimate, study_suggestions as suggestions_for
        ability_estimate = estimate(session, attempts)
        study_suggestions = suggestions_for(repo.db, session)
    now = repo.server_time()
    expires_at = session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    started_at = session.started_at
    if started_at.tzinfo is None:
        started_at = started_at.replace(tzinfo=timezone.utc)
    finalized = session.status != "in_progress"
    from .question_localization import normalize_locale
    from .taxonomy_localization import localize_session_title
    active_title_locale = normalize_locale(display_locale or title_locale or session.locale or "en")
    return SessionStateResult(
        session_id=session.session_id,
        assessment_id=session.assessment_id,
        assessment_title=localize_session_title(assessment.title, active_title_locale, session=session),
        purpose=session.purpose,
        question_source=(session.config_snapshot or {}).get("source"),
        generation_fallback=(session.config_snapshot or {}).get("generation_fallback", False),
        bank_mixed=(session.config_snapshot or {}).get("bank_mixed", False),
        template_fallback=(session.config_snapshot or {}).get("template_fallback", False),
        ai_generated_count=(session.config_snapshot or {}).get("ai_generated_count", 0),
        generation_diagnostics=(session.config_snapshot or {}).get("generation_diagnostics", []),
        selection_notice=(session.config_snapshot or {}).get("selection_notice"),
        coverage_notice=(session.config_snapshot or {}).get("coverage_notice"),
        uncovered_concepts=(session.config_snapshot or {}).get("uncovered_concepts", []),
        locale=session.locale or "en",
        result_release_policy=session.result_release_policy,
        release_status=session.release_status,
        selected_concept_ids=(session.config_snapshot or {}).get("selected_concept_ids", []),
        difficulty=snapshot.get("difficulty"),
        assembly_mode=snapshot.get("assembly_mode"),
        runner_mode=runner_mode,
        result_kind=snapshot.get("result_kind"),
        adaptive_progress=progress(session, attempts),
        ability_estimate=ability_estimate,
        study_suggestions=study_suggestions,
        status=session.status,
        started_at=started_at,
        expires_at=expires_at,
        submitted_at=session.submitted_at,
        remaining_seconds=max(0, int((expires_at - now).total_seconds())),
        server_now=now,
        max_questions=assessment.max_questions,
        served_count=(sum(1 for a in attempts if a.first_opened_at is not None)
                      if fixed else len(attempts)),
        answered_count=(sum(1 for a in attempts if _draft_has_answer(a))
                        if fixed else sum(1 for a in attempts if a.submitted_at is not None)),
        current_question=_served_question(repo, pending, display_locale or session.locale or "en") if pending else None,
        done=finalized if fixed else finalized or len(attempts) >= assessment.max_questions,
        **version_meta(repo.db, session),
    )


# ------------------------------------------------------- eligibility


def _eligible_pool(
    assessment: Assessment, served_ids: set[int], repo: AssessmentRepository, *, opening_only=False
) -> list[tuple[Question, list[int]]]:
    """(question, qualifying target concept_ids) for every unserved
    validated question inside at least one target concept's range."""
    ranges = {
        t.concept_id: (t.min_difficulty, t.max_difficulty)
        for t in assessment.targets
    }
    pool: list[tuple[Question, list[int]]] = []
    from .question_service import _validation_missing
    from ..repositories import QuestionRepository
    bank = QuestionRepository(repo.db)
    used_families = repo.question_families(served_ids)
    for q in repo.eligible_questions(assessment, served_ids, opening_only=opening_only):
        if (q.family_id or q.question_id) in used_families or _validation_missing(bank, q):
            continue
        fits = [
            tag.concept_id
            for tag in q.concept_tags
            if tag.confirmed
            and tag.concept_id in ranges
            and ranges[tag.concept_id][0] <= q.difficulty_level <= ranges[tag.concept_id][1]
        ]
        if fits:
            pool.append((q, fits))
    return pool


# ---------------------------------------------------- evidence state


def _concept_perf(
    attempts: list[Attempt], target_ids: set[int]
) -> dict[int, dict]:
    """Per target concept: earned/possible points, last outcome, last
    difficulty — only from graded attempts (served-not-answered is not
    evidence, same rule as the competency engine)."""
    perf: dict[int, dict] = {
        cid: {"earned": Decimal("0"), "possible": Decimal("0"),
              "answered": 0, "last_correct": None, "last_diff": None}
        for cid in target_ids
    }
    for att in attempts:
        if att.submitted_at is None or att.score is None:
            continue
        q = question_view(att)
        if q is None:
            continue
        correct = att.score is not None and att.score >= q.points
        for tag in q.concept_tags:
            if not tag.confirmed or tag.concept_id not in perf:
                continue
            p = perf[tag.concept_id]
            p["earned"] += att.score or Decimal("0")
            p["possible"] += q.points
            p["answered"] += 1
            p["last_correct"] = correct
            p["last_diff"] = q.difficulty_level
    return perf


def _weakest_concept(candidates: list[int], perf: dict[int, dict]) -> int:
    """Lowest demonstrated competency first; uncovered concepts and ties
    resolve deterministically on concept_id."""
    def key(cid: int):
        p = perf[cid]
        pct = (p["earned"] / p["possible"]) if p["possible"] else Decimal("0")
        return (p["answered"] > 0, pct, cid)
    return min(candidates, key=key)


# ------------------------------------------------------- the pick


def _pick(
    assessment: Assessment,
    attempts: list[Attempt],
    pool: list[tuple[Question, list[int]]],
) -> tuple[Optional[Question], dict]:
    """Choose the next question; returns (question, decision_detail)."""
    served = len(attempts)
    ranges = {
        t.concept_id: (t.min_difficulty, t.max_difficulty)
        for t in assessment.targets
    }
    perf = _concept_perf(attempts, set(ranges))
    by_type: dict[str, list[tuple[Question, list[int]]]] = {}
    for q, fits in pool:
        by_type.setdefault(q.question_type, []).append((q, fits))

    counts = {"mcq": 0, "sql": 0, "essay": 0}
    for a in attempts:
        if a.question is not None:
            counts[question_view(a).question_type] = counts.get(
                question_view(a).question_type, 0) + 1
    need = {
        "mcq": max(0, assessment.target_mcq - counts["mcq"]),
        "sql": max(0, assessment.target_sql - counts["sql"]),
        "essay": max(0, assessment.target_essay - counts["essay"]),
    }
    slots_left = assessment.max_questions - served
    detail: dict = {
        "phase": "opening" if served < OPENING_SIZE else "adaptive",
        "need": need,
        "slots_left": slots_left,
    }

    # ----- phase 1: opening three basic MCQs -----
    if served < OPENING_SIZE:
        wanted = "mcq"
        cands = [(q, fits) for q, fits in by_type.get("mcq", [])
                 if q.difficulty_level <= OPENING_MAX_DIFFICULTY]
        detail["wanted_type"] = wanted
        if not cands:
            raise AppError(422, "opening_bank_incomplete", "The mandatory three basic MCQs are unavailable. Contact the administrator.")
        # spread coverage: prefer a target concept not yet seen this session
        seen = {
            tag.concept_id
            for a in attempts if a.question
            for tag in question_view(a).concept_tags
        }
        uncovered = [(q, f) for q, f in cands
                     if any(cid not in seen for cid in f)]
        chosen_from = uncovered or cands
        q = min(chosen_from, key=lambda qf: (qf[0].difficulty_level, qf[0].question_id))[0]
        detail["served_type"] = q.question_type
        detail["reason"] = "opening_basic_mcq"
        detail["concept_ids"] = [t.concept_id for t in q.concept_tags if t.confirmed]
        return q, detail

    # ----- opening verdict bias (applies to the Q4 pick) -----
    opening_bias: Optional[int] = None
    weak_probe = False
    if served == OPENING_SIZE:
        graded = [a for a in attempts if a.submitted_at is not None]
        opening_correct = sum(
            1 for a in graded
            if a.score is not None and a.score >= question_view(a).points
        )
        detail["opening_correct"] = opening_correct
        if opening_correct >= OPENING_SIZE:
            opening_bias = 3
        elif opening_correct == OPENING_SIZE - 1:
            opening_bias = 2
        else:
            opening_bias = 1
            weak_probe = True
        detail["opening_bias"] = opening_bias

    # ----- type selection: quota pressure -----
    quota = sorted(
        (t for t in ("sql", "essay") if need[t] > 0),
        key=lambda t: (-need[t] / slots_left, t),
    )
    pressured = [
        t for t in quota
        if Decimal(need[t]) / Decimal(slots_left) >= QUOTA_PRESSURE_THRESHOLD
    ]
    wanted = pressured[0] if pressured else "mcq"
    detail["wanted_type"] = wanted
    detail["pressure"] = {
        t: float(Decimal(need[t]) / Decimal(slots_left)) for t in quota
    }

    cands = by_type.get(wanted, [])
    if not cands:
        for t in quota + ["mcq", "sql", "essay"]:
            if by_type.get(t):
                detail["relaxed"] = f"{wanted}_unavailable"
                cands = by_type[t]
                break
    if not cands:
        return None, detail

    # ----- concept selection: coverage first, then weakest -----
    cand_concepts = sorted({cid for _, fits in cands for cid in fits})
    uncovered = [c for c in cand_concepts if perf[c]["answered"] == 0]
    if weak_probe or uncovered:
        concept = min(uncovered or cand_concepts)
        if not uncovered:
            concept = _weakest_concept(cand_concepts, perf)
        detail["concept_reason"] = (
            "uncovered" if uncovered else "weakest"
        )
    else:
        concept = _weakest_concept(cand_concepts, perf)
        detail["concept_reason"] = "weakest"
    detail["concept_id"] = concept

    # ----- difficulty preference -----
    p = perf[concept]
    min_d, max_d = ranges[concept]
    if opening_bias is not None:
        preferred = min(max(opening_bias, min_d), max_d)
    elif p["answered"] == 0 or p["last_diff"] is None:
        preferred = min_d
    elif p["last_correct"]:
        preferred = min(p["last_diff"] + 1, max_d)
    else:
        preferred = max(p["last_diff"] - 1, min_d)
    detail["preferred_difficulty"] = preferred

    typed = [(q, fits) for q, fits in cands if concept in fits]
    q = min(
        typed,
        key=lambda qf: (
            abs(qf[0].difficulty_level - preferred),
            qf[0].difficulty_level,
            qf[0].question_id,
        ),
    )[0]
    detail["served_type"] = q.question_type
    detail["served_difficulty"] = q.difficulty_level
    return q, detail


# ------------------------------------------------------------- API


def start_session(
    db: Session, assessment_id: int, learner: Account, *, locale="en", selection=None
) -> SessionStateResult:
    """Create (or resume) the learner's session and serve question 1."""
    if selection is not None:
        from .personalized_assessment import start_session as start_personalized
        return start_personalized(db, assessment_id, learner, selection, locale=locale)
    repo = AssessmentRepository(db)
    from ..repositories import SecurityRepository
    SecurityRepository(db).lock(f"assessment-start:{learner.account_id}:{assessment_id}")
    assessment = repo.get_assessment(assessment_id)
    if assessment is None:
        raise AppError(404, "assessment_not_found", "Assessment not found")
    if assessment.status != "published":
        raise AppError(
            409, "assessment_not_active", "This assessment is not open"
        )

    session = repo.active_session_for(learner.account_id, assessment_id)
    if session is not None:
        # resume — flip to timed_out first if the window has elapsed
        _maybe_timeout(session, db)
        return _state(repo, session, assessment)

    from .assessment_validation import validate_assessment_bank
    validate_assessment_bank(db, assessment)
    from .subscription_service import require_new_session
    require_new_session(db, learner)
    started_at = repo.server_time()
    expires = started_at + timedelta(
        minutes=assessment.duration_min
    )
    from .question_localization import normalize_locale
    session = repo.create_session(assessment_id, learner.account_id, expires, started_at=started_at,
                                  locale=normalize_locale(locale), result_release_policy=assessment.result_release_policy,
                                  purpose="TEST")
    session.config_snapshot = {**capture_assessment(assessment), "purpose": "TEST"}

    question, detail = _pick(assessment, [], _eligible_pool(assessment, set(), repo, opening_only=True))
    if question is None:
        db.rollback()
        raise AppError(
            409,
            "no_questions_available",
            "This assessment has no servable validated questions",
        )
    _serve(repo, session, question, 1, detail)
    db.commit()
    return _state(repo, session, assessment)


def serve_next(
    db: Session, session_id: int, learner: Account, *, commit=True, runner=None, llm=None
) -> ServeResult:
    """Return the pending question, or adaptively serve the next one."""
    repo = AssessmentRepository(db)
    session = load_owned_active_session(repo, session_id, learner)
    assessment = assessment_view(session, repo)
    snapshot = session.config_snapshot or {}
    if snapshot.get("runner_mode") == "fixed":
        raise AppError(409, "paper_requires_final_submit",
                       "FIXED papers are graded only on final submit")

    attempts = repo.session_attempts(session_id)
    pending = next((a for a in attempts if a.submitted_at is None), None)
    if pending is not None:
        return ServeResult(done=False, question=_served_question(repo, pending, session.locale or "en"))

    if snapshot.get("runner_mode") == "ai_adaptive":
        from .ai_adaptive import advance
        attempt = advance(repo, session, attempts, runner=runner, llm=llm)
        if commit:
            db.commit()
        return ServeResult(done=attempt is None,
                           question=_served_question(repo, attempt, session.locale or "en") if attempt else None)

    if snapshot.get("runner_mode") == "adaptive":
        from .continuous_adaptive import advance
        attempt = advance(repo, session, attempts)
        if commit:
            db.commit()
        return ServeResult(done=attempt is None,
                           question=_served_question(repo, attempt, session.locale or "en") if attempt else None)

    if snapshot.get("assembly_mode") == "ADAPTIVE":
        from .batch_adaptive import advance
        attempt = advance(repo, session, attempts)
        if commit:
            db.commit()
        return ServeResult(done=attempt is None, question=_served_question(repo, attempt, session.locale or "en") if attempt else None)

    if len(attempts) >= assessment.max_questions:
        return ServeResult(done=True, question=None)

    if (session.config_snapshot or {}).get("personalized"):
        from .personalized_assessment import serve_planned
        if snapshot.get("learner_defined") and snapshot.get("assembly_mode") == "PRACTICE":
            served_sequences = {item.seq_no for item in attempts}
            next_sequence = next(
                (seq for seq in range(1, assessment.max_questions + 1)
                 if seq not in served_sequences),
                None,
            )
            if next_sequence is None:
                return ServeResult(done=True, question=None)
        else:
            next_sequence = len(attempts) + 1
        attempt = serve_planned(repo, session, next_sequence)
        if commit:
            db.commit()
        return ServeResult(done=False, question=_served_question(repo, attempt, session.locale or "en"))

    served_ids = {a.question_id for a in attempts}
    pool = _eligible_pool(assessment, served_ids, repo, opening_only=len(attempts) < OPENING_SIZE)
    question, detail = _pick(assessment, attempts, pool)
    if question is None:
        return ServeResult(done=True, question=None)

    attempt = _serve(repo, session, question, len(attempts) + 1, detail)
    if commit:
        db.commit()
    return ServeResult(done=False, question=_served_question(repo, attempt, session.locale or "en"))


def serve_planned_question(
    db: Session, session_id: int, seq_no: int, learner: Account, display_locale=None
) -> ServedQuestion:
    """Serve or resume any planned question in a learner-defined practice.

    The frozen practice plan already fixes the question at ``seq_no``; opening
    it never changes the other questions, the timer or the grading rules.
    Re-opening an existing sequence returns the same attempt, so navigation
    cannot create duplicate attempts for one plan slot.
    """
    repo = AssessmentRepository(db)
    session = load_owned_active_session(repo, session_id, learner)
    snapshot = session.config_snapshot or {}
    if not snapshot.get("learner_defined") or snapshot.get("assembly_mode") != "PRACTICE":
        raise AppError(
            409,
            "question_navigation_unavailable",
            "Questions can only be selected directly in a fixed practice session",
        )
    plan = snapshot.get("question_plan") or []
    if seq_no < 1 or seq_no > len(plan):
        raise AppError(
            404, "question_not_found", "Question not found in this practice session"
        )

    attempts = repo.session_attempts(session_id)
    attempt = next((item for item in attempts if item.seq_no == seq_no), None)
    if attempt is None:
        from .personalized_assessment import serve_planned

        attempt = serve_planned(repo, session, seq_no)
        db.commit()
    question = _served_question(repo, attempt, display_locale or session.locale or "en")
    question.score = None
    return question


def _serve(
    repo: AssessmentRepository,
    session: AssessmentSession,
    question: Question,
    seq_no: int,
    detail: dict,
) -> Attempt:
    question = repo.lock_question_for_serving(question.question_id)
    if question is None or question.status != "validated":
        raise AppError(409, "question_bank_changed", "The question bank changed. Retry to load the current assessment question.")
    detail["served_type"] = detail.get("served_type") or question.question_type
    attempt = repo.create_attempt(
        session.session_id, question.question_id, seq_no
    )
    repo.create_selection_log(
        session.session_id,
        seq_no,
        question.question_id,
        is_fallback=detail.get("served_type") != detail.get("wanted_type")
        or "relaxed" in detail,
        decision_detail=detail,
    )
    attempt.question = question
    attempt.question_snapshot = capture_question(repo, question)
    return attempt


def get_state(
    db: Session,
    session_id: int,
    learner: Account,
    display_locale: str | None = None,
    title_locale: str | None = None,
) -> SessionStateResult:
    """Current session state — flips an elapsed session to timed_out."""
    repo = AssessmentRepository(db)
    session = repo.lock_session(session_id)
    if session is None or session.learner_id != learner.account_id:
        raise AppError(404, "session_not_found", "Assessment session not found")
    _maybe_timeout(session, db)
    return _state(repo, session, display_locale=display_locale, title_locale=title_locale)


def served_questions(db: Session, session_id: int, learner: Account, display_locale=None):
    """Read only the learner's already served snapshots, without grade evidence.

    The adaptive order stays authoritative. Browsing cannot reveal future
    questions, answer keys, grading fixtures, or unpublished official scores.
    Submitted answers remain immutable through the existing submission path.
    """
    repo = AssessmentRepository(db)
    session = load_owned_active_session(repo, session_id, learner)
    questions = []
    for attempt in repo.session_attempts(session_id):
        question = _served_question(repo, attempt, display_locale or session.locale or "en")
        question.score = None
        questions.append(question)
    return questions


def finish_session(
    db: Session, session_id: int, learner: Account
) -> SessionStateResult:
    """Learner submits the session (or it elapsed) -> finalize + recompute.

    Pending (served-not-answered) attempts stay unanswered and contribute
    no evidence — same rule as the competency engine.
    """
    repo = AssessmentRepository(db)
    session = repo.lock_session(session_id)
    if session is None or session.learner_id != learner.account_id:
        raise AppError(404, "session_not_found", "Assessment session not found")
    from .assessment_lifecycle import finalize
    finalize(db, session)
    return _state(repo, session)


def _expired(session: AssessmentSession, now: datetime) -> bool:
    expires_at = session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    return expires_at <= now


def _maybe_timeout(session: AssessmentSession, db: Session) -> None:
    if session.status == "in_progress" and _expired(session, AssessmentRepository(db).server_time()):
        from .assessment_lifecycle import finalize
        finalize(db, session, timed_out=True)


def get_evidence(
    db: Session, session_id: int, learner: Account, display_locale: str | None = None
) -> EvidenceResult:
    """UC18 — per-question evidence records, finalized sessions only."""
    repo = AssessmentRepository(db)
    session = load_owned_finalized_session(repo, session_id, learner,
                                           allow_provisional=True, allow_estimated=True)
    attempts = repo.session_attempts(session.session_id)
    adaptive = (session.config_snapshot or {}).get("runner_mode") == "adaptive"
    ability_estimate, study_suggestions = None, []
    if adaptive:
        from .continuous_adaptive import estimate, study_suggestions as suggestions_for
        ability_estimate = estimate(session, attempts)
        study_suggestions = suggestions_for(db, session)
    from .result_version import current_scores
    scores = current_scores(db, session)
    items = []
    for a in attempts:
        q = question_view(a, display_locale or session.locale or "en")
        grading_detail = dict(a.grading_detail) if a.grading_detail else None
        content_locale = getattr(q, "content_locale", "en")
        if grading_detail and content_locale != getattr(q, "original_locale", "en"):
            localized_rubrics = (a.question_snapshot or {}).get("localized_content", {}).get(content_locale, {}).get("rubrics", {})
            level = grading_detail.get("rubric_level")
            if level in localized_rubrics:
                grading_detail["rubric_level_label"] = localized_rubrics[level].get("label", level)
        items.append(EvidenceItem(
            seq_no=a.seq_no,
            attempt_id=a.attempt_id,
            question_id=a.question_id,
            question_type=q.question_type,
            content_locale=content_locale,
            prompt=q.prompt,
            explanation=q.explanation,
            difficulty_level=q.difficulty_level,
            points=q.points,
            concepts=[
                ConceptRef(
                    concept_id=t.concept.concept_id,
                    concept_code=t.concept.concept_code,
                    concept_name=t.concept.concept_name,
                )
                for t in q.concept_tags if t.concept
            ],
            options=[
                McqOptionResult(
                    option_id=o.option_id,
                    option_label=o.option_label,
                    option_text=o.option_text,
                    is_correct=o.is_correct,
                )
                for o in q.options
            ] if q.question_type == "mcq" else [],
            rubrics=[EvidenceRubric(
                level_name=r.level_name,
                display_label=getattr(r, "display_label", r.level_name),
                min_score=r.min_score,
                max_score=r.max_score,
                criteria=r.criteria,
            ) for r in q.rubrics] if q.question_type == "essay" else [],
            selected_option_id=a.selected_option_id,
            sql_answer=a.sql_answer,
            essay_answer=a.essay_answer,
            score=scores.get(a.attempt_id, a.score),
            grading_detail=grading_detail,
            served_at=a.served_at,
            submitted_at=a.submitted_at,
        ))
    return EvidenceResult(
        session_id=session.session_id, status=session.status,
        provisional=session.release_status in ("provisional_ai", "pending_review"),
        result_kind=(session.config_snapshot or {}).get("result_kind"),
        ability_estimate=ability_estimate, study_suggestions=study_suggestions,
        items=items, adaptive_progress=progress(session, attempts)
    )
