"""Compare the full submission with its prompt before provider truncation."""
import re
import unicodedata
from decimal import Decimal, ROUND_HALF_UP


def tokens(text):
    normalized = unicodedata.normalize("NFKD", (text or "").casefold()).replace("đ", "d")
    return re.findall(r"[^\W_]+", "".join(
        c for c in normalized if unicodedata.category(c) not in {"Mn", "Cf"}))


def repeats_prompt(prompt, answer):
    question, response = tokens(prompt), tokens(answer)
    if not response:
        return True
    if not question:
        return False
    if response == question:
        return True
    # Short questions may have only one surviving bigram after a single edit.
    if (3 <= len(question) == len(response) <= 5 and question[0] == response[0]
            and question[0] in {"what", "how", "why", "explain", "describe", "define", "hay", "neu", "giai"}
            and sum(a != b for a, b in zip(question, response)) == 1):
        return True
    # Preserve short answers such as a single key name. For longer answers,
    # require copied phrases as well as very little independent vocabulary.
    if len(response) < 5:
        return (len(question) >= 2 and response[:len(question)] == question
                and len(response) == len(question) + 1)
    pairs = set(zip(question, question[1:]))
    copied = sum(pair in pairs for pair in zip(response, response[1:]))
    novel = set(response) - set(question)
    return len(novel) <= min(3, max(1, len(response) // 4)) and copied >= .5 * (len(response) - 1)


def repeats_question(prompt, answer, snapshot=None):
    """Check the original and translations frozen when the question was served."""
    snapshot = snapshot or {}
    prompts = {prompt, snapshot.get("prompt")}
    prompts.update(entry.get("prompt") for entry in (snapshot.get("localized_content") or {}).values()
                   if isinstance(entry, dict))
    if not any(prompts):
        return not tokens(answer)
    return any(repeats_prompt(text, answer) for text in prompts if text)


def rule_score(prompt, answer, reference, points, *, prompt_only=None):
    if prompt_only is None:
        prompt_only = repeats_prompt(prompt, answer)
    if prompt_only:
        return 0.0
    expected, submitted = tokens(reference), tokens(answer)
    if not expected:
        return 0.0
    if " ".join(answer.casefold().split()) == " ".join(reference.casefold().split()):
        return float(points)
    # A keyword from the question is never independent evidence.
    common = {"the", "and", "for", "that", "with", "from", "this", "are", "can",
              "cua", "cho", "mot", "cac", "trong", "nhung", "duoc", "voi", "khi"}
    terms = {word for word in expected if len(word) >= 3} - set(tokens(prompt)) - common
    matches = terms.intersection(submitted)
    if len(matches) < 2:
        return 0.0
    ratio = Decimal(".8") * len(matches) / len(terms)
    return float((Decimal(str(points)) * ratio).quantize(Decimal(".01"), rounding=ROUND_HALF_UP))


def feedback(locale):
    if locale == "vi":
        return "Chưa có nội dung trả lời riêng. Hãy giải thích bằng lời của bạn hoặc đưa ra ví dụ."
    return "No independent answer was found. Explain the concept in your own words or give an example."
