"""Durable evaluations: leased jobs, data-keyed cache and release boundaries."""
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import select, or_, func
from ..errors import AppError
from ..models import AssessmentSession, EvaluationRecord, GradingJob, GradeEditAudit, Attempt, Question
from ..repositories import AssessmentRepository, SecurityRepository
from .evidence_context import question_view
from .prompt_builder import digest, VERSION, canonical
from .essay_evidence import repeats_question, rule_score
from .evaluation_pipeline import evaluate
from .question_localization import normalize_locale
from .taxonomy_localization import localize_concept_name, localize_subject_area

# A real provider call can take a minute; only a row idle this long (and not
# under a live lease) is finished with the deterministic rules instead.
STALE_EVALUATION_SECONDS = 150


def is_practice(session):
    return bool((session.config_snapshot or {}).get("learner_defined"))


def _resolve_locale(db, learner_id, session=None, locale=None):
    if locale is not None:
        return normalize_locale(locale)
    if session is not None and getattr(session, "locale", None):
        return normalize_locale(session.locale)
    if db is not None:
        latest = db.scalar(
            select(AssessmentSession.locale).where(AssessmentSession.learner_id == learner_id)
            .order_by(AssessmentSession.started_at.desc(), AssessmentSession.session_id.desc()).limit(1)
        )
        if latest:
            return normalize_locale(latest)
    return "vi"


def _scope_key(session_id, active_locale):
    return f"attempt:{session_id}:{active_locale}" if session_id else f"overall:{active_locale}"


def _uncovered_for_view(db, session, raw_uncovered, active_locale):
    if not raw_uncovered:
        return []
    from .practice_bank import available_concept_ids_for_snapshot
    snapshot = (session.config_snapshot or {}) if session else {}
    available_ids = available_concept_ids_for_snapshot(db, snapshot)
    code_by_id = {c.get("concept_id"): c.get("concept_code") for c in snapshot.get("concepts", []) if c.get("concept_id")}
    filtered = []
    for item in raw_uncovered:
        cid = item.get("concept_id")
        if cid in available_ids:
            continue
        code = item.get("concept_code") or code_by_id.get(cid)
        name = localize_concept_name(code, item.get("concept_name", ""), active_locale)
        filtered.append({**item, "concept_name": name})
    return filtered


def concept_context_for(db, session, *, include_uncovered=False, locale=None):
    """Deterministic per-concept context; never contains learner identity."""
    if session is None:
        return []
    active_locale = normalize_locale(locale or getattr(session, "locale", None) or "vi")
    snapshot = session.config_snapshot or {}
    attempts = AssessmentRepository(db).session_attempts(session.session_id)
    covered = {tag.concept_id for attempt in attempts for tag in question_view(attempt).concept_tags
               if tag.confirmed}
    from ..models import ConceptCompetency
    rows = {row.concept_id: row for row in db.scalars(
        select(ConceptCompetency).where(ConceptCompetency.session_id == session.session_id)
    )}
    # Existing regrades may predate the refresh of persisted competency rows.
    from .result_version import current_scores
    scores = current_scores(db, session)
    if scores:
        from ..repositories import CompetencyRepository
        from .competency_service import _aggregate, concept_items
        from .evidence_context import targets_for_session
        evidence = [a for a in attempts if a.attempt_id in scores]
        targets = targets_for_session(session, CompetencyRepository(db))
        rows = {item.concept_id: item for item in concept_items(session, _aggregate(evidence, scores), targets)}
    result, seen = [], set()
    for item in snapshot.get("concepts", []):
        cid = item.get("concept_id")
        if not cid or cid in seen:
            continue
        is_covered = cid in covered
        if not include_uncovered and not is_covered:
            continue
        seen.add(cid)
        row = rows.get(cid)
        pct = float(row.competency_pct) if row is not None and row.points_possible else None
        target = item.get("target_pct")
        target = float(target) if target is not None else None
        result.append({
            "concept_id": cid,
            "concept_code": item.get("concept_code"),
            "concept_name": localize_concept_name(
                item.get("concept_code"), item.get("concept_name", ""), active_locale
            ),
            "competency_pct": pct,
            "target_pct": target,
            "below_target": bool(row.below_target) if row is not None else (
                pct is not None and target is not None and pct < target),
            "covered": is_covered,
        })
    if not result:
        for attempt in attempts:
            for tag in question_view(attempt).concept_tags:
                if not tag.confirmed or tag.concept_id in seen:
                    continue
                seen.add(tag.concept_id)
                row = rows.get(tag.concept_id)
                pct = float(row.competency_pct) if row is not None and row.points_possible else None
                result.append({
                    "concept_id": tag.concept_id,
                    "concept_code": tag.concept.concept_code,
                    "concept_name": localize_concept_name(
                        tag.concept.concept_code, tag.concept.concept_name, active_locale
                    ),
                    "competency_pct": pct,
                    "target_pct": None,
                    "below_target": bool(row.below_target) if row is not None else False,
                    "covered": True,
                })
    return result[:100]


