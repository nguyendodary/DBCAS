"""Regressions for bank coverage semantics, concept spread, AI evaluation sync, and localization."""
from datetime import datetime, timezone
from decimal import Decimal
import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.models import (
    AssessmentSession,
    Attempt,
    CloConcept,
    Concept,
    CourseLearningOutcome,
    EvaluationRecord,
    McqOption,
    Question,
    QuestionConcept,
    Rubric,
    SqlTestDataset,
)
from app.services import evaluation_service as evaluations, grading_review
from app.services.evaluation_pipeline import evaluate, prompt_view, rule_evaluation
from app.services.practice_selection import Candidate, select_bank_mix
from app.services.prompt_builder import build_prompt, digest
from app.services.taxonomy_localization import (
    CLO_TITLE_VI,
    CONCEPT_NAME_VI,
    SUBJECT_AREA_VI,
    localize_clo_title,
    localize_concept_name,
    localize_subject_area,
)
from test_adaptive_engine import _make_account
from test_supervisor_requirements import headers


def _seed_concept(db, code, name, subject_area="SQL Querying"):
    concept = Concept(
        concept_code=code,
        concept_name=name,
        subject_area=subject_area,
        difficulty_level=2,
    )
    db.add(concept)
    db.flush()
    return concept


def _seed_bank_question(db, admin, concept, kind, tag, *, diff=1, points="1.00"):
    q = Question(
        question_type=kind,
        original_locale="vi",
        prompt=f"[{tag}] Câu hỏi về {concept.concept_name} ({kind}) kiểm tra hiểu biết SQL với bảng dữ liệu thực tế.",
        reference_answer="SELECT id FROM t ORDER BY id;" if kind == "sql" else "Khóa chính xác định duy nhất mỗi bản ghi trong bảng.",
        explanation="Giải thích ngắn gọn và rõ ràng cho đáp án đúng của câu hỏi này.",
        source_refs=[{"url": "https://www.postgresql.org/docs/18/arrays.html", "version": "18", "retrieved": "2026-11-04", "title": "PostgreSQL 18.6: arrays"}],
        difficulty_level=diff,
        points=Decimal(points),
        source="bank",
        status="validated",
        created_by=admin.account_id,
    )
    db.add(q)
    db.flush()
    db.add(
        QuestionConcept(
            question_id=q.question_id,
            concept_id=concept.concept_id,
            confirmed=True,
            tag_source="admin",
        )
    )
    if kind == "mcq":
        db.add_all([
            McqOption(question_id=q.question_id, option_label="A", option_text="Đáp án đúng nhất cho câu hỏi", is_correct=True),
            McqOption(question_id=q.question_id, option_label="B", option_text="Đáp án sai thứ nhất", is_correct=False),
            McqOption(question_id=q.question_id, option_label="C", option_text="Đáp án sai thứ hai", is_correct=False),
            McqOption(question_id=q.question_id, option_label="D", option_text="Đáp án sai thứ ba", is_correct=False),
        ])
    elif kind == "sql":
        db.add_all([
            SqlTestDataset(
                question_id=q.question_id,
                dataset_name="base",
                setup_sql="CREATE TABLE t (id INT); INSERT INTO t VALUES (1), (2);",
                expected_result={"rows": [[1], [2]], "columns": ["id"]},
                is_edge_case=False,
            ),
            SqlTestDataset(
                question_id=q.question_id,
                dataset_name="edge",
                setup_sql="CREATE TABLE t (id INT); INSERT INTO t VALUES (9);",
                expected_result={"rows": [[9]], "columns": ["id"]},
                is_edge_case=True,
            ),
        ])
    elif kind == "essay":
        max_pts = Decimal(points)
        quarter = (max_pts / Decimal(4)).quantize(Decimal("0.01"))
        db.add_all([
            Rubric(question_id=q.question_id, level_name="Incomplete", min_score=Decimal("0.00"), max_score=quarter, criteria="Chưa đúng trọng tâm."),
            Rubric(question_id=q.question_id, level_name="Partial", min_score=quarter + Decimal("0.01"), max_score=quarter * 2, criteria="Nêu được ý cơ bản."),
            Rubric(question_id=q.question_id, level_name="Mostly Complete", min_score=quarter * 2 + Decimal("0.01"), max_score=quarter * 3, criteria="Đúng phần lớn yêu cầu."),
            Rubric(question_id=q.question_id, level_name="Complete", min_score=quarter * 3 + Decimal("0.01"), max_score=max_pts, criteria="Đầy đủ, chính xác và có lập luận."),
        ])
    db.flush()
    return q


