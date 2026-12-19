"""AI #2: strict evidence-based JSON with an explicit deterministic fallback."""
import logging
import math
import re
import time
from copy import deepcopy
from decimal import Decimal, ROUND_HALF_UP

from .essay_evidence import feedback, repeats_prompt, rule_score
from .llm.provider import ChatMessage
from .llm.sanitize import sanitize_learner_text
from .prompt_builder import Evaluation, build_prompt

LOG = logging.getLogger("dbcas.ai")


def sanitize_data(value):
    """Redact learner text before it becomes prompt data.

    The same object is hashed and sent, so the provider receives exactly the
    built prompt instead of a transport-time rewrite.
    """
    if isinstance(value, str):
        return sanitize_learner_text(value)
    if isinstance(value, list):
        return [sanitize_data(item) for item in value]
    if isinstance(value, dict):
        return {key: sanitize_data(item) for key, item in value.items()}
    return value


def failure_reason(exc):
    """Stable, secret-free reason for a log or fallback."""
    code = getattr(exc, "reason_code", None) or getattr(exc, "code", None)
    if code:
        return str(code)[:64]
    if isinstance(exc, ValueError) and re.fullmatch(r"[a-z_]{1,64}", str(exc)):
        return str(exc)
    return type(exc).__name__


def validate_evaluation(value, data, concept_context=()):
    result = Evaluation.model_validate(value).model_dump()
    expected = {(item["attempt_id"], item["question_id"]): item for item in data.get("items", [])}
    actual = [(item["attempt_id"], item["question_id"]) for item in result["question_comments"]]
    if len(actual) != len(set(actual)) or set(actual) != set(expected):
        raise ValueError("evaluation_question_coverage")
    expected_concepts = {int(item["concept_id"]) for item in concept_context}
    actual_concepts = [item["concept_id"] for item in result["concepts"]]
    if (len(actual_concepts) != len(set(actual_concepts))
            or not set(actual_concepts) <= expected_concepts
            or (not expected_concepts and actual_concepts)):
        raise ValueError("evaluation_concept_coverage")
    order = {key: index for index, key in enumerate(expected)}
    result["question_comments"].sort(key=lambda item: order[item["attempt_id"], item["question_id"]])
    for item in result["question_comments"]:
        evidence = expected[item["attempt_id"], item["question_id"]]
        score = item["essay_score_proposal"]
        if evidence["type"] == "essay" and evidence.get("score") is None and score is None:
            raise ValueError("evaluation_missing_essay_proposal")
        if score is not None and (evidence["type"] != "essay" or not math.isfinite(score) or not 0 <= score <= float(evidence["points"])):
            raise ValueError("evaluation_score_range")
    if data.get("attempt_count", 1) < 2 and result["trend"] is not None:
        raise ValueError("evaluation_insufficient_trend")
    for field in ("strengths", "weaknesses", "suggestions", "learning_path"):
        if any(not text.strip() or len(text) > 2000 for text in result[field]):
            raise ValueError("evaluation_text")
    return result


def essay_proposal(item):
    if "rule_score" in item:
        return item["rule_score"]
    return rule_score(item.get("prompt"), item.get("answer"), item.get("reference_answer"), item["points"])


