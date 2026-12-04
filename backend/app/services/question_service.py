"""Question bank management — UC07 / Admin story 5.

The bank holds only administrator-curated items across the three formats.
Content rules enforced here:

* mcq   — at least 2 options, exactly one correct
* sql   — at least two valid datasets, including an edge case, and a
          reference query verified against every dataset
* essay — the four canonical, complete non-overlapping rubric levels
* all   — at least one confirmed concept tag to be serveable, otherwise
          the adaptive engine cannot place it and competency evidence
          would never attach to a concept

Editing a validated item demotes it back to ``draft`` — a changed answer
key or rubric must be re-validated before it can be served again.
AI-pending tags (tag_source='ai', confirmed=false) belong to the UC08
review flow. Generic content edits preserve their decisions; only explicit
review actions can approve them.
"""

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..errors import AppError
from ..models import (
    Account,
    Question,
)
from ..repositories import CurriculumRepository, QuestionRepository
from ..schemas import (
    McqOptionResult,
    QuestionConceptTag,
    QuestionDetail,
    QuestionListItem,
    QuestionUpsertRequest,
    RubricResult,
    SqlDatasetResult,
)
from .question_localization import translation_is_current, upsert_question_translations


def _tags(question: Question) -> list[QuestionConceptTag]:
    return [
        QuestionConceptTag(
            concept_id=tag.concept_id,
            concept_code=tag.concept.concept_code,
            concept_name=tag.concept.concept_name,
            tag_source=tag.tag_source,
            is_required=tag.is_required,
            confirmed=tag.confirmed,
            review_status=tag.review_status,
        )
        for tag in sorted(question.concept_tags, key=lambda t: t.concept_id)
    ]


def _to_list_item(q: Question) -> QuestionListItem:
    current_translations = [t for t in q.translations if translation_is_current(q, t)]
    current_locales = sorted(t.locale for t in current_translations)
    return QuestionListItem(
        question_id=q.question_id,
        question_type=q.question_type,
        prompt=q.prompt,
        original_locale=q.original_locale,
        localized_prompts={t.locale: t.prompt for t in current_translations},
        difficulty_level=q.difficulty_level,
        points=q.points,
        status=q.status,
        source=q.source,
        updated_at=q.updated_at,
        concepts=_tags(q),
        ai_review=q.ai_review,
        family_id=q.family_id,
        version_no=q.version_no,
        tags=list(q.tags or []),
        source_refs=list(q.source_refs or []),
        translation_locales=current_locales,
        missing_locales=[locale for locale in ("en", "vi") if locale != q.original_locale and locale not in current_locales],
        legacy_rubric=q.status == "retired" and q.question_type == "essay" and len(q.rubrics) == 3,
    )


def _to_detail(repo: QuestionRepository, q: Question) -> QuestionDetail:
    return QuestionDetail(
        **_to_list_item(q).model_dump(),
        reference_answer=q.reference_answer,
        explanation=q.explanation,
        options=[
            McqOptionResult(
                option_id=o.option_id,
                option_label=o.option_label,
                option_text=o.option_text,
                is_correct=o.is_correct,
            )
            for o in sorted(q.options, key=lambda o: o.option_id)
        ],
        datasets=[
            SqlDatasetResult(
                dataset_id=d.dataset_id,
                dataset_name=d.dataset_name,
                setup_sql=d.setup_sql,
                expected_result=d.expected_result,
                is_edge_case=d.is_edge_case,
            )
            for d in repo.datasets_for(q.question_id)
        ],
        rubrics=[
            RubricResult(
                rubric_id=r.rubric_id,
                level_name=r.level_name,
                min_score=r.min_score,
                max_score=r.max_score,
                criteria=r.criteria,
            )
            for r in repo.rubrics_for(q.question_id)
        ],
        translations=[
            {
                "locale": item.locale,
                "prompt": item.prompt,
                "explanation": item.explanation,
                "option_texts": item.option_texts or {},
                "rubrics": item.rubrics or {},
                "current": translation_is_current(q, item),
            }
            for item in sorted(q.translations, key=lambda item: item.locale)
        ],
    )