def test_select_bank_mix_maximizes_cross_type_concept_coverage_and_is_deterministic():
    selected = set(range(1, 21))
    candidates = []
    ident = 1
    for cid in range(1, 21):
        for kind in ("mcq", "sql", "essay"):
            candidates.append(
                Candidate(
                    identity=ident,
                    kind=kind,
                    level=1,
                    concepts=frozenset({cid}),
                    family=ident,
                    signature=f"{kind}-{cid}-{ident}",
                    value=ident,
                )
            )
            ident += 1
        # Extra duplicate MCQs on concept 1 to confirm duplicates are skipped
        # while uncovered concepts remain available.
        if cid == 1:
            for extra in range(5):
                candidates.append(
                    Candidate(
                        identity=ident,
                        kind="mcq",
                        level=1,
                        concepts=frozenset({1}),
                        family=ident,
                        signature=f"mcq-dup-{extra}",
                        value=ident,
                    )
                )
                ident += 1

    mix = {"mcq": 5, "sql": 1, "essay": 1}
    picks_a = select_bank_mix(candidates, selected, "EASY", mix, seed="spread-seed-1")
    picks_b = select_bank_mix(candidates, selected, "EASY", mix, seed="spread-seed-1")
    assert [p.candidate.identity for p in picks_a] == [p.candidate.identity for p in picks_b]
    assert len(picks_a) == 7
    covered = [cid for pick in picks_a for cid in (pick.candidate.concepts & selected)]
    # Cross-type tracking: all 7 picks cover 7 distinct concepts across mcq+sql+essay.
    assert len(set(covered)) == 7

    # Fallback when fewer distinct concepts exist than requested questions.
    two_concepts = {1, 2}
    small_pool = [
        Candidate(i, "mcq", 1, frozenset({1 if i <= 4 else 2}), i, f"small-{i}", i)
        for i in range(1, 7)
    ]
    small_picks = select_bank_mix(small_pool, two_concepts, "EASY", {"mcq": 5}, seed="small-fallback")
    assert len(small_picks) == 5
    cids = [next(iter(p.candidate.concepts)) for p in small_picks]
    assert set(cids) == {1, 2}


def test_essay_answers_within_limit_are_not_truncated_in_evaluation_data(monkeypatch):
    long_essay = "PostgreSQL MVCC preserves transaction isolation. " * 250  # ~12,250 chars (< 30,000)
    assert len(long_essay) > 2400 and len(long_essay) < 30000
    session = SimpleNamespace(
        session_id=77,
        status="completed",
        release_status="published",
        started_at=datetime.now(timezone.utc),
        locale="en",
    )
    attempt = SimpleNamespace(
        attempt_id=701,
        submitted_at=session.started_at,
        question_snapshot={},
        score=Decimal("5.00"),
        essay_answer=long_essay,
        sql_answer=None,
        review_revision=0,
    )
    question = SimpleNamespace(
        question_id=91,
        question_type="essay",
        points=Decimal("5.00"),
        concept_tags=[],
        prompt="Explain MVCC in PostgreSQL.",
        reference_answer="MVCC stores row versions so readers do not block writers.",
        options=[],
        difficulty_level=2,
        rubrics=[],
    )
    monkeypatch.setattr(
        evaluations,
        "AssessmentRepository",
        lambda _: SimpleNamespace(sessions_for_learner=lambda _: [session], session_attempts=lambda _: [attempt]),
    )
    monkeypatch.setattr(evaluations, "question_view", lambda *_: question)
    data, _ = evaluations.data_for(None, 1, 77, locale="en")
    assert data["items"][0]["answer"] == long_essay
    assert len(data["items"][0]["answer"]) == len(long_essay)


def test_seven_question_prompt_view_distinguishes_total_from_autograded_and_syncs_system_locale():
    data = {
        "version": "two-ai-v4",
        "mode": "attempt",
        "locale": "en",
        "attempt_count": 1,
        "score": {"earned": "6.00", "possible": "11.00", "percentage": 54.55},
        "history": [{"session_id": 32, "ordinal": 1, "date": "2026-12-15T00:00:00+00:00",
                     "earned": "6.00", "possible": "11.00", "percentage": 54.55}],
        "dimensions": {
            "topic": [{"label": "PostgreSQL Querying", "earned": "6.00", "possible": "11.00", "percentage": 54.55}],
        },
        "items": [
            {"attempt_id": i, "question_id": 100 + i, "type": "sql" if i == 6 else "mcq",
             "points": "1.00", "score": "1.00", "answer": "A",
             "clo": ["BENCH-SQL"], "topics": ["PostgreSQL Querying"], "difficulty": "Easy"}
            for i in range(1, 7)
        ] + [
            {"attempt_id": 7, "question_id": 107, "type": "essay", "points": "5.00", "score": None,
             "answer": "WAL logs every change before data pages are flushed.",
             "reference_answer": "WAL ensures durability and crash recovery.",
             "clo": ["PGX-ADMIN"], "topics": ["PostgreSQL Administration"], "difficulty": "Easy"}
        ],
    }
    view = prompt_view(data)
    assert view["question_count"] == 7
    assert view["auto_graded_count"] == 6
    assert view["essay_count"] == 1
    assert view["ungraded_essays"]["count"] == 1
    assert view["ungraded_essays"]["total_questions"] == 7
    assert "7 questions total" in view["ungraded_essays"]["note"]

    built_en = build_prompt(view, locale="en")
    assert "tiếng Anh (English)" in built_en.prompt
    assert "items" in built_en.prompt

    seen_messages = []

    class CaptureLLM:
        def is_configured(self):
            return True

        def generate_structured(self, task_type, messages, **kwargs):
            seen_messages.append(messages)
            return rule_evaluation(data, locale="en")

    result = evaluate(data, CaptureLLM(), locale="en")
    assert not result["evaluator_fallback"]
    assert "strictly in English" in seen_messages[0][0].content