# Rule-based feedback follows the session language (User Story LN-11). Vietnamese
# stays the default so callers without a session keep their previous output.
RULE_TEXT = {
    "vi": {
        "uncovered": "Chưa có câu hỏi phù hợp để đánh giá khái niệm này.",
        "uncovered_next": "Bổ sung câu hỏi hoặc chọn lại khái niệm ở lần luyện sau.",
        "below": "Tỷ lệ đạt {pct:.2f}% thấp hơn mục tiêu {target:.2f}%.",
        "below_next": "Ôn lại khái niệm và làm thêm câu hỏi có bằng chứng.",
        "met": "Tỷ lệ đạt {pct:.2f}% đạt mục tiêu.",
        "full": "Đã đạt điểm tối đa theo kết quả chấm.",
        "not_full": "Đối chiếu câu trả lời với đáp án và rubric; luyện lại phần chưa đạt.",
        "essay_note": " Điểm tự luận theo quy tắc chỉ là đề xuất, cần đối chiếu rubric.",
        "trend": "Điểm bài đầu {first:.2f}%, bài gần nhất {last:.2f}% (chênh lệch {delta:+.2f} điểm phần trăm).",
        "summary": "Đã tổng hợp {count} bài. {correct}/{total} câu trong dữ liệu chi tiết đạt điểm tối đa. "
                   "Đánh giá dự phòng theo quy tắc; chưa xác nhận chất lượng bởi mô hình thực.",
        "strength": "Có bằng chứng đạt điểm tối đa ở {correct} câu.",
        "strength_none": "Đã hoàn thành bài và có dữ liệu để bắt đầu ôn tập.",
        "weakness": "Cần rà soát {missed} câu chưa đạt tối đa.",
        "weakness_none": "Tiếp tục kiểm tra khả năng vận dụng ở bài khác.",
        "suggestion": "Mở từng câu chưa đạt, đối chiếu đáp án và làm lại với dữ liệu khác.",
        "path": ["Ôn khái niệm có tỷ lệ thấp trong bảng CLO/chủ đề.", "Luyện từ Dễ đến Vừa rồi Khó, sau đó làm bài mới."],
        "recurring": "{concept}: chưa đạt điểm tối đa ở {attempts} bài, cần luyện lại.",
        "weak": "{label}: tỷ lệ điểm {pct:.2f}%.",
        "step": "Bước {n}: ôn {label}, làm một bài mới và đối chiếu lỗi còn lặp lại.",
    },
    "en": {
        "uncovered": "No suitable question was available to assess this concept.",
        "uncovered_next": "Add questions or choose this concept again in the next practice.",
        "below": "Score rate {pct:.2f}% is below the {target:.2f}% target.",
        "below_next": "Review the concept and answer more questions that give evidence.",
        "met": "Score rate {pct:.2f}% meets the target.",
        "full": "Full marks according to the grading result.",
        "not_full": "Compare your answer with the answer key and rubric; practise the part you missed.",
        "essay_note": " The rule-based essay score is only a proposal and must be checked against the rubric.",
        "trend": "First test {first:.2f}%, latest test {last:.2f}% (change {delta:+.2f} percentage points).",
        "summary": "Summarised {count} test(s). {correct}/{total} questions in the detailed data have full marks. "
                   "Rule-based fallback evaluation; its quality has not been confirmed by a real model.",
        "strength": "Full marks are evidenced on {correct} question(s).",
        "strength_none": "The test is complete and provides data to start revising.",
        "weakness": "Review the {missed} question(s) without full marks.",
        "weakness_none": "Keep checking how you apply the concepts in another test.",
        "suggestion": "Open each question without full marks, compare it with the answer key and redo it with other data.",
        "path": ["Review the concepts with low rates in the CLO/topic table.", "Practise from Easy to Medium to Hard, then take a new test."],
        "recurring": "{concept}: no full marks in {attempts} test(s); practise it again.",
        "weak": "{label}: score rate {pct:.2f}%.",
        "step": "Step {n}: review {label}, take a new test and check which mistakes repeat.",
    },
}


def feedback_locale(locale):
    return "en" if str(locale or "").lower().startswith("en") else "vi"


def _concept_notes(concept_context, text=RULE_TEXT["vi"]):
    notes = []
    for item in concept_context:
        pct, target = item.get("competency_pct"), item.get("target_pct")
        covered = item.get("covered", True)
        strength = weakness = recommendation = None
        if not covered or pct is None:
            weakness = text["uncovered"]
            recommendation = text["uncovered_next"]
        elif target is not None and float(pct) < float(target):
            weakness = text["below"].format(pct=float(pct), target=float(target))
            recommendation = text["below_next"]
        else:
            strength = text["met"].format(pct=float(pct))
        notes.append({"concept_id": item["concept_id"], "strength": strength,
                      "weakness": weakness, "recommendation": recommendation})
    return notes


def _percentage(earned, possible):
    return float((earned / possible * 100).quantize(Decimal(".01"), rounding=ROUND_HALF_UP)) if possible else 0


