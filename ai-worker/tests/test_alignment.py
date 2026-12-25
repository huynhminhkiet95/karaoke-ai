import unittest

from app.main import (
    LyricWord,
    TranscriptionSegment,
    align_lyrics,
    attach_alternative_suggestions,
    transformers_chunks_to_segments,
)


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

    def test_preserves_review_metadata_and_alternatives(self) -> None:
        segment = TranscriptionSegment(
            text="Mình đi qua",
            start=0.2,
            end=1.2,
            words=[LyricWord("Mình", 0.2, 0.5)],
            confidence_score=0.61,
            alternative_suggestions=["Mình đi xa"],
            needs_review=True,
            correction_reason="Models disagree.",
        )

        lyric = align_lyrics([segment], duration=2.0)[0]

        self.assertEqual("Mình đi qua", lyric.original_text)
        self.assertEqual("Mình đi qua", lyric.corrected_text)
        self.assertEqual(0.61, lyric.confidence_score)
        self.assertEqual(["Mình đi xa"], lyric.alternative_suggestions)
        self.assertTrue(lyric.needs_review)
        self.assertEqual("Models disagree.", lyric.correction_reason)

    def test_uses_valid_transformer_segment_timestamps_without_inventing_word_times(self) -> None:
        segments = transformers_chunks_to_segments([
            {"text": "Mình đi xa.", "timestamp": (0.1, 0.8)},
            {"text": "lắm rồi", "timestamp": (1.8, 2.0)},
            {"text": "invalid", "timestamp": (None, None)},
        ])

        self.assertEqual(["Mình đi xa.", "lắm rồi"], [item.text for item in segments])
        self.assertEqual((0.1, 0.8), (segments[0].start, segments[0].end))
        self.assertEqual([[], []], [item.words for item in segments])

    def test_groups_word_timestamps_into_short_lyrics_without_changing_times(self) -> None:
        segments = transformers_chunks_to_segments([
            {"text": "Mình", "timestamp": (0.1, 0.4)},
            {"text": " đi", "timestamp": (0.45, 0.6)},
            {"text": " xa.", "timestamp": (0.62, 0.8)},
            {"text": "lắm", "timestamp": (2.0, 2.4)},
        ])

        self.assertEqual(["Mình đi xa.", "lắm"], [segment.text for segment in segments])
        self.assertEqual([(0.1, 0.8), (2.0, 2.4)], [(segment.start, segment.end) for segment in segments])
        self.assertEqual(
            [("Mình", 0.1, 0.4), ("đi", 0.45, 0.6), ("xa.", 0.62, 0.8)],
            [(word.text, word.start_time, word.end_time) for word in segments[0].words],
        )

    def test_applies_chunk_offset_and_keeps_only_owned_overlap_words(self) -> None:
        segments = transformers_chunks_to_segments(
            [
                {"text": "before", "timestamp": (0.5, 0.8)},
                {"text": "owned", "timestamp": (1.2, 1.5)},
                {"text": "after", "timestamp": (2.2, 2.5)},
            ],
            time_offset=26.0,
            include_start_from=27.0,
            include_start_before=28.0,
        )

        self.assertEqual(["owned"], [segment.text for segment in segments])
        self.assertEqual((27.2, 27.5), (segments[0].start, segments[0].end))

    def test_discards_implausibly_dense_repeated_word_timestamps(self) -> None:
        chunks = [
            {"text": "oh", "timestamp": (index * 0.001, index * 0.001 + 0.002)}
            for index in range(8)
        ]

        self.assertEqual([], transformers_chunks_to_segments(chunks))

    def test_discards_hallucinated_text_with_implausible_segment_density(self) -> None:
        segment = {
            "text": " ".join(["oh"] * 542),
            "timestamp": (67.2, 70.8),
        }

        self.assertEqual([], transformers_chunks_to_segments([segment]))

    def test_discards_timestamp_spans_longer_than_lyric_segment_limit(self) -> None:
        chunks = [
            {"text": "ohYeah", "timestamp": (209.98, 219.08)},
            {"text": "gone", "timestamp": (219.08, None)},
            {"text": "next", "timestamp": (220.0, 220.4)},
        ]

        segments = transformers_chunks_to_segments(chunks)

        self.assertEqual(["next"], [segment.text for segment in segments])
        self.assertLessEqual(max(segment.end - segment.start for segment in segments), 6.0)

    def test_discards_long_multiword_chunk_without_fabricating_word_timestamps(self) -> None:
        chunks = [{"text": "A whole long lyric phrase", "timestamp": (10.0, 19.1)}]

        self.assertEqual([], transformers_chunks_to_segments(chunks))

    def test_keeps_unaligned_final_word_text_without_fabricating_word_timing(self) -> None:
        segments = transformers_chunks_to_segments([
            {"text": "Baby", "timestamp": (0.5, 1.2)},
            {"text": "baby", "timestamp": (1.2, 2.1)},
            {"text": "oh", "timestamp": (2.1, None)},
        ])

        self.assertEqual(["Baby baby oh"], [segment.text for segment in segments])
        self.assertEqual((0.5, 2.1), (segments[0].start, segments[0].end))
        self.assertEqual(["Baby", "baby"], [word.text for word in segments[0].words])

    def test_model_disagreement_adds_real_candidate_as_review_alternative(self) -> None:
        primary = [TranscriptionSegment("Mình đi qua", 0.0, 1.0, [], 0.8, needs_review=False)]
        comparison = [TranscriptionSegment("Mình đi xa", 0.1, 0.9, [], 0.9)]

        attach_alternative_suggestions(primary, comparison)

        self.assertEqual(["Mình đi xa"], primary[0].alternative_suggestions)
        self.assertTrue(primary[0].needs_review)


if __name__ == "__main__":
    unittest.main()
