"""Efficient bank metadata selection, then full validation of selected content."""
import threading
from decimal import Decimal

from sqlalchemy import exists, func, select, text, true

from ..config import get_settings
from ..errors import AppError
from ..models import Concept, ConceptDependency, Question, QuestionConcept, McqOption, Rubric, SqlTestDataset
from ..repositories import QuestionRepository
from .practice_generation import template_candidates, type_targets, validated_template
from .practice_selection import Candidate, Catalog, PreparedPlan, complete_batch, difficulty_band, mixed_plan, recovered_plan, disclosure, select_bank_mix
from .question_localization import translation_is_current, upsert_question_translations
from .question_validator import question_problems, fingerprint


def canonical_question(question):
    return {"question_type": question.question_type, "original_locale": question.original_locale,
        "prompt": question.prompt, "explanation": question.explanation, "reference_answer": question.reference_answer,
        "points": str(question.points), "difficulty_level": question.difficulty_level, "source_refs": question.source_refs,
        "concept_ids": [t.concept_id for t in question.concept_tags if t.confirmed],
        "required_features": [t.concept.sql_feature for t in question.concept_tags if t.confirmed and t.is_required],
        "options": [{k: getattr(o, k) for k in ("option_label", "option_text", "is_correct")} for o in question.options],
        "datasets": [{k: getattr(d, k) for k in ("dataset_name", "setup_sql", "expected_result", "is_edge_case")} for d in question.datasets],
        "rubrics": [{k: getattr(r, k) for k in ("level_name", "min_score", "max_score", "criteria")} for r in question.rubrics]}


def content_errors(question, *, bank=True):
    """Bank items need a Vietnamese translation; learner practice items are written
    in the session language and are never served to anyone else."""
    translated = next((t for t in question.translations if t.locale == "vi" and translation_is_current(question, t)), None)
    vi = {k: getattr(translated, k) for k in ("prompt", "explanation", "option_texts", "rubrics")} if translated else None
    errors = question_problems(canonical_question(question), vietnamese=vi)
    if bank and question.original_locale != "vi" and vi is None:
        errors.append("Vietnamese translation required")
    return errors


# Fingerprint of every input of bank_catalog: the validated bank questions and
# their concept tags, each with the transaction id that last wrote it. Any
# insert, update or delete changes it. It costs about 10 ms, while building the
# catalog reads every prompt (about 4.7 MB for 4 045 questions): close to a
# second of database time and 26 MB of memory for each practice start.
_CATALOG_VERSION = text("""
    SELECT md5(string_agg(q.question_id::text || ':' || q.xmin::text || ':' || coalesce(t.tags, ''),
                          ',' ORDER BY q.question_id))
    FROM question q
    LEFT JOIN LATERAL (
        SELECT string_agg(qc.concept_id::text || '/' || qc.xmin::text, ';' ORDER BY qc.concept_id) AS tags
        FROM question_concept qc WHERE qc.question_id = q.question_id
    ) t ON true
    WHERE q.status = 'validated' AND q.source = 'bank'
""")
_catalog_lock = threading.Lock()
_catalog_build_lock = threading.Lock()
_catalog_cache = (None, ())


def _state_questions_runnable():
    """DML/DDL questions are graded on table state, which needs the writable
    sandbox, and a learner can only run them as a multi-statement script."""
    settings = get_settings()
    return bool(settings.sandbox_writable and settings.sandbox_multi_statement)


def runnable_in_sandbox(writable=None):
    """Filter for bank questions this deployment's sandbox can run and grade.

    Without the writable sandbox neither the learner's run nor grading can
    execute a question graded on table state, so it must never be drawn.
    """
    if writable is None:
        writable = _state_questions_runnable()
    if writable:
        return true()
    return ~exists().where(SqlTestDataset.question_id == Question.question_id,
                           SqlTestDataset.expected_result.has_key("tables"))


def bank_catalog(db):
    """Selection metadata of the validated bank, shared while the bank is unchanged."""
    global _catalog_cache
    writable = _state_questions_runnable()
    digest = db.scalar(_CATALOG_VERSION)
    version = None if digest is None else (digest, writable)
    with _catalog_lock:
        cached_version, cached = _catalog_cache
    if version is not None and version == cached_version:
        return list(cached)
    # One build at a time: simultaneous starts after a restart or a bank change
    # wait for it instead of each reading the whole bank at once.
    with _catalog_build_lock:
        with _catalog_lock:
            cached_version, cached = _catalog_cache
        if version is not None and version == cached_version:
            return list(cached)
        candidates = _build_bank_catalog(db, writable=writable)
        with _catalog_lock:
            _catalog_cache = (version, tuple(candidates))
    return candidates