def prompt_view(data):
    """Return the evidence the evaluator sees, with totals over graded answers only.

    An ungraded essay (score=None) used to count as 0 of its points, so the
    model quoted a total such as 12/17 even though it then proposed full marks
    and the published result was 17/17. The stored data and its hash are not
    changed; only attempt evidence with an ungraded essay is rewritten.
    """
    pending = [item for item in data.get("items", []) if item.get("type") == "essay" and item.get("score") is None]
    if data.get("mode") != "attempt" or not pending:
        return data
    view = deepcopy(data)

    def remove(row, amount):
        possible = Decimal(str(row["possible"])) - amount
        row["possible"] = str(possible)
        row["percentage"] = _percentage(Decimal(str(row["earned"])), possible)

    points = sum((Decimal(str(item["points"])) for item in pending), Decimal(0))
    if view.get("score"):
        remove(view["score"], points)
    if view.get("history"):
        remove(view["history"][-1], points)
    for item in pending:
        labels = {"clo": item.get("clo", []), "topic": item.get("topics", []), "difficulty": [item.get("difficulty")]}
        for dimension, keys in labels.items():
            for row in view.get("dimensions", {}).get(dimension, []):
                if row["label"] in keys:
                    remove(row, Decimal(str(item["points"])))
    view["dimensions"] = {dimension: [row for row in rows if Decimal(str(row["possible"])) > 0]
                          for dimension, rows in view.get("dimensions", {}).items()}
    total_questions = len(view.get("items", []))
    essay_count = sum(1 for item in view.get("items", []) if item.get("type") == "essay")
    auto_graded_count = total_questions - essay_count
    graded_count = total_questions - len(pending)
    view["question_count"] = total_questions
    view["auto_graded_count"] = auto_graded_count
    view["essay_count"] = essay_count
    view["graded_count"] = graded_count
    active_locale = feedback_locale(view.get("locale"))
    if active_locale == "en":
        note = (
            f"This assessment has {total_questions} questions total ({graded_count} already scored + "
            f"{len(pending)} essay question(s) with score=null). score, history and dimensions currently "
            f"reflect only the {graded_count} scored questions. essay_score_proposal is recorded "
            f"as the essay score: always state {total_questions} total questions and add essay_score_proposal "
            "to earned and the essay points to possible."
        )
    else:
        note = (
            f"Bài đánh giá có tổng cộng {total_questions} câu ({graded_count} câu đã chấm + "
            f"{len(pending)} câu tự luận có score=null). score, history và dimensions chưa gồm câu tự luận "
            "có score=null. essay_score_proposal được ghi nhận làm điểm của câu đó: khi nêu quy mô bài hãy "
            f"nêu đủ {total_questions} câu và cộng essay_score_proposal vào earned, points của câu đó vào possible."
        )
    view["ungraded_essays"] = {
        "count": len(pending),
        "points": str(points),
        "total_questions": total_questions,
        "auto_graded_count": auto_graded_count,
        "essay_count": essay_count,
        "note": note,
    }
    return view


def rule_evaluation(data, concept_context=(), locale="vi"):
    text = RULE_TEXT[feedback_locale(locale)]
    data = deepcopy(data)
    # Pending essays are proposed here; comments must use those same points.
    for item in data.get("items", []):
        if item["type"] == "essay" and item.get("score") is None:
            proposal = essay_proposal(item)
            item["score"] = proposal
            labels = {"clo": item.get("clo", []), "topic": item.get("topics", []), "difficulty": [item.get("difficulty")]}
            for dimension, keys in labels.items():
                for row in data.get("dimensions", {}).get(dimension, []):
                    if row["label"] in keys:
                        earned = Decimal(str(row["earned"])) + Decimal(str(proposal))
                        row["earned"] = str(earned)
                        possible = Decimal(str(row["possible"]))
                        row["percentage"] = float((earned/possible*100).quantize(Decimal(".01"), rounding=ROUND_HALF_UP)) if possible else 0
    comments = []
    correct, total = 0, len(data.get("items", []))
    for item in data.get("items", []):
        score = float(item.get("score") or 0)
        full = item.get("score") is not None and score >= float(item["points"])
        correct += full
        essay = item["type"] == "essay"
        comments.append(dict(attempt_id=item["attempt_id"], question_id=item["question_id"],
            comment=(text["full"] if full else text["not_full"]) + (text["essay_note"] if essay else ""),
            essay_score_proposal=score if essay else None))
    count = data.get("attempt_count", 1)
    trend = None
    history = data.get("history", [])
    if count >= 2:
        first, last = float(history[0].get("percentage", 0)), float(history[-1].get("percentage", 0))
        trend = text["trend"].format(first=first, last=last, delta=last - first)
    result = dict(summary=text["summary"].format(count=count, correct=correct, total=total),
        question_comments=comments,
        concepts=_concept_notes(concept_context, text),
        strengths=[text["strength"].format(correct=correct) if correct else text["strength_none"]],
        weaknesses=[text["weakness"].format(missed=total - correct) if total > correct else text["weakness_none"]],
        suggestions=[text["suggestion"]],
        learning_path=list(text["path"]),
        trend=trend)
    recurring = data.get("recurring_weaknesses", [])
    weak = sorted((item for rows in data.get("dimensions", {}).values() for item in rows if item["percentage"] < 70), key=lambda item: (item["percentage"], item["label"]))
    if recurring:
        result["weaknesses"] = [text["recurring"].format(concept=item["concept"], attempts=item["attempts"]) for item in recurring[:8]]
    elif weak:
        result["weaknesses"] = [text["weak"].format(label=item["label"], pct=item["percentage"]) for item in weak[:8]]
    if weak:
        result["learning_path"] = [text["step"].format(n=i + 1, label=item["label"]) for i, item in enumerate(weak[:5])]
    return validate_evaluation(result, data, concept_context)


