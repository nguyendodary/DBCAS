"""The practice bank catalog is shared until any of its inputs changes."""
from sqlalchemy import update

from app.config import get_settings
from app.models import Question, QuestionConcept, SqlTestDataset
from app.services import practice_bank
from test_adaptive_engine import _assessment, _concept, _make_account, _mcq, _sql


def _ids(db):
    return sorted(candidate.identity for candidate in practice_bank.bank_catalog(db))


def test_catalog_is_reused_and_follows_every_bank_change(db_session, monkeypatch):
    admin = _make_account(db_session, "catalog-admin@test.dev", "Administrator")
    select_c, where_c = _concept(db_session, "SQL-SELECT"), _concept(db_session, "SQL-WHERE")
    first = _mcq(db_session, select_c, admin=admin, prompt="First catalog question?")
    second = _mcq(db_session, where_c, admin=admin, prompt="Second catalog question?")
    draft = _mcq(db_session, select_c, admin=admin, status="draft", prompt="Draft catalog question?")
    db_session.commit()

    builds = []
    original = practice_bank._build_bank_catalog
    monkeypatch.setattr(practice_bank, "_build_bank_catalog", lambda db, **kw: builds.append(1) or original(db, **kw))

    assert _ids(db_session) == sorted([first.question_id, second.question_id])
    assert _ids(db_session) == sorted([first.question_id, second.question_id])
    assert len(builds) == 1

    # A callers' list may be extended (template fallback) without touching the cache.
    practice_bank.bank_catalog(db_session).append("template")
    assert "template" not in practice_bank.bank_catalog(db_session)
    assert len(builds) == 1

    db_session.execute(update(Question).where(Question.question_id == draft.question_id).values(status="validated"))
    db_session.commit()
    assert draft.question_id in _ids(db_session)

    db_session.execute(update(Question).where(Question.question_id == first.question_id).values(status="retired"))
    db_session.commit()
    assert first.question_id not in _ids(db_session)

    db_session.execute(update(QuestionConcept).where(QuestionConcept.question_id == second.question_id)
                       .values(confirmed=False, review_status="pending"))
    db_session.commit()
    assert second.question_id not in _ids(db_session)

    db_session.execute(update(QuestionConcept).where(QuestionConcept.question_id == second.question_id)
                       .values(confirmed=True, review_status="confirmed", concept_id=select_c.concept_id))
    db_session.commit()
    entry = next(c for c in practice_bank.bank_catalog(db_session) if c.identity == second.question_id)
    assert entry.concepts == frozenset({select_c.concept_id})

    db_session.execute(update(Question).where(Question.question_id == second.question_id)
                       .values(prompt="Edited catalog question?"))
    db_session.commit()
    entry = next(c for c in practice_bank.bank_catalog(db_session) if c.identity == second.question_id)
    assert entry.signature == "edited catalog question?"
    assert len(builds) == 6


def test_state_graded_questions_need_the_writable_sandbox(db_session, monkeypatch):
    admin = _make_account(db_session, "catalog-dml@test.dev", "Administrator")
    concept = _concept(db_session, "SQL-DML")
    select_q = _sql(db_session, concept, admin=admin)
    dml_q = _sql(db_session, concept, admin=admin)
    dml_q.reference_answer = "UPDATE t SET id = 2;"
    for dataset in db_session.query(SqlTestDataset).filter_by(question_id=dml_q.question_id):
        dataset.expected_result = {"tables": [{"table": "t", "columns": ["id"], "rows": [[2]]}]}
    db_session.commit()

    # The default sandbox runs one read-only SELECT: the DML question can be
    # neither run nor graded, so it is never drawn.
    assert _ids(db_session) == [select_q.question_id]

    writable = get_settings().model_copy(update={"sandbox_writable": True, "sandbox_multi_statement": True})
    monkeypatch.setattr(practice_bank, "get_settings", lambda: writable)
    assert _ids(db_session) == sorted([select_q.question_id, dml_q.question_id])


def test_assessments_draw_state_graded_questions_only_with_the_writable_sandbox(db_session, monkeypatch):
    from app.repositories import AssessmentRepository

    admin = _make_account(db_session, "eligible-dml@test.dev", "Administrator")
    concept = _concept(db_session, "SQL-DML-ASSESS")
    select_q = _sql(db_session, concept, admin=admin)
    dml_q = _sql(db_session, concept, admin=admin)
    for dataset in db_session.query(SqlTestDataset).filter_by(question_id=dml_q.question_id):
        dataset.expected_result = {"tables": [{"table": "t", "columns": ["id"], "rows": [[2]]}]}
    assessment = _assessment(db_session, admin, [concept], complete=False)
    db_session.commit()
    repo = AssessmentRepository(db_session)

    def eligible():
        return sorted(q.question_id for q in repo.eligible_questions(assessment, set()))

    assert eligible() == [select_q.question_id]
    writable = get_settings().model_copy(update={"sandbox_writable": True, "sandbox_multi_statement": True})
    monkeypatch.setattr(practice_bank, "get_settings", lambda: writable)
    assert eligible() == sorted([select_q.question_id, dml_q.question_id])
