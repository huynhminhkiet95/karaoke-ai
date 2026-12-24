import unittest

from app.main import LyricWord, TranscriptionSegment, align_lyrics


class LyricAlignmentTests(unittest.TestCase):
    def test_keeps_whisper_word_timestamps_for_karaoke_highlighting(self) -> None:
        segment = TranscriptionSegment(
            text="Hello world",
            start=0.4,
            end=1.8,
            words=[
                LyricWord("Hello", 0.5, 0.9),
                LyricWord("world", 1.1, 1.6),
            ],
        )

        lyrics = align_lyrics([segment], duration=2.0)

        self.assertEqual((0.5, 1.6), (lyrics[0].start_time, lyrics[0].end_time))
        self.assertEqual(
            [("Hello", 0.5, 0.9), ("world", 1.1, 1.6)],
            [(word.text, word.start_time, word.end_time) for word in lyrics[0].words],
        )

    def test_uses_segment_timestamps_when_whisper_has_no_word_timing(self) -> None:
        segment = TranscriptionSegment(text="No words", start=0.2, end=0.8, words=[])

        lyrics = align_lyrics([segment], duration=2.0)

        self.assertEqual((0.2, 0.8), (lyrics[0].start_time, lyrics[0].end_time))
        self.assertEqual([], lyrics[0].words)


if __name__ == "__main__":
    unittest.main()