def _require_question(repo: QuestionRepository, question_id: int) -> Question:
    q = repo.get_detail(question_id)
    if q is None:
        raise AppError(404, "question_not_found", "Question not found")
    return q


def _check_type_payload(payload: QuestionUpsertRequest) -> None:
    """422 on child collections that don't fit the question type."""
    qt = payload.question_type
    problems: list[str] = []
    if qt != "mcq" and payload.options:
        problems.append("options are only allowed for mcq questions")
    if qt != "sql" and payload.datasets:
        problems.append("datasets are only allowed for sql questions")
    if qt != "essay" and payload.rubrics:
        problems.append("rubrics are only allowed for essay questions")
    if qt == "mcq":
        if len(payload.options) >= 1 and len(payload.options) < 2:
            problems.append("mcq questions need at least 2 options")
        option_labels = [option.option_label.strip() for option in payload.options]
        if any(not label for label in option_labels) or len(option_labels) != len(set(option_labels)):
            problems.append("mcq questions need unique, nonempty option labels")
        correct = sum(1 for o in payload.options if o.is_correct)
        if len(payload.options) >= 2 and correct != 1:
            problems.append("mcq questions need exactly one correct option")
    if qt == "sql" and payload.datasets:
        for i, ds in enumerate(payload.datasets):
            er = ds.expected_result
            if not isinstance(er, dict) or "rows" not in er:
                problems.append(
                    f"datasets[{i}].expected_result must contain 'rows'"
                )
    if problems:
        raise AppError(422, "invalid_question_payload", "; ".join(problems))


def _check_concepts(
    db: Session, payload: QuestionUpsertRequest
) -> set[int]:
    ids = set(payload.concept_ids)
    if len(ids) != len(payload.concept_ids):
        raise AppError(422, "duplicate_concept_ids", "Concept ids must be unique")
    required = set(payload.required_concept_ids)
    if not required.issubset(ids):
        raise AppError(
            422,
            "required_not_tagged",
            "required_concept_ids must be a subset of concept_ids",
        )
    found = {c.concept_id for c in CurriculumRepository(db).get_concepts(ids)}
    missing = ids - found
    if missing:
        raise AppError(
            404,
            "concept_not_found",
            "Unknown concept ids",
            details=[{"concept_id": i} for i in sorted(missing)],
        )
    return required


def _apply_children(
    repo: QuestionRepository,
    db: Session,
    question: Question,
    payload: QuestionUpsertRequest,
) -> None:
    """Replace the type-specific children + admin tag set from the payload."""
    repo.replace_options(question, payload.options)
    repo.replace_datasets(question, payload.datasets)
    repo.replace_rubrics(question, payload.rubrics)

    required = _check_concepts(db, payload)
    keep = set(payload.concept_ids)
    existing = {t.concept_id: t for t in repo.tags_for(question.question_id)}
    for concept_id in sorted(keep):
        tag = existing.get(concept_id)
        if tag and tag.tag_source == "ai" and not tag.confirmed:
            continue
        repo.upsert_tag(
            question.question_id,
            concept_id,
            source="admin",
            confirmed=True,
            is_required=concept_id in required,
        )
    for tag in repo.tags_for(question.question_id):
        if tag.concept_id in keep:
            continue
        if tag.tag_source == "admin":
            repo.delete_tag(tag)
        elif tag.confirmed:
            tag.confirmed = False
            tag.review_status = "rejected"
    repo.db.flush()


def search_questions(
    db: Session,
    *,
    concept_id: Optional[int] = None,
    question_type: Optional[str] = None,
    difficulty: Optional[int] = None,
    status: Optional[str] = None,
    q: Optional[str] = None,
    tag: Optional[str] = None,
    clo_id: Optional[int] = None,
    topic: Optional[str] = None,
    limit: Optional[int] = None,
    offset: int = 0,
) -> list[QuestionListItem]:
    return search_questions_page(
        db, concept_id=concept_id, question_type=question_type, difficulty=difficulty,
        status=status, q=q, tag=tag, clo_id=clo_id, topic=topic, limit=limit, offset=offset,
    )[0]


