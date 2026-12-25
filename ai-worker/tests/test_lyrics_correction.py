import unittest

from app.lyrics_correction import review_transcription


class LyricsReviewTests(unittest.TestCase):
    def test_does_not_rewrite_text_without_evidence(self) -> None:
        result = review_transcription("Dấu tiếng Việt", 0.94)

        self.assertEqual("Dấu tiếng Việt", result.original_text)
        self.assertEqual(result.original_text, result.corrected_text)
        self.assertFalse(result.needs_review)
        self.assertEqual([], result.alternative_suggestions)

    def test_marks_unknown_confidence_for_human_review(self) -> None:
        result = review_transcription("Lời nhận diện", None)

        self.assertTrue(result.needs_review)
        self.assertIsNone(result.confidence_score)
        self.assertIn("calibrated", result.correction_reason)

    def test_only_returns_distinct_alternatives_from_other_candidates(self) -> None:
        result = review_transcription(
            "Mình đi qua",
            0.81,
            ["Mình đi qua", "Mình đi xa", "  Mình đi xa  "],
        )

        self.assertEqual(["Mình đi xa"], result.alternative_suggestions)
        self.assertTrue(result.needs_review)
        self.assertIn("disagree", result.correction_reason)
        self.assertEqual("Mình đi qua", result.corrected_text)


if __name__ == "__main__":
    unittest.main()