def owned_session(db, learner_id, session_id):
    session = db.scalar(select(AssessmentSession).where(AssessmentSession.session_id == session_id,
        AssessmentSession.learner_id == learner_id).with_for_update().execution_options(populate_existing=True))
    if not session or session.learner_id != learner_id:
        raise AppError(404, "session_not_found", "Không tìm thấy bài làm.")
    return session


def shorten_text(value, limit):
    if isinstance(value, str):
        return value[:limit]
    if isinstance(value, list):
        return [shorten_text(item, limit) for item in value]
    if isinstance(value, dict):
        return {key: shorten_text(item, limit) for key, item in value.items()}
    return value


def data_for(db, learner_id, session_id=None, *, locale=None):
    repo = AssessmentRepository(db)
    all_sessions = repo.sessions_for_learner(learner_id)
    selected = [s for s in all_sessions if s.status != "in_progress" and
                (s.session_id == session_id if session_id else s.release_status == "published")]
    selected.sort(key=lambda s: (s.started_at, s.session_id))
    target_session = selected[-1] if selected else None
    active_locale = _resolve_locale(db, learner_id, target_session, locale)
    pending = sum(s.status != "in_progress" and s.release_status != "published" for s in all_sessions)
    metrics = {k: defaultdict(lambda: [Decimal(0), Decimal(0)]) for k in ("clo", "topic", "difficulty")}
    history, items, fingerprints = [], [], []
    from .result_version import scores_by_session
    # The original single-paper grading job must observe attempt edits to
    # invalidate its locale-specific cache. A published regrade supersedes
    # that evidence. Overall reports always use the published scores.
    published = scores_by_session(db, selected, regrades_only=session_id is not None)
    recurring = defaultdict(set)
    for session in selected:
        earned, possible = Decimal(0), Decimal(0)
        for attempt in repo.session_attempts(session.session_id):
            if attempt.submitted_at is None:
                continue
            question = question_view(attempt, active_locale)
            snapshot = attempt.question_snapshot or {}
            score = published.get(session.session_id, {}).get(attempt.attempt_id, attempt.score)
            if score is not None and score < question.points:
                for tag in question.concept_tags:
                    if tag.confirmed:
                        concept_label = localize_concept_name(
                            getattr(tag.concept, "concept_code", None),
                            tag.concept.concept_name,
                            active_locale,
                        )
                        recurring[concept_label].add(session.session_id)
            points = question.points
            earned += score or 0
            possible += points
            answer = (attempt.sql_answer or attempt.essay_answer) if question.question_type != "mcq" else str(attempt.selected_option_id)
            fingerprints.append(digest([snapshot, str(score), answer, attempt.review_revision]))
            topics = sorted({localize_subject_area(t.concept.subject_area, active_locale)
                             for t in question.concept_tags if t.confirmed}) or [localize_subject_area(None, active_locale)]
            clos = [c.get("clo_code", str(c.get("clo_id"))) for c in snapshot.get("clo_mappings", [])]
            if active_locale == "en":
                difficulty = "Easy" if question.difficulty_level <= 2 else "Medium" if question.difficulty_level == 3 else "Hard"
            else:
                difficulty = "Dễ" if question.difficulty_level <= 2 else "Vừa" if question.difficulty_level == 3 else "Khó"
            for dimension, keys in (("clo", clos), ("topic", topics), ("difficulty", [difficulty])):
                for key in set(keys):
                    metrics[dimension][key][0] += score or 0
                    metrics[dimension][key][1] += points
            concepts = [localize_concept_name(getattr(t.concept, "concept_code", None), t.concept.concept_name, active_locale)
                        for t in question.concept_tags if t.confirmed]
            items.append(dict(attempt_id=attempt.attempt_id, question_id=question.question_id, type=question.question_type,
                prompt=question.prompt[:1600], answer=str(answer or "")[:30000], points=str(points), score=str(score) if score is not None else None,
                reference_answer=(question.reference_answer or "")[:1600],
                options=[{"id": o.option_id, "text": o.option_text, "correct": o.is_correct} for o in question.options],
                concepts=concepts, clo=clos, topics=topics, difficulty=difficulty,
                rubric=[dict(level=r.level_name, min=str(r.min_score), max=str(r.max_score), criteria=r.criteria) for r in question.rubrics]))
            if question.question_type == "essay" and not score:
                duplicate = repeats_question(question.prompt, answer, snapshot)
                if score is None or duplicate:
                    items[-1]["prompt_only"] = duplicate
                if score is None:
                    items[-1]["rule_score"] = rule_score(
                        question.prompt, answer, question.reference_answer, points, prompt_only=duplicate)
        percentage = float((earned / possible * 100).quantize(Decimal(".01"), rounding=ROUND_HALF_UP)) if possible else 0
        history.append(dict(session_id=session.session_id, ordinal=len(history)+1, date=session.started_at.isoformat(), earned=str(earned), possible=str(possible), percentage=percentage))
    dimensions = {dimension: [dict(label=label, earned=str(value[0]), possible=str(value[1]),
        percentage=float((value[0] / value[1] * 100).quantize(Decimal(".01"), rounding=ROUND_HALF_UP)) if value[1] else 0)
        for label, value in sorted(groups.items())] for dimension, groups in metrics.items()}
    total_earned = sum((Decimal(h["earned"]) for h in history), Decimal(0))
    total_possible = sum((Decimal(h["possible"]) for h in history), Decimal(0))
    score = {"earned": str(total_earned), "possible": str(total_possible),
             "percentage": float((total_earned/total_possible*100).quantize(Decimal(".01"), rounding=ROUND_HALF_UP)) if total_possible else 0}
    # Keep aggregate evidence from every attempt, with bounded chart detail.
    history_hash = digest(history)
    compact_history = [history[0], *history[-499:]] if len(history) > 500 else history
    attempt_counts = {}
    if session_id:
        total_q = len(items)
        essay_q = sum(1 for item in items if item.get("type") == "essay")
        graded_q = sum(1 for item in items if item.get("score") is not None)
        attempt_counts = {
            "question_count": total_q,
            "auto_graded_count": total_q - essay_q,
            "essay_count": essay_q,
            "graded_count": graded_q,
        }
    data = dict(version=VERSION, mode="attempt" if session_id else "overall", locale=active_locale,
                attempt_count=len(selected), **attempt_counts, score=score,
                history=compact_history, history_hash=history_hash, dimensions=dimensions, items=items[-80:],
                recurring_weaknesses=[{"concept": key, "attempts": len(value)} for key, value in sorted(recurring.items()) if len(value) >= 2],
                evidence_hash=digest(fingerprints), details_truncated=len(items) > 80 or len(history) > 500)
    # A single attempt must retain every question for feedback, even with long rubrics.
    if session_id:
        for limit in (800, 400, 200, 100, 50, 16):
            if len(canonical(data).encode()) <= 165000:
                break
            data["items"] = shorten_text(data["items"], limit)
            data["details_truncated"] = True
    # Overall aggregates and hashes cover all attempts; only recent detail is bounded.
    while not session_id and len(canonical(data).encode()) > 165000 and data["items"]:
        data["items"].pop(0)
        data["details_truncated"] = True
    return data, pending


