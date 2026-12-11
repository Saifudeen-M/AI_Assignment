"""Presidio wrapper shared by the guard service and the calibration script.

No API key is needed. Presidio and spaCy run locally.
"""

import re

from presidio_analyzer import AnalyzerEngine, Pattern, PatternRecognizer
from presidio_analyzer.nlp_engine import NlpEngineProvider

SCORE_THRESHOLD = 0.5

# Credentials. These are never sent to an outside service, never restored into an answer, and
# always masked in answers, even when the same text appears in a source passage.
SECRET_PATTERNS = [
    Pattern("groq_key", r"\bgsk_[A-Za-z0-9]{20,}\b", 0.9),
    Pattern("jina_key", r"\bjina_[A-Za-z0-9]{20,}\b", 0.9),
    Pattern("openai_style_key", r"\bsk-[A-Za-z0-9_\-]{16,}\b", 0.9),
    Pattern("aws_access_key", r"\bAKIA[0-9A-Z]{16}\b", 0.9),
    Pattern("github_token", r"\bgh[pousr]_[A-Za-z0-9]{30,}\b", 0.9),
    Pattern("jwt", r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b", 0.85),
    Pattern(
        "private_key",
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)",
        0.95,
    ),
    # "password: x", "api_key = x". Only with a separator, so plain sentences are not masked.
    Pattern(
        "assigned_secret",
        r"(?i)\b(?:api[_ -]?key|secret|access[_ -]?token|auth[_ -]?token|password|passwd|client[_ -]?secret)\b\s*[:=]\s*['\"]?[^\s'\"]{6,}",
        0.7,
    ),
]
SECRET_RECOGNIZER = PatternRecognizer(supported_entity="SECRET", patterns=SECRET_PATTERNS)

# Personal identifiers only. DATE_TIME and URL are left out on purpose: masking "48 hours" or
# a deadline would break document questions, and those detections are noisy.
ENTITIES = [
    "PERSON",
    "EMAIL_ADDRESS",
    "PHONE_NUMBER",
    "CREDIT_CARD",
    "IBAN_CODE",
    "IP_ADDRESS",
    "US_SSN",
    "US_BANK_NUMBER",
    "US_PASSPORT",
    "US_DRIVER_LICENSE",
    "UK_NHS",
    "SECRET",
]

_provider = NlpEngineProvider(
    nlp_configuration={
        "nlp_engine_name": "spacy",
        "models": [{"lang_code": "en", "model_name": "en_core_web_sm"}],
    }
)
_analyzer = AnalyzerEngine(nlp_engine=_provider.create_engine(), supported_languages=["en"])
_analyzer.registry.add_recognizer(SECRET_RECOGNIZER)


def _find(text: str):
    results = _analyzer.analyze(
        text=text, language="en", entities=ENTITIES, score_threshold=SCORE_THRESHOLD
    )
    # Presidio can return overlapping spans (for example PERSON and a URL). Keep the strongest, longest ones.
    results.sort(key=lambda r: (-r.score, -(r.end - r.start)))
    kept = []
    for r in results:
        if all(r.end <= k.start or r.start >= k.end for k in kept):
            kept.append(r)
    kept = [_extend_name(text, r) for r in kept]
    return sorted(kept, key=lambda r: r.start)


class _Span:
    """Minimal stand-in for a Presidio result, used after a span has been widened."""

    def __init__(self, entity_type, start, end, score):
        self.entity_type, self.start, self.end, self.score = entity_type, start, end, score


def _extend_name(text: str, r):
    """
    The small English model often tags only the first word of a name ("Jane" in "Jane Doe").
    A surname left in the text would reach the LLM, so a PERSON span also takes the capitalised
    words that directly follow it. Over-masking is safer than leaking a surname.
    """
    if r.entity_type != "PERSON":
        return r
    end = r.end
    while True:
        m = re.match(r" ([A-Z][a-zA-Z'\-]+)", text[end:])
        if not m:
            break
        end += m.end()
    if end == r.end:
        return r
    return _Span(r.entity_type, r.start, end, r.score)


def scan(text: str):
    """Returns the detected personal-data spans. Text is not changed."""
    return [
        {"type": r.entity_type, "start": r.start, "end": r.end, "score": round(r.score, 3)}
        for r in _find(text)
    ]


def _propagate_names(texts: list[str], found: list[list]):
    """
    The NER model misses some names depending on the sentence. If a person name is detected
    anywhere in the batch, every other exact occurrence of that name in the batch is masked too.
    """
    names = {
        t[r.start : r.end]
        for t, rs in zip(texts, found)
        for r in rs
        if r.entity_type == "PERSON"
    }
    if not names:
        return found
    ordered = sorted(names, key=len, reverse=True)
    out = []
    for text, spans in zip(texts, found):
        extra = []
        for name in ordered:
            for m in re.finditer(r"(?<![A-Za-z])" + re.escape(name) + r"(?![A-Za-z])", text):
                extra.append(_Span("PERSON", m.start(), m.end(), 1.0))
        out.append(_resolve(spans + extra))
    return out


def _resolve(spans: list):
    """Keeps the longest non-overlapping spans, in position order."""
    kept = []
    for r in sorted(spans, key=lambda r: -(r.end - r.start)):
        if all(r.end <= k.start or r.start >= k.end for k in kept):
            kept.append(r)
    return sorted(kept, key=lambda r: r.start)


# Plain-language labels used for embeddings. The value is removed, but the meaning stays, so a
# question about a "phone number" still matches a chunk that had one.
NATURAL_LABELS = {
    "PERSON": "person name",
    "EMAIL_ADDRESS": "email address",
    "PHONE_NUMBER": "phone number",
    "CREDIT_CARD": "card number",
    "IBAN_CODE": "bank account number",
    "US_BANK_NUMBER": "bank account number",
    "IP_ADDRESS": "IP address",
    "US_SSN": "social security number",
    "US_PASSPORT": "passport number",
    "US_DRIVER_LICENSE": "driver license number",
    "UK_NHS": "health number",
    "SECRET": "secret value",
}


def anonymize_batch(texts: list[str], natural: bool = False):
    """
    Replaces each personal-data span.

    natural=False: numbered tokens such as <PERSON_1>. The same original value always gets the same
        token within one batch. Returns (masked_texts, mapping), where mapping maps token -> original,
        so the text can be restored after an LLM call.
    natural=True: plain-language labels such as "person name" (for embeddings). No mapping is kept.
    """
    mapping: dict[str, str] = {}
    token_for: dict[tuple[str, str], str] = {}
    counters: dict[str, int] = {}
    masked_out: list[str] = []

    found = _propagate_names(texts, [_find(t) for t in texts])

    for text, spans in zip(texts, found):
        masked = text
        for r in sorted(spans, key=lambda r: r.start, reverse=True):
            if r.entity_type == "SECRET":
                # Never tokenised, so no mapping exists that could restore it.
                replacement = "<SECRET>" if not natural else NATURAL_LABELS["SECRET"]
            elif natural:
                replacement = NATURAL_LABELS.get(r.entity_type, "personal detail")
            else:
                original = text[r.start : r.end]
                key = (r.entity_type, original)
                if key not in token_for:
                    counters[r.entity_type] = counters.get(r.entity_type, 0) + 1
                    token = f"<{r.entity_type}_{counters[r.entity_type]}>"
                    token_for[key] = token
                    mapping[token] = original
                replacement = token_for[key]
            masked = masked[: r.start] + replacement + masked[r.end :]
        masked_out.append(masked)

    return masked_out, mapping