def test_taxonomy_localization_preserves_sql_keywords_and_translates_concepts_and_clos():
    required_concepts = {
        "DB-ER": ("ER modeling", "Mô hình hóa thực thể - liên kết (ER)"),
        "DB-NORM": ("Normalization", "Chuẩn hóa cơ sở dữ liệu"),
        "SQL-SELECT": ("SELECT", "SELECT"),
        "SQL-JOIN": ("JOIN", "JOIN"),
        "SQL-WHERE": ("WHERE", "WHERE"),
        "SQL-GROUP": ("GROUP BY", "GROUP BY"),
        "SQL-HAVING": ("HAVING", "HAVING"),
        "PG-WAL": ("Write-ahead log", "WAL"),
        "PG-MVCC": ("MVCC model", "MVCC"),
        "PG-EXPLAIN": ("EXPLAIN and query plans", "EXPLAIN"),
    }
    for code, (en_name, expected_token) in required_concepts.items():
        vi = localize_concept_name(code, en_name, "vi")
        assert expected_token in vi
        assert localize_concept_name(code, en_name, "en") == en_name

    for area in (
        "PostgreSQL Administration",
        "PostgreSQL Data Definition",
        "PostgreSQL Functions",
        "PostgreSQL Performance",
        "PostgreSQL Querying",
        "SQL Querying",
    ):
        assert area in SUBJECT_AREA_VI
        vi_area = localize_subject_area(area, "vi")
        assert vi_area != area
        assert localize_subject_area(area, "en") == area

    for clo_code in ("BENCH-SQL", "BENCH-DESIGN", "PGX-ADMIN", "PGX-QUERY"):
        assert clo_code in CLO_TITLE_VI
        assert localize_clo_title(clo_code, "English fallback", "vi") == CLO_TITLE_VI[clo_code]
        assert localize_clo_title(clo_code, "English fallback", "en") == "English fallback"
    assert len(CONCEPT_NAME_VI) == 80


def test_coverage_distinguishes_unselected_from_missing_and_hides_unassessed_concepts_for_learners(client, db_session):
    admin = _make_account(db_session, "cov-admin@test.dev", "Administrator")
    learner = _make_account(db_session, "cov-learner@test.dev", "Learner")
    clo = CourseLearningOutcome(clo_code="PGX-QUERY", title="Construct and reason about advanced PostgreSQL queries", created_by=admin.account_id)
    db_session.add(clo)
    db_session.flush()

    c1 = _seed_concept(db_session, "SQL-SELECT", "SELECT", "SQL Querying")
    c2 = _seed_concept(db_session, "DB-ER", "ER modeling", "Database Design")
    c3 = _seed_concept(db_session, "DB-NORM", "Normalization", "Database Design")
    c_med_only = _seed_concept(db_session, "PG-WAL", "Write-ahead log", "PostgreSQL Administration")
    db_session.add(CloConcept(clo_id=clo.clo_id, concept_id=c1.concept_id, mapping_source="admin", status="confirmed"))

    for idx, c in enumerate((c1, c2, c3), start=1):
        _seed_bank_question(db_session, admin, c, "mcq", f"easy-{idx}", diff=1)
    # Only MEDIUM exists for PG-WAL -> ZERO eligible questions under EASY.
    _seed_bank_question(db_session, admin, c_med_only, "mcq", "med-only", diff=3)
    db_session.commit()

    # 3 eligible EASY concepts, ask for 1 question -> remaining 2 are AVAILABLE_NOT_SELECTED (not missing!).
    base_payload = {
        "concept_ids": [c1.concept_id, c2.concept_id, c3.concept_id],
        "difficulties": ["EASY"],
        "source": "bank",
        "assessment_style": "FIXED",
        "question_count": 1,
        "question_mix": {"mcq": 1, "sql": 0, "essay": 0},
    }
    preview_ok = client.post(
        "/api/v1/practice/preview",
        headers={**headers(learner), "Accept-Language": "vi"},
        json={**base_payload, "request_id": str(uuid4())},
    )
    assert preview_ok.status_code == 200, preview_ok.text
    assert preview_ok.json()["uncovered_concepts"] == []
    assert preview_ok.json()["notice"] is None

    # Including c_med_only (0 EASY questions) reports ONLY c_med_only as missing, not the other unselected concepts.
    preview_missing = client.post(
        "/api/v1/practice/preview",
        headers={**headers(learner), "Accept-Language": "vi"},
        json={**base_payload, "concept_ids": [c1.concept_id, c2.concept_id, c3.concept_id, c_med_only.concept_id], "request_id": str(uuid4())},
    )
    assert preview_missing.status_code == 200, preview_missing.text
    missing_ids = {item["concept_id"] for item in preview_missing.json()["uncovered_concepts"]}
    assert missing_ids == {c_med_only.concept_id}
    assert preview_missing.json()["notice"] is not None

    # Start fixed test on c1..c3 with 1 question and verify learner vs admin evaluation concept_results.
    started = client.post(
        "/api/v1/practice/start",
        headers={**headers(learner), "Accept-Language": "vi"},
        json={**base_payload, "request_id": str(uuid4())},
    )
    assert started.status_code == 200, started.text
    assert started.json()["uncovered_concepts"] == []
    assert started.json()["coverage_notice"] is None
    sid = started.json()["session_id"]

    # Submit the 1 MCQ and finish the paper.
    paper = client.get(f"/api/v1/sessions/{sid}/paper", headers=headers(learner)).json()
    q_meta = paper["questions"][0]
    attempt = db_session.scalar(select(Attempt).where(Attempt.session_id == sid))
    correct_opt = next(o["option_id"] for o in attempt.question_snapshot["options"] if o["is_correct"])
    assert client.put(
        f"/api/v1/sessions/{sid}/paper/{q_meta['seq_no']}/draft",
        headers=headers(learner),
        json={"revision": 1, "selected_option_id": correct_opt},
    ).status_code == 200
    assert client.post(
        f"/api/v1/sessions/{sid}/paper/submit",
        headers=headers(learner),
        json={"request_id": str(uuid4())},
    ).status_code == 200
    db_session.expire_all()

    from app.config import get_settings
    from app.services import grading_jobs
    settings = get_settings().model_copy(update={"grading_job_max_attempts": 1})
    while grading_jobs.process_one(db_session, None, None, settings=settings):
        db_session.commit()
    while evaluations.process_one(db_session, None, settings, force_fallback=True):
        db_session.commit()

    learner_eval = client.get(
        f"/api/v1/evaluations/attempts/{sid}",
        headers={**headers(learner), "Accept-Language": "vi"},
    ).json()
    assert len(learner_eval["concept_results"]) == 1
    assert all(item["covered"] is True for item in learner_eval["concept_results"])
    assert learner_eval["uncovered_concepts"] == []

    # Admin diagnostics still keep full coverage breakdown.
    admin_detail = grading_review.detail(db_session, sid)
    assert len(admin_detail["concept_results"]) == 3
    assert sum(1 for item in admin_detail["concept_results"] if item["covered"]) == 1