def ensure(db, learner_id, session_id=None, *, debounce_seconds=0, locale=None):
    data, pending = data_for(db, learner_id, session_id, locale=locale)
    key = _scope_key(session_id, data["locale"])
    SecurityRepository(db).lock(f"evaluation:{learner_id}:{key}")
    row = db.scalar(select(EvaluationRecord).where(EvaluationRecord.learner_id == learner_id, EvaluationRecord.scope_key == key).with_for_update().execution_options(populate_existing=True))
    input_hash = digest(data)
    now = datetime.now(timezone.utc)
    available_at = now + timedelta(seconds=debounce_seconds)
    if not row:
        row = EvaluationRecord(learner_id=learner_id, session_id=session_id, scope_key=key,
                               input_hash=input_hash, status="pending", available_at=available_at)
        db.add(row)
    elif row.input_hash != input_hash:
        row.input_hash, row.status, row.payload, row.lease_until = input_hash, "pending", None, None
        row.available_at = available_at
        row.updated_at = now
    db.flush()
    return row, data, pending


def _adjusted(db, session_id):
    return bool(session_id and db.scalar(
        select(GradeEditAudit.audit_id).join(Attempt, GradeEditAudit.attempt_id == Attempt.attempt_id)
        .where(Attempt.session_id == session_id,
               GradeEditAudit.old_score.is_distinct_from(GradeEditAudit.new_score)).limit(1)))


