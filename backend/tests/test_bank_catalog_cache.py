"""The practice bank catalog is shared until any of its inputs changes."""
from sqlalchemy import update

from app.models import Question, QuestionConcept
from app.services import practice_bank
from test_adaptive_engine import _concept, _make_account, _mcq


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
    monkeypatch.setattr(practice_bank, "_build_bank_catalog", lambda db: builds.append(1) or original(db))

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