def test_stale_snapshot_uncovered_concepts_filtered_and_full_essay_syncs_eval_and_locale_cache(client, db_session):
    admin = _make_account(db_session, "sync-admin@test.dev", "Administrator")
    learner = _make_account(db_session, "sync-learner@test.dev", "Learner")

    concepts = [
        _seed_concept(db_session, "SQL-SELECT", "SELECT", "SQL Querying"),
        _seed_concept(db_session, "SQL-WHERE", "WHERE", "SQL Querying"),
        _seed_concept(db_session, "SQL-JOIN", "JOIN", "SQL Querying"),
        _seed_concept(db_session, "SQL-GROUP", "GROUP BY", "SQL Querying"),
        _seed_concept(db_session, "SQL-HAVING", "HAVING", "SQL Querying"),
        _seed_concept(db_session, "DB-ER", "ER modeling", "Database Design"),
        _seed_concept(db_session, "DB-NORM", "Normalization", "Database Design"),
    ]
    for i, c in enumerate(concepts[:5]):
        _seed_bank_question(db_session, admin, c, "mcq", f"s-mcq-{i}", diff=1, points="1.00")
    _seed_bank_question(db_session, admin, concepts[5], "sql", "s-sql", diff=1, points="1.00")
    _seed_bank_question(db_session, admin, concepts[6], "essay", "s-essay", diff=1, points="5.00")
    db_session.commit()

    start_res = client.post(
        "/api/v1/practice/start",
        headers={**headers(learner), "Accept-Language": "vi"},
        json={
            "concept_ids": [c.concept_id for c in concepts],
            "difficulties": ["EASY"],
            "source": "bank",
            "assessment_style": "FIXED",
            "question_count": 7,
            "question_mix": {"mcq": 5, "sql": 1, "essay": 1},
            "request_id": str(uuid4()),
        },
    )
    assert start_res.status_code == 200, start_res.text
    sid = start_res.json()["session_id"]

    # Verify stale historical uncovered_concepts are filtered cleanly without mutating immutable snapshots.
    session_obj = db_session.get(AssessmentSession, sid)
    fake_legacy_session = SimpleNamespace(
        config_snapshot={
            **(session_obj.config_snapshot or {}),
            "uncovered_concepts": [
                {"concept_id": concepts[5].concept_id, "concept_code": "DB-ER", "concept_name": "ER modeling"},
                {"concept_id": 999999, "concept_code": "MISSING-1", "concept_name": "Truly missing"},
            ],
        }
    )
    filtered_uncovered = evaluations._uncovered_for_view(
        db_session, fake_legacy_session, fake_legacy_session.config_snapshot["uncovered_concepts"], "vi"
    )
    assert [c["concept_code"] for c in filtered_uncovered] == ["MISSING-1"]

    long_essay = "Chuẩn hóa 3NF và mô hình ER giúp loại bỏ dư thừa dữ liệu. " * 45  # ~2,700 chars > 2,400
    assert len(long_essay) > 2400

    attempts = list(db_session.scalars(select(Attempt).where(Attempt.session_id == sid).order_by(Attempt.seq_no)))
    for attempt in attempts:
        qsnap = attempt.question_snapshot
        body = {"revision": 1}
        if qsnap["question_type"] == "mcq":
            body["selected_option_id"] = next(o["option_id"] for o in qsnap["options"] if o["is_correct"])
        elif qsnap["question_type"] == "sql":
            body["sql_answer"] = "SELECT id FROM t;"
        else:
            body["essay_answer"] = long_essay
        assert client.put(
            f"/api/v1/sessions/{sid}/paper/{attempt.seq_no}/draft",
            headers=headers(learner),
            json=body,
        ).status_code == 200

    assert client.post(
        f"/api/v1/sessions/{sid}/paper/submit",
        headers=headers(learner),
        json={"request_id": str(uuid4())},
    ).status_code == 200
    db_session.expire_all()

    # Grade auto-gradable items via grading_jobs (simulate SQL graded=1.00 directly, MCQ by worker).
    from app.config import get_settings
    from app.services import grading_jobs
    settings = get_settings().model_copy(update={"grading_job_max_attempts": 1})
    while grading_jobs.process_one(db_session, None, None, settings=settings):
        db_session.commit()
    for a in db_session.scalars(select(Attempt).where(Attempt.session_id == sid)):
        if a.question_snapshot["question_type"] == "sql":
            a.score = Decimal("1.00")
            a.grading_status = "graded"
    db_session.commit()

    # Queue Vietnamese evaluation.
    pending_vi = client.get(
        f"/api/v1/evaluations/attempts/{sid}",
        headers={**headers(learner), "Accept-Language": "vi"},
    )
    assert pending_vi.status_code == 200

    seen_calls = []

    class CaptureSyncLLM:
        def is_configured(self):
            return True

        def generate_structured(self, task_type, messages, **kwargs):
            user_prompt = messages[-1].content
            payload_data = json.loads(user_prompt.split("## DỮ LIỆU\n", 1)[1].split("## KHÁI NIỆM\n", 1)[0])
            seen_calls.append((user_prompt, payload_data))
            out = rule_evaluation(payload_data, locale=payload_data.get("locale", "vi"))
            n_items = len(payload_data["items"])
            out["summary"] = (
                f"Assessed {n_items} questions ({payload_data['score']['earned']}/{payload_data['score']['possible']})."
                if payload_data.get("locale") == "en"
                else f"Đã đánh giá đủ {n_items} câu ({payload_data['score']['earned']}/{payload_data['score']['possible']})."
            )
            return kwargs["validator"](out)

    assert evaluations.process_one(db_session, CaptureSyncLLM(), settings)
    db_session.commit()

    # Pass 1 saw 6 auto-graded + 1 pending essay (`long_essay` intact!);
    # Pass 2 saw ALL 7 graded items (including final essay score) and stored matching payload + hash!
    assert len(seen_calls) == 2
    first_prompt, first_data = seen_calls[0]
    second_prompt, second_data = seen_calls[1]
    assert first_data["ungraded_essays"]["total_questions"] == 7
    assert first_data["ungraded_essays"]["auto_graded_count"] == 6
    assert any(item["answer"] == long_essay for item in first_data["items"])
    assert "ungraded_essays" not in second_data
    assert second_data["score"]["possible"] == "11.00"
    assert all(item["score"] is not None for item in second_data["items"])

    row_vi = db_session.scalar(select(EvaluationRecord).where(EvaluationRecord.scope_key == f"attempt:{sid}:vi"))
    assert row_vi is not None and row_vi.status == "ready"
    assert row_vi.payload["evaluation"]["summary"].startswith("Đã đánh giá đủ 7 câu")
    post_data, _ = evaluations.data_for(db_session, learner.account_id, sid, locale="vi")
    assert row_vi.input_hash == digest(post_data)

    # Stale uncovered_concepts (DB-ER) is filtered out for learners, and VI response uses VI taxonomy.
    vi_view = client.get(
        f"/api/v1/evaluations/attempts/{sid}",
        headers={**headers(learner), "Accept-Language": "vi"},
    ).json()
    assert vi_view["status"] == "ready"
    assert vi_view["uncovered_concepts"] == []
    assert "Dễ" in {item["label"] for item in vi_view["dimensions"]["difficulty"]}
    assert "Chuẩn hóa cơ sở dữ liệu" in {c["concept_name"] for c in vi_view["concept_results"]}
    assert "Truy vấn SQL" in {item["label"] for item in vi_view["dimensions"]["topic"]}

    # Switching to English does NOT leak Vietnamese cached payload: it queues attempt:{sid}:en!
    en_pending = client.get(
        f"/api/v1/evaluations/attempts/{sid}",
        headers={**headers(learner), "Accept-Language": "en"},
    ).json()
    assert en_pending["status"] == "pending"
    assert evaluations.process_one(db_session, CaptureSyncLLM(), settings)
    db_session.commit()

    en_view = client.get(
        f"/api/v1/evaluations/attempts/{sid}",
        headers={**headers(learner), "Accept-Language": "en"},
    ).json()
    assert en_view["status"] == "ready"
    assert en_view["result"]["evaluation"]["summary"].startswith("Assessed 7 questions")
    assert "Easy" in {item["label"] for item in en_view["dimensions"]["difficulty"]}
    assert "Normalization" in {c["concept_name"] for c in en_view["concept_results"]}
    assert "SQL Querying" in {item["label"] for item in en_view["dimensions"]["topic"]}

    # Grading data mutation invalidates cache and regenerates cleanly.
    mcq_attempt = next(a for a in attempts if a.question_snapshot["question_type"] == "mcq")
    mcq_attempt.score = Decimal("0.00")
    db_session.commit()
    invalidated = client.get(
        f"/api/v1/evaluations/attempts/{sid}",
        headers={**headers(learner), "Accept-Language": "en"},
    ).json()
    assert invalidated["status"] == "pending"
    assert evaluations.process_one(db_session, CaptureSyncLLM(), settings)
    db_session.commit()
    refreshed_en = client.get(
        f"/api/v1/evaluations/attempts/{sid}",
        headers={**headers(learner), "Accept-Language": "en"},
    ).json()
    assert refreshed_en["status"] == "ready"
    assert refreshed_en["result"]["evaluation"]["summary"] != en_view["result"]["evaluation"]["summary"]

    # Practice options respect Accept-Language while keeping SQL keywords intact.
    opts_vi = client.get("/api/v1/practice/options", headers={**headers(learner), "Accept-Language": "vi"}).json()
    opts_en = client.get("/api/v1/practice/options", headers={**headers(learner), "Accept-Language": "en"}).json()
    vi_names = {c["concept_name"] for c in opts_vi["concepts"]}
    en_names = {c["concept_name"] for c in opts_en["concepts"]}
    assert "Chuẩn hóa cơ sở dữ liệu" in vi_names and "SELECT" in vi_names
    assert "Normalization" in en_names and "ER modeling" in en_names


