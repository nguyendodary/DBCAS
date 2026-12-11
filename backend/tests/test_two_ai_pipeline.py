import copy
import pytest

from app.services.prompt_builder import build_prompt, template_prompt, validate_prompt
from app.services.evaluation_pipeline import evaluate, prompt_view, rule_evaluation, validate_evaluation


def test_large_attempt_keeps_feedback_for_every_question_and_hashes_full_answers(monkeypatch):
    from datetime import datetime, timezone
    from decimal import Decimal
    from types import SimpleNamespace
    from app.services import evaluation_service as service
    from app.services.prompt_builder import canonical
    session = SimpleNamespace(session_id=7, status="completed", release_status="published", started_at=datetime.now(timezone.utc))
    attempts = [SimpleNamespace(attempt_id=i, submitted_at=session.started_at, question_snapshot={},
        score=Decimal(1), essay_answer="Full learner answer " * 1000, sql_answer=None, review_revision=0) for i in range(1, 21)]
    question = SimpleNamespace(question_id=1, question_type="essay", points=Decimal(2), concept_tags=[],
        prompt="Long question " * 1000, reference_answer="Long reference " * 1000, options=[],
        difficulty_level=3, rubrics=[SimpleNamespace(level_name=level, min_score=0, max_score=2,
            criteria="Long rubric evidence " * 1000) for level in ("Irrelevant", "Relevant", "Partial", "Complete")])
    monkeypatch.setattr(service, "AssessmentRepository", lambda _: SimpleNamespace(
        sessions_for_learner=lambda _: [session], session_attempts=lambda _: attempts))
    monkeypatch.setattr(service, "question_view", lambda *_: question)
    data, _ = service.data_for(None, 1, 7)
    assert data["details_truncated"] and len(canonical(data).encode()) <= 165000
    assert [item["attempt_id"] for item in data["items"]] == list(range(1, 21))
    assert len(evaluate(data)["evaluation"]["question_comments"]) == 20
    assert validate_prompt(template_prompt(data), data)
    attempts[0].essay_answer += "Changed ending beyond the visible excerpt"
    changed, _ = service.data_for(None, 1, 7)
    assert changed["evidence_hash"] != data["evidence_hash"]


@pytest.fixture
def data():
    return {"mode": "attempt", "attempt_count": 1, "items": [
        {"attempt_id": 10, "question_id": 5, "type": "mcq", "points": "1", "score": "1", "answer": "A"},
        {"attempt_id": 11, "question_id": 6, "type": "essay", "points": "2", "score": None,
         "answer": "Khóa chính xác định duy nhất mỗi bản ghi", "reference_answer": "Khóa chính xác định duy nhất mỗi bản ghi"}]}


def test_concept_context_is_in_prompt_and_rule_fallback_has_notes(data):
    context = [{"concept_id": 5, "concept_code": "SELECT", "concept_name": "SELECT",
                "competency_pct": 40.0, "target_pct": 70.0, "below_target": True, "covered": True}]
    prompt = build_prompt(data, concept_context=context)
    assert "## KHÁI NIỆM" in prompt.prompt and '"concept_id":5' in prompt.prompt
    result = evaluate(data, force_fallback=True, concept_context=context)
    note = result["evaluation"]["concepts"][0]
    assert note["concept_id"] == 5 and note["weakness"] and note["recommendation"]
    with pytest.raises(ValueError, match="evaluation_concept_coverage"):
        validate_evaluation({**rule_evaluation(data), "concepts": [{"concept_id": 999}]}, data, context)


def test_template_sections_data_schema_and_no_grading(data):
    result = build_prompt(data)
    assert result.fallback_used
    assert validate_prompt(result.prompt, data) == result.prompt
    assert '"essay_score_proposal"' in result.prompt
    assert "## RUBRIC" in result.prompt


@pytest.mark.parametrize("mutation", [
    lambda x: x.update(extra="bad"),
    lambda x: x["question_comments"].pop(),
    lambda x: x["question_comments"].append(x["question_comments"][0]),
    lambda x: x["question_comments"][0].update(essay_score_proposal=1.0),
    lambda x: x["question_comments"][1].update(essay_score_proposal=3.0),
    lambda x: x["question_comments"][1].update(essay_score_proposal=None),
    lambda x: x["question_comments"][1].update(essay_score_proposal=float("nan")),
    lambda x: x.update(trend="invented"),
    lambda x: x.update(strengths=[""]),
])
def test_strict_evaluator_validation(data, mutation):
    value = copy.deepcopy(rule_evaluation(data))
    mutation(value)
    with pytest.raises(ValueError):
        validate_evaluation(value, data)


