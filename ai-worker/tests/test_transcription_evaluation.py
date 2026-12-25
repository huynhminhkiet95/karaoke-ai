import unittest

from app.evaluate_transcription import transcript_metrics


class TranscriptionEvaluationTests(unittest.TestCase):
    def test_distinguishes_accent_errors_from_content_errors(self) -> None:
        exact = transcript_metrics("Mình yêu tiếng Việt", "Mình yêu tiếng Việt")
        accent_error = transcript_metrics("Mình yêu tiếng Việt", "Minh yeu tieng Viet")
        content_error = transcript_metrics("Mình yêu tiếng Việt", "Mình nghe tiếng Việt")

        self.assertEqual(0.0, exact["wer"])
        self.assertEqual(0.0, exact["cer"])
        self.assertGreater(accent_error["cer"], 0.0)
        self.assertGreater(accent_error["wer"], 0.0)
        self.assertGreater(accent_error["diacritic_cer_delta"], 0.0)
        self.assertGreater(content_error["wer"], 0.0)
        self.assertGreater(content_error["cer"], 0.0)


if __name__ == "__main__":
    unittest.main()