def test_english_evaluation_prompt_and_output_never_leak_cau_n_and_preserve_historical_approved(
    client, db_session, monkeypatch
):
    data_7 = {
        "version": "two-ai-v4",
        "mode": "attempt",
        "locale": "en",
        "attempt_count": 1,
        "question_count": 7,
        "auto_graded_count": 6,
        "essay_count": 1,
        "graded_count": 7,
        "score": {"earned": "15.00", "possible": "15.00", "percentage": 100.0},
        "history": [{"session_id": 33, "ordinal": 1, "date": "2026-12-16T00:00:00+00:00",
                     "earned": "15.00", "possible": "15.00", "percentage": 100.0}],
        "dimensions": {"topic": [{"label": "SQL Querying", "earned": "15.00", "possible": "15.00", "percentage": 100.0}]},
        "items": [
            {"attempt_id": i, "question_id": 200 + i,
             "type": "mcq" if i <= 5 else ("sql" if i == 6 else "essay"),
             "points": "1.00" if i <= 5 else "5.00",
             "score": "1.00" if i <= 5 else "5.00",
             "answer": "User wrote about Câu 5 inside their essay" if i == 7 else "A",
             "reference_answer": "ref", "clo": ["BENCH-SQL"], "topics": ["SQL Querying"], "difficulty": "Easy"}
            for i in range(1, 8)
        ],
    }

    en_prompt = build_prompt(data_7, locale="en").prompt
    assert "'Question n'" in en_prompt
    assert "gọi là 'Câu n'" not in en_prompt
    assert "đúng 7 câu (6 câu tự chấm và 1 câu tự luận, đánh số Question 1 đến Question 7)" in en_prompt

    vi_prompt = build_prompt({**data_7, "locale": "vi"}, locale="vi").prompt
    assert "gọi là 'Câu n'" in vi_prompt
    assert "đúng 7 câu (6 câu tự chấm và 1 câu tự luận, đánh số Câu 1 đến Câu 7)" in vi_prompt

    # Even if an LLM slips "in Câu 5" into English output, post-processing normalizes it
    # to "in Question 5" without touching the learner's submitted answer.
    class SlippedEnLLM:
        def is_configured(self):
            return True

        def generate_structured(self, task_type, messages, **kwargs):
            out = rule_evaluation(data_7, locale="en")
            out["summary"] = "The attempt contains 7 questions; minor note in Câu 5 and Câu hỏi 7."
            out["strengths"] = ["Strong performance in Câu 1 through Câu 7."]
            out["question_comments"][4]["comment"] = "Accuracy verified for Câu 5."
            return kwargs["validator"](out)

    original_answer = data_7["items"][6]["answer"]
    res_en = evaluate(data_7, SlippedEnLLM(), locale="en")
    ev = res_en["evaluation"]
    assert "in Question 5" in ev["summary"] and "Question 7" in ev["summary"]
    assert "Câu" not in ev["summary"]
    assert ev["strengths"] == ["Strong performance in Question 1 through Question 7."]
    assert ev["question_comments"][4]["comment"] == "Accuracy verified for Question 5."
    assert data_7["items"][6]["answer"] == original_answer

    # Reviewer-approved historical SessionFinalResult narratives remain unmodified.
    from app.models import SessionFinalResult
    admin = _make_account(db_session, "hist-admin@test.dev", "Administrator")
    learner = _make_account(db_session, "hist-learner@test.dev", "Learner")
    c1 = _seed_concept(db_session, "SQL-SELECT", "SELECT", "SQL Querying")
    _seed_bank_question(db_session, admin, c1, "mcq", "hist-q", diff=1)
    db_session.commit()
    started = client.post(
        "/api/v1/practice/start",
        headers={**headers(learner), "Accept-Language": "en"},
        json={"concept_ids": [c1.concept_id], "difficulties": ["EASY"], "source": "bank",
              "assessment_style": "FIXED", "question_count": 1, "question_mix": {"mcq": 1, "sql": 0, "essay": 0},
              "request_id": str(uuid4())},
    ).json()
    sid = started["session_id"]
    sess = db_session.get(AssessmentSession, sid)
    sess.status = "completed"
    sess.release_status = "published"
    sess.result_release_policy = "HUMAN_VERIFIED"
    sess.review_policy = "LEGACY"
    db_session.add(SessionFinalResult(
        session_id=sid,
        overall={"earned": "1.00", "possible": "1.00", "percentage": 100.0},
        scores=[],
        concept_results=[],
        uncovered_concepts=[],
        ai_evaluation={"evaluation": {}, "prompt_hash": "h", "builder_fallback": False, "evaluator_fallback": False},
        final_evaluation={
            "summary": "Reviewer-approved legacy note referencing Câu 5 verbatim.",
            "question_comments": [],
            "concepts": [],
            "strengths": ["Approved strength"],
            "weaknesses": ["None"],
            "suggestions": ["Continue"],
            "learning_path": ["Step 1"],
            "trend": None,
        },
        evaluation_input_hash="h",
        reviewer_id=admin.account_id,
        source="admin",
    ))
    db_session.commit()
    hist_row, _, _ = evaluations.ensure(db_session, learner.account_id, sid, locale="en")
    hist_row.status = "ready"
    hist_row.payload = {}
    db_session.commit()
    hist_view = evaluations.view(db_session, learner.account_id, sid, locale="en")
    assert hist_view["result"]["evaluation"]["summary"] == "Reviewer-approved legacy note referencing Câu 5 verbatim."