def _build_bank_catalog(db, *, writable=False):
    query = (select(Question.question_id, Question.question_type, Question.difficulty_level,
        Question.family_id, Question.prompt, func.array_agg(QuestionConcept.concept_id))
        .join(QuestionConcept, QuestionConcept.question_id == Question.question_id)
        .where(Question.status == "validated", Question.source == "bank", QuestionConcept.confirmed.is_(True))
        .group_by(Question.question_id).order_by(Question.question_id))
    rows = db.execute(query.where(runnable_in_sandbox(writable)))
    return [Candidate(qid, kind, level, frozenset(ids), family or qid, fingerprint(prompt), qid)
            for qid, kind, level, family, prompt, ids in rows]


def _persist(db, item, learner, origin):
    q = Question(question_type=item["question_type"], prompt=item["prompt"],
        original_locale=item.get("original_locale", "vi"),
        reference_answer=item["reference_answer"], explanation=item["explanation"],
        source_refs=[{"url": url, "version": "18"} for url in item["source_refs"]],
        difficulty_level=item["difficulty_level"], points=Decimal(item["points"]),
        source="ai_generated", status="draft", created_by=learner.account_id,
        ai_review={"purpose": "learner_practice", "origin": origin})
    db.add(q); db.flush()
    db.add_all([QuestionConcept(question_id=q.question_id, concept_id=cid, tag_source="ai", confirmed=True, is_required=False)
                for cid in item["concept_ids"]])
    db.add_all([McqOption(question_id=q.question_id, option_label=chr(65+i), option_text=o["text"], is_correct=o["correct"])
                for i, o in enumerate(item["options"])])
    db.add_all([SqlTestDataset(question_id=q.question_id, **dataset) for dataset in item["_datasets"]])
    db.add_all([Rubric(question_id=q.question_id, **rubric) for rubric in item["rubrics"]])
    db.flush()
    if item.get("_translations"):
        db.expire(q, ["options", "rubrics", "translations"])
        upsert_question_translations(db, q, item["_translations"])
    result = QuestionRepository(db).get_detail(q.question_id)
    if content_errors(result, bank=False):
        raise AppError(500, "generation_integrity", "Không thể lưu câu hỏi hợp lệ. Hãy thử lại.")
    return result


def _typed_plan(db, payload, selected, *, seed):
    """Exact bank-only plan: one band, exact mix, no widening/templates."""
    candidates = bank_catalog(db)
    targets = {kind: value for kind, value in payload.question_mix.model_dump().items() if value}
    band = payload.difficulties[0]
    repo = QuestionRepository(db)
    while True:
        picks = select_bank_mix(candidates, selected, band, targets, seed=seed)
        ids = [pick.candidate.value for pick in picks]
        rows = ({question.question_id: question for question in db.scalars(
                    select(Question).where(Question.question_id.in_(ids)).options(*repo._detail_loads()))}
                if ids else {})
        invalid = {question_id for question_id in ids
                   if question_id not in rows or content_errors(rows[question_id])}
        if invalid:
            candidates = [candidate for candidate in candidates if candidate.identity not in invalid]
            continue
        return rows, picks


def preview_plan(db, learner, payload, *, require_full=True):
    """Read-only plan for the coverage preview; never generates or persists.

    Provider output is deliberately excluded. The preview describes the
    deterministic bank/template plan, so it is stable and cannot trigger an AI
    request. The real start may improve coverage with validated provider items,
    so an AI-source caller can accept a short plan instead of blocking the
    start on a bank/template shortfall.
    """
    concepts = list(db.scalars(select(Concept).order_by(Concept.concept_id)))
    selected = set(payload.concept_ids)
    areas = {c.subject_area for c in concepts if c.concept_id in selected}
    related = {c.concept_id for c in concepts if c.subject_area in areas} - selected
    for edge in db.scalars(select(ConceptDependency)):
        if edge.concept_id in selected:
            related.add(edge.prerequisite_concept_id)
        if edge.prerequisite_concept_id in selected:
            related.add(edge.concept_id)
    candidates = bank_catalog(db)
    seed = f"{learner.account_id}:{payload.request_id}"
    if payload.question_mix is not None:
        _, picks = _typed_plan(db, payload, selected, seed=seed)
        return [concept for concept in concepts if concept.concept_id in selected], picks
    templates_added = False
    repo = QuestionRepository(db)
    while True:
        plan = Catalog(candidates).prepare(selected, payload.difficulties, related=related, seed=seed)
        picks = recovered_plan(plan, (), payload.question_count, selected, payload.difficulties).take(payload.question_count)
        ids = [pick.candidate.value for pick in picks if pick.candidate.origin == "bank"]
        rows = ({question.question_id: question for question in db.scalars(
                    select(Question).where(Question.question_id.in_(ids)).options(*repo._detail_loads()))}
                if ids else {})
        invalid = {question_id for question_id in ids
                   if question_id not in rows or content_errors(rows[question_id])}
        if invalid:
            candidates = [candidate for candidate in candidates if candidate.identity not in invalid]
            continue
        if len(picks) == payload.question_count:
            return [concept for concept in concepts if concept.concept_id in selected], picks
        if not templates_added:
            candidates.extend(template_candidates(concepts))
            templates_added = True
            continue
        if not require_full:
            return [concept for concept in concepts if concept.concept_id in selected], picks
        raise AppError(422, "insufficient_question_pool",
                       "The approved bank cannot produce a valid practice test of the requested length.")