def search_questions_page(
    db: Session,
    *,
    concept_id: Optional[int] = None,
    question_type: Optional[str] = None,
    difficulty: Optional[int] = None,
    status: Optional[str] = None,
    q: Optional[str] = None,
    tag: Optional[str] = None,
    clo_id: Optional[int] = None,
    topic: Optional[str] = None,
    limit: Optional[int] = None,
    offset: int = 0,
) -> tuple[list[QuestionListItem], int]:
    """One page of the bank plus the total number of matches."""
    repo = QuestionRepository(db)
    filters = dict(
        concept_id=concept_id, question_type=question_type, difficulty=difficulty,
        status="retired" if status == "rejected" else status, q=None, tag=tag,
        clo_id=clo_id, topic=topic,
    )
    if not q:
        ids = repo.search_ids(**filters)
        page = ids[offset:offset + limit if limit is not None else None]
        return [_to_list_item(item) for item in repo.list_items(page)], len(ids)
    items = [
        _to_list_item(item)
        for item in repo.search(
            concept_id=concept_id,
            question_type=question_type,
            difficulty=difficulty,
            status="retired" if status == "rejected" else status,
            q=None,
            tag=tag,
            clo_id=clo_id,
            topic=topic,
        )
    ]
    if q and items:
        matches = repo.matching_prompt_ids(
            q, [item.question_id for item in items],
            [(item.question_id, locale) for item in items for locale in item.translation_locales],
        )
        items = [item for item in items if item.question_id in matches]
    return items[offset:offset + limit if limit is not None else None], len(items)


def get_question(db: Session, question_id: int) -> QuestionDetail:
    repo = QuestionRepository(db)
    return _to_detail(repo, _require_question(repo, question_id))


def create_question(
    db: Session, payload: QuestionUpsertRequest, admin: Account
) -> QuestionDetail:
    _check_type_payload(payload)
    repo = QuestionRepository(db)
    try:
        question = repo.create(
            question_type=payload.question_type,
            prompt=payload.prompt,
            original_locale=payload.original_locale,
            reference_answer=payload.reference_answer,
            explanation=payload.explanation,
            tags=list(payload.tags),
            source_refs=[ref.model_dump() for ref in payload.source_refs],
            difficulty_level=payload.difficulty_level,
            points=payload.points,
            source="bank",
            status="draft",
            created_by=admin.account_id,
        )
        _apply_children(repo, db, question, payload)
        upsert_question_translations(db, question, payload.translations)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise AppError(422, "invalid_question", "Question violates a constraint")
    # expire_on_commit=False — refresh so the detail reflects the new rows
    db.expire(question)
    return _to_detail(repo, repo.get_detail(question.question_id))


def replace_question(
    db: Session, question_id: int, payload: QuestionUpsertRequest
) -> QuestionDetail:
    from ..repositories import SecurityRepository
    SecurityRepository(db).lock("question-bank-publication")
    repo = QuestionRepository(db)
    repo.lock_question(question_id)
    question = _require_question(repo, question_id)
    _check_type_payload(payload)
    if "original_locale" in payload.model_fields_set and payload.original_locale != question.original_locale:
        raise AppError(422, "invalid_question_translation", "The original language cannot be relabeled; create a new question instead")
    try:
        refs = repo.reference_counts(question_id)
        if refs.get("attempt", 0) or refs.get("session_question_plan", 0) or refs.get("adaptive_inventory", 0):
            question = repo.clone_for_edit(question)
        question.question_type = payload.question_type
        question.prompt = payload.prompt
        question.reference_answer = payload.reference_answer
        question.explanation = payload.explanation
        # Metadata has omission-safe update semantics even on this PUT route.
        # Explicit [] clears it; create defaults must not erase existing data.
        if "tags" in payload.model_fields_set:
            question.tags = list(payload.tags)
        if "source_refs" in payload.model_fields_set:
            question.source_refs = [ref.model_dump() for ref in payload.source_refs]
        question.difficulty_level = payload.difficulty_level
        question.points = payload.points
        question.updated_at = datetime.now(timezone.utc)
        if question.status == "validated":
            question.status = "draft"  # content changed — must re-validate
        _apply_children(repo, db, question, payload)
        upsert_question_translations(db, question, payload.translations)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise AppError(422, "invalid_question", "Question violates a constraint")
    db.expire(question)
    return _to_detail(repo, repo.get_detail(question.question_id))


