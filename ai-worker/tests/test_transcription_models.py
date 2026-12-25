import unittest
import sys
import types
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from app.main import Job, build_transformers_pipeline, transcribe_faster_whisper, transcribe_transformers


class TranscriptionModelTests(unittest.TestCase):
    def test_transformer_pipeline_uses_single_30_second_vietnamese_model_chunks(self) -> None:
        import torch

        create_pipeline = Mock(return_value=Mock())
        transformers = types.ModuleType("transformers")
        transformers.pipeline = create_pipeline
        with patch.dict(sys.modules, {"transformers": transformers}):
            recognizer = build_transformers_pipeline("model-id", "cuda")

        self.assertIs(recognizer, create_pipeline.return_value)
        create_pipeline.assert_called_once_with(
            "automatic-speech-recognition",
            model="model-id",
            tokenizer="model-id",
            chunk_length_s=30,
            batch_size=1,
            device=0,
            torch_dtype=torch.float16,
        )

    def test_faster_whisper_is_pinned_to_vietnamese_transcription_and_filters_non_speech(self) -> None:
        vocal_word = SimpleNamespace(word=" Mình", start=0.1, end=0.4)
        segments = [
            SimpleNamespace(
                text=" Mình đi",
                start=0.1,
                end=0.9,
                words=[vocal_word],
                no_speech_prob=0.05,
                avg_logprob=-0.2,
            ),
            SimpleNamespace(
                text=" repeat",
                start=4.1,
                end=5.0,
                words=[],
                no_speech_prob=0.95,
                avg_logprob=-0.1,
            ),
        ]
        model = Mock()
        model.transcribe.return_value = (iter(segments), None)
        job = Job(id="a" * 36, song_id="b" * 36)

        with (
            patch("app.main.choose_device", return_value="cpu"),
            patch("faster_whisper.WhisperModel", return_value=model) as model_type,
            patch("app.main.transcription_model_name", return_value="base"),
        ):
            result = transcribe_faster_whisper(job, Path("unused.wav"))

        model_type.assert_called_once_with("base", device="cpu", compute_type="int8")
        options = model.transcribe.call_args.kwargs
        self.assertEqual("vi", options["language"])
        self.assertEqual("transcribe", options["task"])
        self.assertTrue(options["vad_filter"])
        self.assertFalse(options["condition_on_previous_text"])
        self.assertEqual(["Mình đi"], [segment.text for segment in result])
        self.assertTrue(result[0].needs_review)
        self.assertIsNotNone(result[0].confidence_score)

    def test_transformers_model_uses_fixed_vi_transcribe_and_word_timestamps(self) -> None:
        job = Job(id="a" * 36, song_id="b" * 36)
        recognizer = Mock(return_value={
            "chunks": [
                {"text": "Mình", "timestamp": (0.1, 0.4)},
                {"text": "đi.", "timestamp": (0.45, 0.8)},
            ]
        })

        with (
            patch("app.main.choose_device", return_value="cpu"),
            patch("app.main.transcription_model_name", return_value="kelvinbksoh/whisper-medium-vietnamese-lyrics-transcription"),
            patch("app.main.build_transformers_pipeline", return_value=recognizer) as build_pipeline,
            patch("app.main.soundfile_duration", return_value=2.0),
            patch("app.main.extract_transcription_chunk") as extract_chunk,
        ):
            result = transcribe_transformers(job, Path("unused.wav"))

        build_pipeline.assert_called_once_with(
            "kelvinbksoh/whisper-medium-vietnamese-lyrics-transcription",
            "cpu",
        )
        options = recognizer.call_args.kwargs
        self.assertEqual("word", options["return_timestamps"])
        self.assertEqual("vi", options["generate_kwargs"]["language"])
        self.assertEqual("transcribe", options["generate_kwargs"]["task"])
        self.assertEqual(0.0, options["generate_kwargs"]["temperature"])
        extract_chunk.assert_called_once()
        self.assertEqual(["Mình đi."], [segment.text for segment in result])
        self.assertEqual([(0.1, 0.8)], [(segment.start, segment.end) for segment in result])
        self.assertEqual(
            [[("Mình", 0.1, 0.4), ("đi.", 0.45, 0.8)]],
            [[(word.text, word.start_time, word.end_time) for word in segment.words] for segment in result],
        )
        self.assertTrue(result[0].needs_review)
        self.assertIsNone(result[0].confidence_score)


if __name__ == "__main__":
    unittest.main()