_METRIC_CENT = Decimal("0.01")


def _metric_text(value):
    """Serialize a metric as the decimal string used by new snapshots."""
    return str(Decimal(str(value if value is not None else 0)).quantize(_METRIC_CENT))


def _number(value):
    """Return the response-contract float for a numeric JSON/DB value."""
    return None if value is None else float(Decimal(str(value)))


def _metric(value):
    value = value or {}
    return {
        "earned": _metric_text(value.get("earned")),
        "possible": _metric_text(value.get("possible")),
        "percentage": float(value.get("percentage") or 0),
    }


def _question_results(db, session, scores=None, locale=None):
    score_map = {int(item["attempt_id"]): item for item in (scores or [])}
    active_locale = normalize_locale(locale or getattr(session, "locale", None) or "vi")
    results = []
    for attempt in AssessmentRepository(db).session_attempts(session.session_id):
        question = question_view(attempt, active_locale)
        snapshot = score_map.get(attempt.attempt_id, {})
        results.append({
            "attempt_id": attempt.attempt_id, "question_id": attempt.question_id,
            "question_type": question.question_type, "prompt": question.prompt,
            "score": _number(snapshot.get("score", attempt.score)),
            "points": _number(snapshot.get("points", question.points)),
            "grading_status": snapshot.get("grading_status", attempt.grading_status),
        })
    return results


def _concept_results(db, session, evaluation, stored=None, *, include_uncovered=False, locale=None):
    active_locale = normalize_locale(locale or getattr(session, "locale", None) or "vi")
    if stored:
        base = [item for item in stored if include_uncovered or item.get("covered", True)]
    else:
        base = concept_context_for(db, session, include_uncovered=include_uncovered, locale=active_locale)
    notes = {int(item["concept_id"]): item for item in (evaluation or {}).get("concepts", [])
             if item.get("concept_id") is not None}
    results = []
    for item in base:
        note = notes.get(int(item["concept_id"]), {})
        result = {
            **item,
            "concept_name": localize_concept_name(
                item.get("concept_code"), item.get("concept_name", ""), active_locale
            ),
            "strength": note.get("strength"),
            "weakness": note.get("weakness"),
            "recommendation": note.get("recommendation"),
        }
        for key in ("competency_pct", "target_pct"):
            if key in result:
                result[key] = _number(result[key])
        results.append(result)
    return results