_EN_QUESTION_LABEL_RE = re.compile(r"\b[Cc]âu(?:\s+hỏi)?\s+(\d+)\b")


def _normalize_question_labels(evaluation, locale):
    """Ensure English AI narratives never leak Vietnamese 'Câu n' labels."""
    if feedback_locale(locale) != "en" or not isinstance(evaluation, dict):
        return evaluation

    def _fix(text, max_len):
        if not isinstance(text, str):
            return text
        updated = _EN_QUESTION_LABEL_RE.sub(r"Question \1", text)
        return updated[:max_len] if len(updated) > max_len else updated

    result = deepcopy(evaluation)
    result["summary"] = _fix(result.get("summary"), 3000)
    if result.get("trend") is not None:
        result["trend"] = _fix(result["trend"], 2000)
    for field in ("strengths", "weaknesses", "suggestions", "learning_path"):
        result[field] = [_fix(text, 2000) for text in result.get(field, [])]
    for item in result.get("question_comments", []):
        item["comment"] = _fix(item.get("comment"), 2000)
    for concept in result.get("concepts", []):
        for key in ("strength", "weakness", "recommendation"):
            if concept.get(key) is not None:
                concept[key] = _fix(concept[key], 2000)
    return result


def evaluate(data, llm=None, *, settings=None, force_fallback=False, concept_context=(), locale="vi"):
    data = sanitize_data(data)  # prompt data, prompt hash and wire content stay identical
    blocked = set()
    for item in data.get("items", []):
        if item["type"] == "essay" and (item.get("score") is None or item.get("prompt_only")):
            duplicate = item.get("prompt_only")
            if duplicate is None:
                duplicate = repeats_prompt(item.get("prompt"), item.get("answer"))
            if duplicate:
                blocked.add(item["attempt_id"])
                item["score"] = "0"
    provider_data = deepcopy(data)
    for item in provider_data.get("items", []):
        item.pop("rule_score", None)
    prompt = build_prompt(prompt_view(provider_data), concept_context=concept_context, locale=locale)
    started = time.monotonic()
    fallback, status, reason = True, "rules", "not_configured"
    try:
        delay = getattr(settings, "evaluation_fake_delay_seconds", 0)
        if delay and not force_fallback:
            time.sleep(delay)
        if getattr(settings, "evaluation_fake_error", False):
            raise ValueError("fake_provider_error")
        if not force_fallback and llm and llm.is_configured():
            system_msg = (
                "You are the Evaluator. Return only JSON matching the schema and evidence, written strictly in English."
                if feedback_locale(locale) == "en"
                else "Bạn là Evaluator. Chỉ trả JSON theo schema và bằng chứng, viết toàn bộ nhận xét bằng tiếng Việt."
            )
            result = llm.generate_structured("attempt_evaluation",
                [ChatMessage("system", system_msg),
                 ChatMessage("user", prompt.prompt)],
                json_schema={"name": "evaluation", "strict": True, "schema": Evaluation.model_json_schema()},
                validator=lambda value: validate_evaluation(_normalize_question_labels(value, locale), data, concept_context),
                max_tokens=8000,
                sanitize_messages=False)  # data was sanitized before build; hash must match the wire prompt
            result = validate_evaluation(_normalize_question_labels(result, locale), data, concept_context)
            fallback, status, reason = False, "ok", None
        elif force_fallback:
            result, reason = rule_evaluation(data, concept_context, locale), "forced"
        else:
            result = rule_evaluation(data, concept_context, locale)
    except Exception as exc:
        result, status, reason = rule_evaluation(data, concept_context, locale), "provider_or_validation_failed", failure_reason(exc)
    for comment in result["question_comments"]:
        if comment["attempt_id"] in blocked:
            comment.update(essay_score_proposal=0.0, comment=feedback(feedback_locale(locale)))
    LOG.info("ai_call role=evaluator hash=%s duration_ms=%d status=%s fallback=%s reason=%s",
             prompt.prompt_hash, (time.monotonic() - started) * 1000, status, fallback, reason or "-")
    return {"evaluation": result, "prompt_hash": prompt.prompt_hash,
            "builder_fallback": prompt.fallback_used, "evaluator_fallback": fallback}
