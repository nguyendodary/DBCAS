import pytest

from app.services.essay_evidence import repeats_prompt, rule_score
from app.services.essay_grading import grade_essay
from app.services.evaluation_pipeline import evaluate, rule_evaluation
from test_llm_release import _essay, _rubrics

QUESTION = "Hãy giải thích vai trò của khóa chính trong cơ sở dữ liệu."
REFERENCE = "Khóa chính xác định duy nhất từng bản ghi."


@pytest.mark.parametrize("answer", [
    QUESTION, QUESTION.upper(), QUESTION.replace("vai trò", "ý nghĩa"),
    "hay giai thich vai tro cua khoa chinh trong co so du lieu!",
    QUESTION.replace("khóa", "khó\u200ba") + " nhé", QUESTION * 3,
    "vai trò của khóa chính trong cơ sở dữ liệu", "", "!!",
])
def test_prompt_copy_is_zero_even_if_the_provider_gives_full_credit(answer):
    assert repeats_prompt(QUESTION, answer)
    assert rule_score(QUESTION, answer, REFERENCE, 2) == 0
    question = _essay()
    question.prompt = QUESTION
    assert grade_essay(question, _rubrics(), answer, None)["score"] == 0
    data = dict(mode="attempt", attempt_count=1, items=[
        dict(attempt_id=1, question_id=1, type="essay", prompt=QUESTION, answer=answer,
             reference_answer=REFERENCE, points="2", score=None)])

    class Provider:
        def is_configured(self):
            return True

        def generate_structured(self, *args, **kwargs):
            result = rule_evaluation(data)
            result["question_comments"][0].update(essay_score_proposal=2, comment="Excellent")
            return result

    for provider in (None, Provider()):
        result = evaluate(data, provider, locale="en")
        assert result["evaluator_fallback"] == (provider is None)
        comment = result["evaluation"]["question_comments"][0]
        assert comment["essay_score_proposal"] == 0
        assert "independent" in comment["comment"]


def test_fallback_requires_independent_evidence():
    for answer in ("xyz", "khóa chính", "cơ sở dữ liệu", "khóa chính dữ liệu abc"):
        assert rule_score(QUESTION, answer, REFERENCE, 2) == 0
    assert rule_score(QUESTION, REFERENCE, REFERENCE, 2) == 2
    assert rule_score(QUESTION, QUESTION + " " + REFERENCE, REFERENCE, 2) > 0
    assert not repeats_prompt("Which key identifies the record?", "Primary key")


def test_original_grader_rejects_copy_of_frozen_translation():
    snapshot = {"localized_content": {"vi": {"prompt": QUESTION}}}
    result = grade_essay(_essay(), _rubrics(), QUESTION, None, snapshot=snapshot, locale="vi")
    assert result["score"] == 0
    assert "nội dung trả lời riêng" in result["grading_detail"]["feedback"]


def test_short_question_edit_and_generic_words_are_not_evidence():
    assert repeats_prompt("Explain primary keys", "Explain primary key")
    assert repeats_prompt("Hãy nêu vai trò SQL", "Hãy nêu vai trò DB")
    assert rule_score("Explain keys", "the and for", "the key and its use for identity", 2) == 0


def test_copy_does_not_zero_an_independent_essay_or_override_a_review():
    data = dict(mode="attempt", attempt_count=1, items=[
        dict(attempt_id=index, question_id=index, type="essay", prompt=QUESTION, answer=answer,
             reference_answer=REFERENCE, points="2", score=score)
        for index, (answer, score) in enumerate([(QUESTION, None), (REFERENCE, None), (QUESTION, "1")], 1)
    ])
    comments = evaluate(data, force_fallback=True)["evaluation"]["question_comments"]
    assert [item["essay_score_proposal"] for item in comments] == [0, 2, 1]