def _final_view(db, session, data, pending):
    from ..models import SessionFinalResult
    final = db.scalar(select(SessionFinalResult).where(
        SessionFinalResult.session_id == session.session_id))
    if final is None:
        raise AppError(409, "final_result_unavailable", "The final result is not available yet.")
    ai = final.ai_evaluation or {}
    active_locale = data.get("locale", "vi")
    return {
        "status": "ready", "provisional": False, "final": True,
        "attempt_count": data["attempt_count"], "pending_count": pending,
        "dimensions": data["dimensions"], "history": data["history"],
        "score": _metric(final.overall or data["score"]),
        "details_truncated": data["details_truncated"],
        "input_hash": final.evaluation_input_hash,
        "uncovered_concepts": _uncovered_for_view(db, session, final.uncovered_concepts, active_locale),
        "question_results": _question_results(db, session, final.scores, locale=active_locale),
        "concept_results": _concept_results(db, session, final.final_evaluation,
                                             final.concept_results, locale=active_locale),
        "result": {
            "evaluation": final.final_evaluation,
            "prompt_hash": ai.get("prompt_hash", ""),
            "builder_fallback": bool(ai.get("builder_fallback")),
            "evaluator_fallback": bool(ai.get("evaluator_fallback")),
        },
        "approved": True, "adjusted": _adjusted(db, session.session_id),
        "source": "admin_approved" if final.source == "admin" else "legacy_admin_approved",
        "approved_at": final.approved_at,
    }


def _pending_view(db, row, data, pending, session, progress):
    view = _updating_view(db, row, data, pending, session)
    view.update(status="processing" if progress["ai_step"] == "running" else "pending",
                progress=progress)
    return view


def _official_view(db, session, data, pending, row=None):
    """AI score made official at finalize (PR 3B-2). No publication wait."""
    from ..models import SessionResultVersionScore
    rows = db.execute(
        select(SessionResultVersionScore.attempt_id,
               SessionResultVersionScore.score, SessionResultVersionScore.max_score)
        .where(SessionResultVersionScore.session_id == session.session_id,
               SessionResultVersionScore.result_version_id
               == session.current_result_version_id)
    ).all()
    earned = sum((Decimal(str(row[1])) for row in rows), Decimal(0))
    possible = sum((Decimal(str(row[2])) for row in rows), Decimal(0))
    percentage = ((earned / possible * 100).quantize(Decimal("0.01"),
                  rounding=ROUND_HALF_UP) if possible else Decimal(0))
    scores = [{"attempt_id": attempt_id, "score": str(score),
               "points": str(max_score), "grading_status": "graded"}
              for attempt_id, score, max_score in rows]
    snapshot = session.config_snapshot or {}
    active_locale = data.get("locale", "vi")
    return {
        "status": "ready", "provisional": False, "final": True,
        "attempt_count": data["attempt_count"], "pending_count": pending,
        "dimensions": data["dimensions"], "history": data["history"],
        "score": {"earned": _metric_text(earned), "possible": _metric_text(possible),
                  "percentage": float(percentage)},
        "details_truncated": data["details_truncated"],
        "input_hash": data.get("input_hash", ""),
        # The AI analysis is published with the score it explains.
        "result": row.payload if row is not None and row.status == "ready" else None,
        "approved": False, "adjusted": False,
        "source": "ai", "approved_at": None,
        "uncovered_concepts": _uncovered_for_view(db, session, snapshot.get("uncovered_concepts", []), active_locale),
        "question_results": _question_results(db, session, scores, locale=active_locale),
        "concept_results": _concept_results(
            db, session, (row.payload or {}).get("evaluation") if row is not None and row.status == "ready" else None,
            locale=active_locale),
        "cancel_reason": session.cancel_reason,
        "cancelled_at": session.cancelled_at,
        "tab_leave_count": int(session.tab_leave_count or 0),
    }


def _provisional_view(db, session, row, data, pending):
    evaluation = (row.payload or {}).get("evaluation", {})
    snapshot = session.config_snapshot or {}
    active_locale = data.get("locale", "vi")
    return {
        "status": "provisional", "provisional": True, "final": False,
        "attempt_count": data["attempt_count"], "pending_count": pending,
        "dimensions": data["dimensions"], "history": data["history"],
        "score": data["score"], "details_truncated": data["details_truncated"],
        "input_hash": row.input_hash,
        "uncovered_concepts": _uncovered_for_view(db, session, snapshot.get("uncovered_concepts", []), active_locale),
        "question_results": _question_results(db, session, locale=active_locale),
        "concept_results": _concept_results(db, session, evaluation, locale=active_locale),
        "result": row.payload, "approved": False,
        "adjusted": _adjusted(db, session.session_id), "source": "ai",
        "approved_at": None,
    }


