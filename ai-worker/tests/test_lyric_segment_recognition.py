import io
import shutil
import tempfile
import wave
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException, UploadFile

from app import main


class LyricSegmentRecognitionTests(unittest.IsolatedAsyncioTestCase):
    def test_recognition_window_must_be_finite_and_at_most_thirty_seconds(self) -> None:
        self.assertEqual(4.5, main.validate_recognition_window(1.5, 6.0))
        for start, end in [(-1.0, 1.0), (2.0, 2.0), (0.0, 30.1), (float("nan"), 1.0)]:
            with self.subTest(start=start, end=end), self.assertRaises(HTTPException):
                main.validate_recognition_window(start, end)

    async def test_recognizes_only_the_selected_audio_window(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            upload = UploadFile(
                file=io.BytesIO(b"RIFF" + (4).to_bytes(4, "little") + b"WAVE"),
                filename="vocal.wav",
            )

            async def create_clip(_job, *command, **_kwargs):
                path = Path(command[-1])
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"audio")

            async def transcribe(_function, _job, _path, _compare_models):
                return [SimpleNamespace(text="  Em mãi bên nhau  ")]

            with (
                patch("app.main.DATA_DIR", Path(directory)),
                patch("app.main.run_command", new_callable=AsyncMock, side_effect=create_clip) as ffmpeg,
                patch("app.main.asyncio.to_thread", new_callable=AsyncMock, side_effect=transcribe),
                patch("app.main.transcription_model_name", return_value="test-model"),
            ):
                result = await main.recognize_lyric_segment(upload, 2.25, 7.75)

        self.assertEqual("Em mãi bên nhau", result["recognized_text"])
        self.assertEqual("test-model", result["model"])
        self.assertEqual("vi", result["language"])
        self.assertEqual("2.250000", ffmpeg.call_args.args[7])
        self.assertEqual("5.500000", ffmpeg.call_args.args[9])

    @unittest.skipUnless(shutil.which("ffmpeg"), "FFmpeg is installed in the worker container.")
    async def test_ffmpeg_crops_the_selected_interval_before_recognition(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            source_path = Path(directory) / "source.wav"
            with wave.open(str(source_path), "wb") as source:
                source.setnchannels(1)
                source.setsampwidth(2)
                source.setframerate(16000)
                source.writeframes(b"\0\0" * 16000 * 10)
            upload = UploadFile(file=io.BytesIO(source_path.read_bytes()), filename="vocal.wav")

            async def recognize(_function, _job, clip_path, _compare_models):
                self.assertTrue(clip_path.is_file())
                self.assertGreater(clip_path.stat().st_size, 16000 * 2 * 5)
                self.assertLess(clip_path.stat().st_size, 16000 * 2 * 6)
                return [SimpleNamespace(text="  đoạn được chọn  ")]

            with (
                patch("app.main.DATA_DIR", Path(directory)),
                patch("app.main.asyncio.to_thread", new_callable=AsyncMock, side_effect=recognize),
                patch("app.main.transcription_model_name", return_value="test-model"),
            ):
                result = await main.recognize_lyric_segment(upload, 2.25, 7.75)

        self.assertEqual("đoạn được chọn", result["recognized_text"])


if __name__ == "__main__":
    unittest.main()
