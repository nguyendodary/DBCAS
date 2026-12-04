"""Feedback and AI practice questions follow the session language (User Story LN-11)."""
import re
from types import SimpleNamespace
from uuid import uuid4

from app.services.evaluation_pipeline import RULE_TEXT, evaluate, rule_evaluation
from app.services.prompt_builder import build_prompt, template_prompt

VIETNAMESE = re.compile(r"[ăâđêôơưàáạảãầấậẩẫằắặẳẵèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]", re.I)

DATA = {
    "version": "two-ai-v4",
    "mode": "attempt",
    "attempt_count": 2,
    "score": {"earned": "1", "possible": "3", "percentage": 33.33},
    "history": [{"session_id": 6, "ordinal": 1, "date": "2026-11-09T00:00:00+00:00",
                 "earned": "0", "possible": "3", "percentage": 0.0},
                {"session_id": 7, "ordinal": 2, "date": "2026-11-10T00:00:00+00:00",
                 "earned": "1", "possible": "3", "percentage": 33.33}],
    "dimensions": {"topic": [{"label": "JOIN", "earned": "0", "possible": "1", "percentage": 0.0}]},
    "recurring_weaknesses": [],
    "items": [
        {"attempt_id": 1, "question_id": 11, "type": "mcq", "points": "1", "score": "1", "answer": "B"},
        {"attempt_id": 2, "question_id": 12, "type": "essay", "points": "2", "score": None,
         "answer": "HAVING filters groups after aggregation.",
         "reference_answer": "HAVING filters groups after aggregation; WHERE filters rows before it."},
    ],
}
CONCEPTS = [{"concept_id": 1, "competency_pct": 40.0, "target_pct": 70.0, "covered": True},
            {"concept_id": 2, "competency_pct": None, "target_pct": 70.0, "covered": False}]


def _texts(result):
    yield result["summary"]
    yield result["trend"]
    for field in ("strengths", "weaknesses", "suggestions", "learning_path"):
        yield from result[field]
    for item in result["question_comments"]:
        yield item["comment"]
    for item in result["concepts"]:
        yield from (value for key, value in item.items() if key != "concept_id" and value)


def test_rule_feedback_is_english_for_an_english_session():
    result = rule_evaluation(DATA, CONCEPTS, "en")
    texts = list(_texts(result))
    assert all(text and not VIETNAMESE.search(text) for text in texts), texts
    assert result["summary"].startswith("Summarised 2 test(s).")
    assert result["learning_path"][0].startswith("Step 1: review JOIN")


def test_rule_feedback_stays_vietnamese_by_default_and_for_vietnamese_sessions():
    assert rule_evaluation(DATA, CONCEPTS) == rule_evaluation(DATA, CONCEPTS, "vi")
    assert rule_evaluation(DATA, CONCEPTS)["summary"].startswith("Đã tổng hợp 2 bài.")


def test_both_languages_offer_the_same_messages():
    assert RULE_TEXT["en"].keys() == RULE_TEXT["vi"].keys()
    assert len(RULE_TEXT["en"]["path"]) == len(RULE_TEXT["vi"]["path"])


def test_evaluator_prompt_asks_for_the_session_language_and_keeps_vietnamese_hashes():
    vietnamese = template_prompt(DATA, CONCEPTS)
    assert vietnamese == template_prompt(DATA, CONCEPTS, "vi")
    assert "Viết nhận xét bằng tiếng Việt dựa trên bằng chứng" in vietnamese
    english = build_prompt(DATA, concept_context=CONCEPTS, locale="en")
    assert "Viết nhận xét bằng tiếng Anh (English) dựa trên bằng chứng" in english.prompt
    assert english.prompt_hash != build_prompt(DATA, concept_context=CONCEPTS).prompt_hash


def test_fallback_evaluation_uses_the_session_language():
    payload = evaluate(DATA, None, concept_context=CONCEPTS, locale="en-US")
    assert payload["evaluator_fallback"] is True
    assert not any(VIETNAMESE.search(text) for text in _texts(payload["evaluation"]))


def test_ai_practice_generation_asks_for_and_records_the_session_language():
    from app.services.practice_generation import generate_entries
    from app.services.practice_service import PracticeStart
    concept = SimpleNamespace(concept_id=1, concept_code="SQL-SELECT", concept_name="SELECT", description="Projection")
    payload = PracticeStart(concept_ids=[1], difficulties=["EASY"], source="ai", question_count=1, request_id=uuid4())
    prompts = []

    class Provider:
        def is_configured(self):
            return True

        def generate_structured(self, task_type, messages, **kwargs):
            prompts.append(messages[0].content)
            return {"questions": []}

    for locale, language in (("en", "tiếng Anh (English)"), ("vi", "tiếng Việt")):
        generate_entries([concept], payload, SimpleNamespace(account_id=1), None, Provider(), locale=locale)
        assert prompts[-1].startswith(f"Tạo câu hỏi cơ sở dữ liệu bằng {language} theo schema JSON")