def _updating_view(db, row, data, pending, session):
    active_locale = data.get("locale", "vi")
    return {
        "status": "updating", "provisional": False, "final": False,
        "attempt_count": data["attempt_count"], "pending_count": pending,
        "dimensions": {}, "history": [], "score": None, "details_truncated": False,
        "input_hash": row.input_hash, "result": None, "approved": False,
        "adjusted": False, "source": None, "approved_at": None,
        "uncovered_concepts": _uncovered_for_view(
            db, session, (session.config_snapshot or {}).get("uncovered_concepts", []), active_locale
        ) if session is not None else [],
        "question_results": [], "concept_results": [],
    }


def _view(db, learner_id, session_id=None, *, admin=False, retry=False, locale=None):
    session = owned_session(db, learner_id, session_id) if session_id else None
    if session and session.status == "in_progress":
        msg = (
            "Please finish the assessment before viewing the evaluation."
            if _resolve_locale(db, learner_id, session, locale) == "en"
            else "Hãy hoàn thành bài trước khi xem đánh giá."
        )
        raise AppError(409, "session_in_progress", msg)
    if session and session.status == "cancelled":
        # Integrity cancellation is final and already zeroed; never queue an
        # AI evaluation or expose partial draft evidence for it.
        attempts = AssessmentRepository(db).session_attempts(session.session_id)
        possible = sum((question_view(a).points for a in attempts), Decimal(0))
        return {
            "status": "cancelled", "provisional": False, "final": True,
            "attempt_count": len(attempts), "pending_count": 0,
            "dimensions": {}, "history": [],
            "score": {"earned": "0.00", "possible": _metric_text(possible),
                      "percentage": 0.0},
            "details_truncated": False, "input_hash": "",
            "result": None, "approved": False, "adjusted": False,
            "source": None, "approved_at": None,
            "uncovered_concepts": [], "question_results": [],
            "concept_results": [],
            "cancel_reason": session.cancel_reason,
            "cancelled_at": session.cancelled_at,
            "tab_leave_count": int(session.tab_leave_count or 0),
        }
    from .result_version import is_ai_official
    if session:
        # reconcile() and publication below update the session. Lock it before
        # the evaluation, in the order the graders and the evaluator use
        # (session -> evaluation), so concurrent polls cannot deadlock them.
        session = AssessmentRepository(db).lock_session(session.session_id)
    row, data, pending = ensure(db, learner_id, session_id, locale=locale)
    active_locale = data["locale"]
    # A stale worker is safely recoverable, even after a process restart. A
    # provider call that still holds its lease is left alone: a real model can
    # take longer than a template and must not be replaced by the rules.
    now = datetime.now(timezone.utc)
    leased = row.status == "processing" and row.lease_until is not None and row.lease_until > now
    stale = (now - row.updated_at).total_seconds() > STALE_EVALUATION_SECONDS and not leased
    # An explicit retry stays the learner's bounded way out of a hung provider,
    # except on an AI-official test: its score is published without a human,
    # so a retry there must not swap a leased provider analysis for the rules.
    protected = leased and session is not None and is_ai_official(session)
    force = row.status != "ready" and not protected and (retry or stale)
    if force:
        db.commit()
        process_one(db, force_id=row.evaluation_id, force_fallback=True)
        db.refresh(row)
        data, pending = data_for(db, learner_id, session_id, locale=active_locale)
    if session and is_ai_official(session) and session.current_result_version_id is None:
        # The official score waits for grading and the AI analysis; until then
        # the learner sees real progress, never a partial "official" score.
        from .grading_review import reconcile
        from .result_version import official_progress, publish_official_if_ready
        session = AssessmentRepository(db).lock_session(session.session_id)
        reconcile(db, session)
        published = publish_official_if_ready(db, session)
        progress = None if published else official_progress(db, session)
        db.commit()
        db.refresh(session)
        db.refresh(row)
        if progress is not None:
            return _pending_view(db, row, data, pending, session, progress)
    if (session and session.current_result_version_id is not None
            and is_ai_official(session)):
        if row.status != "ready":
            from .result_version import official_progress
            progress = official_progress(db, session, row)
            db.commit()
            return _pending_view(db, row, data, pending, session, progress)
        db.commit()
        return _official_view(db, session, data, pending, row)
    if session and is_practice(session):
        from .grading_review import reconcile
        # A forced evaluation above committed and released the session lock.
        session = AssessmentRepository(db).lock_session(session.session_id)
        reconcile(db, session)
        db.commit()
        db.refresh(session)
        db.refresh(row)
        if session.release_status == "published":
            return _final_view(db, session, data, pending)
        if row.status == "ready" and session.release_status in ("provisional_ai", "pending_review"):
            return _provisional_view(db, session, row, data, pending)
        if row.status != "ready" and row.available_at and row.available_at > now:
            return _updating_view(db, row, data, pending, session)
    if (session and not admin and row.status == "ready"
            and session.release_status != "published"):
        msg = "Awaiting administrator approval." if active_locale == "en" else "Đang chờ quản trị viên duyệt"
        db.commit()
        return {"status": "awaiting_approval", "message": msg}
    result = {"status": "empty" if not data["attempt_count"] else row.status,
        "attempt_count": data["attempt_count"], "pending_count": pending, "dimensions": data["dimensions"],
        "history": data["history"], "score": data["score"], "details_truncated": data["details_truncated"],
        "input_hash": row.input_hash, "result": row.payload if row.status == "ready" else None,
        "approved": bool(session and session.result_release_policy == "HUMAN_VERIFIED" and session.release_status == "published"),
        "adjusted": _adjusted(db, session_id)}
    if session and not admin and session.release_status != "published":
        from .result_version import official_progress
        result.update(status="pending", dimensions={}, history=[], result=None, score=None,
                      progress=official_progress(db, session, row))
    db.commit()
    return result