@pytest.mark.parametrize("mcq_count,sql_count,essay_count", [(5, 1, 1), (3, 1, 1), (6, 2, 2)])
def test_authoritative_question_counts_stay_accurate_across_mixes_and_essay_grading(
    client, db_session, mcq_count, sql_count, essay_count
):
    admin = _make_account(db_session, f"cnt-admin-{mcq_count}-{sql_count}-{essay_count}@test.dev", "Administrator")
    learner = _make_account(db_session, f"cnt-learner-{mcq_count}-{sql_count}-{essay_count}@test.dev", "Learner")
    total_count = mcq_count + sql_count + essay_count
    concepts = []
    for idx in range(total_count):
        concepts.append(_seed_concept(db_session, f"C-{total_count}-{idx}", f"Concept {idx}", "SQL Querying"))
    cursor = 0
    for kind, qty in (("mcq", mcq_count), ("sql", sql_count), ("essay", essay_count)):
        for _ in range(qty):
            _seed_bank_question(db_session, admin, concepts[cursor], kind, f"{kind}-{cursor}", diff=1, points="1.00")
            cursor += 1
    db_session.commit()

    started = client.post(
        "/api/v1/practice/start",
        headers={**headers(learner), "Accept-Language": "en"},
        json={
            "concept_ids": [c.concept_id for c in concepts],
            "difficulties": ["EASY"],
            "source": "bank",
            "assessment_style": "FIXED",
            "question_count": total_count,
            "question_mix": {"mcq": mcq_count, "sql": sql_count, "essay": essay_count},
            "request_id": str(uuid4()),
        },
    )
    assert started.status_code == 200, started.text
    sid = started.json()["session_id"]
    attempts = list(db_session.scalars(select(Attempt).where(Attempt.session_id == sid).order_by(Attempt.seq_no)))
    for a in attempts:
        body = {"revision": 1}
        if a.question_snapshot["question_type"] == "mcq":
            body["selected_option_id"] = next(o["option_id"] for o in a.question_snapshot["options"] if o["is_correct"])
        elif a.question_snapshot["question_type"] == "sql":
            body["sql_answer"] = "SELECT 1;"
        else:
            body["essay_answer"] = "Comprehensive essay response explaining transactions and recovery."
        assert client.put(
            f"/api/v1/sessions/{sid}/paper/{a.seq_no}/draft",
            headers=headers(learner),
            json=body,
        ).status_code == 200
    assert client.post(
        f"/api/v1/sessions/{sid}/paper/submit",
        headers=headers(learner),
        json={"request_id": str(uuid4())},
    ).status_code == 200
    db_session.expire_all()

    from app.config import get_settings
    from app.models import GradingJob
    from app.services import grading_jobs
    settings = get_settings().model_copy(update={"grading_job_max_attempts": 1})
    while grading_jobs.process_one(db_session, None, None, settings=settings):
        db_session.commit()
    for a in db_session.scalars(select(Attempt).where(Attempt.session_id == sid)):
        if a.question_snapshot["question_type"] == "sql":
            a.score = Decimal("1.00")
            a.grading_status = "graded"
            job = db_session.scalar(select(GradingJob).where(GradingJob.attempt_id == a.attempt_id))
            if job:
                job.status = "completed"
    db_session.commit()

    pre_data, _ = evaluations.data_for(db_session, learner.account_id, sid, locale="en")
    assert pre_data["question_count"] == total_count
    assert pre_data["auto_graded_count"] == mcq_count + sql_count
    assert pre_data["essay_count"] == essay_count
    assert pre_data["graded_count"] == mcq_count + sql_count

    pre_prompt = build_prompt(prompt_view(pre_data), locale="en").prompt
    assert f"đúng {total_count} câu ({mcq_count + sql_count} câu tự chấm và {essay_count} câu tự luận" in pre_prompt

    # Grade via worker (two-pass when essay was pending) and check post-essay counts & locale isolation.
    client.get(f"/api/v1/evaluations/attempts/{sid}", headers={**headers(learner), "Accept-Language": "en"})

    seen_en_prompts = []

    class CountCheckLLM:
        def is_configured(self):
            return True

        def generate_structured(self, task_type, messages, **kwargs):
            seen_en_prompts.append(messages[-1].content)
            pdata = json.loads(messages[-1].content.split("## DỮ LIỆU\n", 1)[1].split("## KHÁI NIỆM\n", 1)[0])
            out = rule_evaluation(pdata, locale=pdata.get("locale", "en"))
            out["summary"] = (
                f"Assessed {pdata['question_count']} questions ({pdata['auto_graded_count']} auto-graded, {pdata['essay_count']} essay)."
                if pdata.get("locale") == "en"
                else f"Đã đánh giá {pdata['question_count']} câu ({pdata['auto_graded_count']} tự chấm, {pdata['essay_count']} tự luận)."
            )
            return kwargs["validator"](out)

    assert evaluations.process_one(db_session, CountCheckLLM(), settings)
    db_session.commit()
    assert len(seen_en_prompts) == 2  # Pass 1 (propose essay) + Pass 2 (all graded)
    post_data, _ = evaluations.data_for(db_session, learner.account_id, sid, locale="en")
    assert post_data["question_count"] == total_count
    assert post_data["auto_graded_count"] == mcq_count + sql_count
    assert post_data["essay_count"] == essay_count
    assert post_data["graded_count"] == total_count

    en_ready = client.get(f"/api/v1/evaluations/attempts/{sid}", headers={**headers(learner), "Accept-Language": "en"}).json()
    assert en_ready["status"] == "ready"
    assert en_ready["result"]["evaluation"]["summary"].startswith(f"Assessed {total_count} questions")

    # Switching to VI creates a separate attempt:{sid}:vi record rather than leaking EN cache.
    vi_pending = client.get(f"/api/v1/evaluations/attempts/{sid}", headers={**headers(learner), "Accept-Language": "vi"}).json()
    assert vi_pending["status"] == "pending"
    assert evaluations.process_one(db_session, CountCheckLLM(), settings)
    db_session.commit()
    vi_ready = client.get(f"/api/v1/evaluations/attempts/{sid}", headers={**headers(learner), "Accept-Language": "vi"}).json()
    assert vi_ready["status"] == "ready"
    assert vi_ready["result"]["evaluation"]["summary"].startswith(f"Đã đánh giá {total_count} câu")