def test_external_path_and_invalid_response_fallback(data):
    class Provider:
        def is_configured(self): return True
        def generate_structured(self, task, messages, **kwargs):
            assert task == "attempt_evaluation"
            assert "## DỮ LIỆU" in messages[1].content
            return kwargs["validator"](rule_evaluation(data))
    assert not evaluate(data, Provider())["evaluator_fallback"]
    class Invalid(Provider):
        def generate_structured(self, *a, **kw): raise ValueError("invalid_json")
    assert evaluate(data, Invalid())["evaluator_fallback"]
    class MissingProposal(Provider):
        def generate_structured(self, *a, **kw):
            result = rule_evaluation(data)
            result["question_comments"][1]["essay_score_proposal"] = None
            return result
    assert evaluate(data, MissingProposal())["evaluator_fallback"]


def test_external_comments_keep_question_identity_when_the_provider_reorders_them(data):
    response = rule_evaluation(data)
    response["question_comments"].reverse()
    validated = validate_evaluation(response, data)
    assert [item["attempt_id"] for item in validated["question_comments"]] == [10, 11]
    assert validated["question_comments"][0]["essay_score_proposal"] is None
    assert validated["question_comments"][1]["essay_score_proposal"] == 2


def test_overall_has_trend_only_for_two_or_more(data):
    data.update(attempt_count=3, history=[{"percentage": "20"}, {"percentage": "60"}, {"percentage": "80"}])
    assert "+60.00" in rule_evaluation(data)["trend"]


def test_rule_feedback_uses_the_essay_proposal_instead_of_missing_score(data):
    essay = data["items"][1]
    essay.update(clo=["CLO-1"], topics=["Thiết kế"], difficulty="Dễ")
    data["dimensions"] = {"clo": [{"label": "CLO-1", "earned": "0", "possible": "2", "percentage": 0}]}
    original = copy.deepcopy(data)
    result = rule_evaluation(data)
    assert result["question_comments"][1]["essay_score_proposal"] == 2
    assert "điểm tối đa" in result["question_comments"][1]["comment"]
    assert not any("0.00%" in text for text in result["weaknesses"])
    assert data == original


def test_evaluator_totals_leave_out_ungraded_essays(data):
    # 1/3 would read as 33% although the essay is only awaiting the proposal.
    essay = data["items"][1]
    essay.update(clo=["CLO-1"], topics=["Thiết kế"], difficulty="Dễ")
    data.update(score={"earned": "1", "possible": "3", "percentage": 33.33},
                history=[{"session_id": 1, "earned": "1", "possible": "3", "percentage": 33.33}],
                dimensions={"clo": [{"label": "CLO-1", "earned": "0", "possible": "2", "percentage": 0}],
                            "topic": [{"label": "Truy vấn", "earned": "1", "possible": "1", "percentage": 100.0}]})
    original = copy.deepcopy(data)
    view = prompt_view(data)
    assert data == original
    assert view["score"] == {"earned": "1", "possible": "1", "percentage": 100.0}
    assert view["history"][0]["possible"] == "1" and view["history"][0]["percentage"] == 100.0
    assert view["dimensions"]["clo"] == [] and view["dimensions"]["topic"][0]["percentage"] == 100.0
    assert view["ungraded_essays"]["count"] == 1 and view["ungraded_essays"]["points"] == "2"
    prompt = build_prompt(view).prompt
    assert '"ungraded_essays"' in prompt and '"possible":"3"' not in prompt


def test_evaluator_prompt_is_unchanged_when_everything_is_graded(data):
    data["items"][1]["score"] = "2"
    data["score"] = {"earned": "3", "possible": "3", "percentage": 100.0}
    assert prompt_view(data) is data


def test_evaluator_rules_name_questions_by_order_and_treat_the_proposal_as_recorded(data):
    # Feedback quoted "attempt 98" and option ids, and called a published essay ungraded.
    prompt = build_prompt(data).prompt
    assert "'Câu n'" in prompt and "không ghi attempt_id" in prompt
    assert "không viết rằng câu đó chưa chấm" in prompt