def view(db, learner_id, session_id=None, *, admin=False, retry=False, locale=None):
    """Learner result view decorated with PR 3B-2 result metadata."""
    from .result_version import version_meta
    result = _view(db, learner_id, session_id, admin=admin, retry=retry, locale=locale)
    session = owned_session(db, learner_id, session_id) if session_id else None
    if isinstance(result, dict) and session is not None:
        result.update(version_meta(db, session))
    return result


def ready(db, session, locale=None):
    row, _, _ = ensure(db, session.learner_id, session.session_id, locale=locale)
    return row.status == "ready"


def process_one(db, llm=None, settings=None, *, force_id=None, force_fallback=False):
    from ..config import get_settings
    settings = settings or get_settings()
    # A caller may reuse a long-lived session (worker tests, seed scripts).
    # Never snapshot data from identity-mapped attempts that were loaded before
    # their answers or grades were committed: the data-hash guard would then
    # read a stale digest and bounce the job back to pending forever.
    db.expire_all()
    now = datetime.now(timezone.utc)
    query = select(EvaluationRecord).where(or_(EvaluationRecord.status == "pending",
        (EvaluationRecord.status == "processing") & (EvaluationRecord.lease_until < now)),
        EvaluationRecord.available_at <= now)
    # A failed/pending SQL row must not sit at the queue head and starve other
    # learners. Respect frozen types even if the live bank was later edited.
    blocked = select(Attempt.attempt_id).join(Question, Question.question_id == Attempt.question_id).where(
        Attempt.session_id == EvaluationRecord.session_id, Attempt.submitted_at.is_not(None), Attempt.score.is_(None),
        func.coalesce(Attempt.question_snapshot["question_type"].astext, Question.question_type) != "essay").exists()
    query = query.where(or_(EvaluationRecord.session_id.is_(None), ~blocked))
    if force_id:
        query = select(EvaluationRecord).where(EvaluationRecord.evaluation_id == force_id,
                                                EvaluationRecord.available_at <= now)
    row = db.scalar(query.order_by(EvaluationRecord.updated_at).with_for_update(skip_locked=True).limit(1).execution_options(populate_existing=True))
    if not row or row.status == "ready":
        return False
    session = db.get(AssessmentSession, row.session_id) if row.session_id else None
    if session:
        attempts = AssessmentRepository(db).session_attempts(session.session_id)
        if any(a.submitted_at and question_view(a).question_type != "essay" and a.score is None for a in attempts):
            db.rollback()
            return False
    row.status, row.lease_until = "processing", now + timedelta(seconds=180)
    row_id, expected_hash, lease = row.evaluation_id, row.input_hash, row.lease_until
    row_locale = None
    if ":" in (row.scope_key or ""):
        tail = row.scope_key.rsplit(":", 1)[-1]
        if tail in ("en", "vi"):
            row_locale = tail
    from .llm.service import for_learner
    llm = for_learner(llm, row.learner_id)
    locale = _resolve_locale(db, row.learner_id, session, row_locale)
    data, _ = data_for(db, row.learner_id, row.session_id, locale=locale)
    concept_context = concept_context_for(db, session, locale=locale) if session else []
    db.commit()
    # Never hold a database lock across local inference or a provider request.
    payload = evaluate(data, llm, settings=settings,
                       force_fallback=force_fallback or not data["attempt_count"],
                       concept_context=concept_context, locale=locale)
    # Other transactions may have retried or edited while inference was running.
    # expire_on_commit=False must not turn the lease check into a stale read.
    db.expire_all()
    if session:
        session = AssessmentRepository(db).lock_session(session.session_id)
    row = db.scalar(select(EvaluationRecord).where(EvaluationRecord.evaluation_id == row_id).with_for_update().execution_options(populate_existing=True))
    if row.input_hash != expected_hash or row.lease_until != lease:
        db.rollback()
        return True
    latest, _ = data_for(db, row.learner_id, row.session_id, locale=locale)
    if digest(latest) != digest(data):
        row.status, row.input_hash, row.lease_until = "pending", digest(latest), None
        db.commit()
        return True
    essays_scored = False
    if session and is_practice(session):
        proposals = {item["attempt_id"]: item["essay_score_proposal"] for item in payload["evaluation"]["question_comments"]}
        for attempt in AssessmentRepository(db).session_attempts(session.session_id):
            if question_view(attempt).question_type == "essay" and attempt.score is None:
                proposal = proposals.get(attempt.attempt_id)
                if proposal is None:
                    from .evaluation_pipeline import essay_proposal
                    item = next(i for i in data["items"] if i["attempt_id"] == attempt.attempt_id)
                    proposal = essay_proposal(item)
                attempt.score = Decimal(str(proposal)).quantize(Decimal(".01"), rounding=ROUND_HALF_UP)
                attempt.grading_status = "graded"
                attempt.grading_detail = {"grader": "evaluator", "points_earned": str(attempt.score),
                    "points_possible": str(question_view(attempt).points), "fallback_used": payload["evaluator_fallback"]}
                job = db.scalar(select(GradingJob).where(GradingJob.attempt_id == attempt.attempt_id))
                if job:
                    job.status, job.finished_at, job.lease_until = "completed", now, None
                essays_scored = True
        if essays_scored:
            db.flush()
            from .competency_service import detect_session_gaps
            detect_session_gaps(db, session, commit=False)
            data, _ = data_for(db, row.learner_id, row.session_id, locale=locale)
            concept_context = concept_context_for(db, session, locale=locale)
            payload = evaluate(data, llm, settings=settings,
                               force_fallback=force_fallback or not data["attempt_count"],
                               concept_context=concept_context, locale=locale)
    row.status, row.payload, row.input_hash, row.lease_until = "ready", payload, digest(data), None
    row.updated_at = datetime.now(timezone.utc)
    db.flush()
    if session and is_practice(session):
        from .competency_service import detect_session_gaps
        from .grading_review import reconcile
        detect_session_gaps(db, session, commit=False)
        reconcile(db, session)
        from .result_version import publish_official_if_ready
        publish_official_if_ready(db, session)
    db.commit()
    return True