def test_session_title_localization_and_active_only_served_questions_validation(client, db_session):
    from app.services.ai_adaptive import create as create_adaptive_session
    from app.services.adaptive_engine import finish_session

    admin = _make_account(db_session, "title-admin@test.dev", "Administrator")
    learner = _make_account(db_session, "title-learner@test.dev", "Learner")
    c1 = _seed_concept(db_session, "SQL-JOIN", "JOIN", "SQL Querying")
    _seed_bank_question(db_session, admin, c1, "mcq", "join-q1", diff=1)
    _seed_bank_question(db_session, admin, c1, "mcq", "join-q2", diff=2)
    db_session.commit()

    # Mode 2 session stores generic Vietnamese snapshot title regardless of session start locale,
    # and must localize dynamically via Accept-Language / display_locale on GET /sessions/{id} and GET /sessions.
    from app.services.practice_service import PracticeStart
    adaptive_payload = PracticeStart(
        concept_ids=[c1.concept_id],
        difficulties=["EASY"],
        source="ai",
        assessment_style="ADAPTIVE",
        question_count=3,
        question_mix={"mcq": 3, "sql": 0, "essay": 0},
        request_id=uuid4(),
    )
    adaptive = create_adaptive_session(
        db_session,
        learner,
        adaptive_payload,
        [c1],
        {"eligible": 2},
        adaptive_payload.request_id,
        locale="vi",
    )
    db_session.commit()

    # Active session still allows GET /sessions/{id}/questions (200 OK).
    q_active = client.get(f"/api/v1/sessions/{adaptive.session_id}/questions", headers=headers(learner))
    assert q_active.status_code == 200

    # End the session -> backend still strictly rejects GET /sessions/{id}/questions with 409.
    finish_session(db_session, adaptive.session_id, learner)
    db_session.commit()
    q_ended = client.get(f"/api/v1/sessions/{adaptive.session_id}/questions", headers=headers(learner))
    assert q_ended.status_code == 409

    # GET /sessions/{id} localizes generic Mode 2 title based on Accept-Language and display_locale.
    en_state = client.get(
        f"/api/v1/sessions/{adaptive.session_id}",
        headers={**headers(learner), "Accept-Language": "en"},
    )
    assert en_state.status_code == 200
    assert en_state.json()["assessment_title"] == "Custom adaptive session"

    vi_state = client.get(
        f"/api/v1/sessions/{adaptive.session_id}",
        headers={**headers(learner), "Accept-Language": "vi"},
    )
    assert vi_state.status_code == 200
    assert vi_state.json()["assessment_title"] == "Bài thích ứng tự chọn"

    explicit_en = client.get(
        f"/api/v1/sessions/{adaptive.session_id}",
        params={"display_locale": "en"},
        headers={**headers(learner), "Accept-Language": "vi"},
    )
    assert explicit_en.status_code == 200
    assert explicit_en.json()["assessment_title"] == "Custom adaptive session"

    # Custom/user-defined titles are preserved verbatim in both locales.
    custom = AssessmentSession(
        assessment_id=None,
        learner_id=learner.account_id,
        status="completed",
        locale="vi",
        purpose="TEST",
        result_release_policy="HUMAN_VERIFIED",
        release_status="published",
        started_at=datetime.now(timezone.utc),
        expires_at=datetime.now(timezone.utc),
        config_snapshot={
            "version": 1,
            "learner_defined": True,
            "title": "PostgreSQL Midterm Custom",
            "max_questions": 3,
            "target_mcq": 3,
            "target_sql": 0,
            "target_essay": 0,
            "concepts": [],
            "runner_mode": "ai_adaptive",
            "result_kind": "estimated_ability",
        },
    )
    db_session.add(custom)
    db_session.commit()

    assert client.get(
        f"/api/v1/sessions/{custom.session_id}",
        headers={**headers(learner), "Accept-Language": "en"},
    ).json()["assessment_title"] == "PostgreSQL Midterm Custom"
    assert client.get(
        f"/api/v1/sessions/{custom.session_id}",
        headers={**headers(learner), "Accept-Language": "vi"},
    ).json()["assessment_title"] == "PostgreSQL Midterm Custom"

    # GET /sessions list also localizes generic titles while preserving custom ones.
    listed_en = client.get("/api/v1/sessions", headers={**headers(learner), "Accept-Language": "en"}).json()
    by_id_en = {item["session_id"]: item["assessment_title"] for item in listed_en}
    assert by_id_en[adaptive.session_id] == "Custom adaptive session"
    assert by_id_en[custom.session_id] == "PostgreSQL Midterm Custom"


