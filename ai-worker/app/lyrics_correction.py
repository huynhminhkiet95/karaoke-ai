from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence


@dataclass(frozen=True)
class ReviewResult:
    original_text: str
    corrected_text: str
    confidence_score: float | None
    alternative_suggestions: list[str]
    needs_review: bool
    correction_reason: str | None


def review_transcription(
    original_text: str,
    confidence_score: float | None,
    alternatives: Sequence[str] = (),
    confidence_threshold: float = 0.72,
) -> ReviewResult:
    """Keep ASR output intact; only expose alternative wording actually returned by another model."""
    original = original_text.strip()
    suggestions = list(dict.fromkeys(
        candidate.strip()
        for candidate in alternatives
        if candidate.strip() and candidate.strip().casefold() != original.casefold()
    ))
    reasons: list[str] = []
    if suggestions:
        reasons.append("Transcription models disagree; compare the alternatives with the vocal audio.")
    if confidence_score is None:
        reasons.append("This model does not provide calibrated segment confidence.")
    elif confidence_score < confidence_threshold:
        reasons.append("ASR confidence is below the review threshold.")

    return ReviewResult(
        original_text=original,
        corrected_text=original,
        confidence_score=confidence_score,
        alternative_suggestions=suggestions,
        needs_review=bool(reasons),
        correction_reason=" ".join(reasons) or None,
    )
