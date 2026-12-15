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