def assemble(db, learner, payload, generated=()):
    concepts = list(db.scalars(select(Concept).order_by(Concept.concept_id)))
    selected = set(payload.concept_ids)
    areas = {c.subject_area for c in concepts if c.concept_id in selected}
    related = {c.concept_id for c in concepts if c.subject_area in areas} - selected
    for edge in db.scalars(select(ConceptDependency)):
        if edge.concept_id in selected:
            related.add(edge.prerequisite_concept_id)
        if edge.prerequisite_concept_id in selected:
            related.add(edge.concept_id)
    seed = f"{learner.account_id}:{payload.request_id}"
    if payload.question_mix is not None:
        rows, picks = _typed_plan(db, payload, selected, seed=seed)
        questions = [rows[pick.candidate.value] for pick in picks]
        assert len(questions) == payload.question_count
        assert len({q.question_id for q in questions}) == payload.question_count
        return questions, picks, None
    preferred = [Candidate(f"ai:{i}", item["question_type"], item["difficulty_level"], frozenset(item["concept_ids"]),
        f"ai:{i}", fingerprint(item["prompt"]), item, "ai") for i, item in enumerate(generated)]
    candidates = [] if complete_batch(preferred, payload.question_count, selected, payload.difficulties) else bank_catalog(db)
    templates_added = False
    repo = QuestionRepository(db)
    targets = type_targets(payload.question_count)
    while True:
        if complete_batch(preferred, payload.question_count, selected, payload.difficulties):
            bank_plan = PreparedPlan(())
        elif payload.source == "ai" and preferred:
            bank_plan = mixed_plan(Catalog(candidates), selected, payload.difficulties, preferred, targets,
                                   related=related, seed=seed)
        else:
            bank_plan = Catalog(candidates).prepare(selected, payload.difficulties, related=related,
                                                    seed=seed, preferred=preferred)
        picks = recovered_plan(bank_plan, preferred, payload.question_count, selected, payload.difficulties).take(payload.question_count)
        ids = [p.candidate.value for p in picks if p.candidate.origin == "bank"]
        rows = {q.question_id: q for q in db.scalars(select(Question).where(Question.question_id.in_(ids)).options(*repo._detail_loads()))}
        invalid = {qid for qid in ids if qid not in rows or content_errors(rows[qid])}
        if invalid:
            candidates = [c for c in candidates if c.identity not in invalid]
            continue
        if len(picks) == payload.question_count:
            break
        if not templates_added:
            candidates.extend(template_candidates(concepts))
            templates_added = True
            continue
        raise AppError(500, "bank_capacity_error", "Ngân hàng chưa khởi tạo đầy đủ. Quản trị viên cần chạy lại bước khởi tạo ngân hàng.")
    questions = [rows[p.candidate.value] if p.candidate.origin == "bank" else
                 _persist(db, validated_template(p.candidate.value, concepts) if p.candidate.origin == "template" else p.candidate.value,
                          learner, p.candidate.origin) for p in picks]
    assert len(questions) == payload.question_count
    assert len({q.question_id for q in questions}) == payload.question_count
    return questions, picks, disclosure(picks, source=payload.source)


def available_concept_ids(db, payload, *, covered_ids=()):
    """Selected concepts with >= 1 eligible question under the requested config."""
    selected = set(payload.concept_ids)
    if not selected:
        return set()
    candidates = bank_catalog(db)
    allowed_bands = set(payload.difficulties)
    if payload.question_mix is not None:
        targets = {kind for kind, count in payload.question_mix.model_dump().items() if count}
        allowed_bands = {payload.difficulties[0]}
    else:
        targets = None
    available = {
        cid
        for candidate in candidates
        if (targets is None or candidate.kind in targets)
        and difficulty_band(candidate.level) in allowed_bands
        for cid in (candidate.concepts & selected)
    }
    return available | (set(covered_ids) & selected)


def available_concept_ids_for_snapshot(db, snapshot):
    """Eligible bank concepts for a stored session snapshot's selection rules."""
    if not isinstance(snapshot, dict):
        return set()
    selection = snapshot.get("selection") or {}
    selected = set(snapshot.get("selected_concept_ids") or selection.get("concept_ids") or ())
    if not selected:
        return set()
    difficulties = selection.get("difficulties") or [
        part.strip() for part in str(snapshot.get("difficulty") or "").split(",") if part.strip()
    ]
    allowed_bands = set(difficulties) or {"EASY", "MEDIUM", "HARD"}
    mix = snapshot.get("question_mix") or selection.get("question_mix")
    if isinstance(mix, dict):
        targets = {kind for kind, count in mix.items() if count}
        if difficulties:
            allowed_bands = {difficulties[0]}
    else:
        targets = None
    candidates = bank_catalog(db)
    return {
        cid
        for candidate in candidates
        if (targets is None or candidate.kind in targets)
        and difficulty_band(candidate.level) in allowed_bands
        for cid in (candidate.concepts & selected)
    }