def _validation_missing(repo: QuestionRepository, q: Question) -> list[str]:
    """What stops this item from being served (the 'validated' checklist)."""
    missing: list[str] = []
    if not q.prompt or not q.prompt.strip():
        missing.append("non-empty question content")
    if not any(t.confirmed for t in q.concept_tags):
        missing.append("at least one confirmed concept tag")
    if q.question_type == "mcq":
        if len(q.options) < 2:
            missing.append("at least 2 options")
        elif sum(1 for o in q.options if o.is_correct) != 1:
            missing.append("exactly one correct option")
        if any(not o.option_text or not o.option_text.strip() for o in q.options):
            missing.append("non-empty option text")
        # Case is meaningful in SQL identifiers and string literals. Only
        # identical displayed choices are unambiguously duplicate answers.
        texts = [(o.option_text or "").strip() for o in q.options]
        if len(set(texts)) != len(texts):
            missing.append("distinct answer options for human review")
    elif q.question_type == "sql":
        from .bank_validation import sql_fixture_problems
        missing.extend(sql_fixture_problems(q.datasets, q.reference_answer,
            [t.concept.sql_feature for t in q.concept_tags if t.confirmed and t.is_required]))
    elif q.question_type == "essay":
        from .rubric_validation import rubric_problems
        missing.extend(rubric_problems(q.rubrics, q.points))
    return missing


def set_question_status(
    db: Session, question_id: int, status: str, runner=None
) -> QuestionDetail:
    from ..repositories import SecurityRepository
    SecurityRepository(db).lock("question-bank-publication")
    repo = QuestionRepository(db)
    repo.lock_question(question_id)
    question = _require_question(repo, question_id)
    if status == "validated":
        missing = _validation_missing(repo, question)
        if not missing:
            from .practice_bank import canonical_question
            from .question_validator import question_problems
            missing.extend(question_problems(canonical_question(question)))
        if not missing and question.question_type == "sql":
            from .question_validator import execute_fixtures
            from .sandbox_runner import build_sandbox_runner
            from ..config import get_settings
            runner = runner or build_sandbox_runner(get_settings())
            missing.extend(execute_fixtures(runner, repo.datasets_for(question_id), question.reference_answer))
        if missing:
            raise AppError(
                422,
                "question_incomplete",
                "Question cannot be validated yet",
                details=[{"missing": m} for m in missing],
            )
    question.status = status
    question.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.expire(question)
    return _to_detail(repo, repo.get_detail(question_id))


def delete_question(db: Session, question_id: int) -> None:
    from ..repositories import SecurityRepository
    SecurityRepository(db).lock("question-bank-publication")
    repo = QuestionRepository(db)
    repo.lock_question(question_id)
    question = _require_question(repo, question_id)
    from sqlalchemy import select
    from ..models import AssessmentQuestion
    if db.scalar(select(AssessmentQuestion.question_id).where(AssessmentQuestion.question_id == question_id).limit(1)):
        raise AppError(409, "question_in_use", "Question is attached to an assessment pool")
    refs = {k: v for k, v in repo.reference_counts(question_id).items() if v}
    if refs:
        raise AppError(
            409,
            "question_in_use",
            "Question is referenced by session history and cannot be deleted",
            details=[{"table": t, "references": n} for t, n in sorted(refs.items())],
        )
    # Bulk deletes — removing children through loaded ORM collections would
    # trip SQLAlchemy's dependency sync on the composite PKs.
    repo.delete_with_children(question)
    db.commit()
