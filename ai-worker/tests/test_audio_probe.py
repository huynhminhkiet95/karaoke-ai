import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from app.main import Job, probe_duration, run_command


class AudioProbeTests(unittest.IsolatedAsyncioTestCase):
    async def test_probe_reads_ffprobe_json_from_stdout(self) -> None:
        class FakeProcess:
            returncode = 0

            async def communicate(self) -> tuple[bytes, bytes]:
                return b'{"format":{"duration":"12.5"}}', b""

        job = Job(id="a" * 36, song_id="b" * 36)
        with patch("app.main.asyncio.create_subprocess_exec", new_callable=AsyncMock) as spawn:
            spawn.return_value = FakeProcess()
            duration = await probe_duration(job, Path("sample.wav"))

        self.assertEqual(12.5, duration)

    async def test_command_error_keeps_stderr_diagnostic(self) -> None:
        class FakeProcess:
            returncode = 1

            async def communicate(self) -> tuple[bytes, bytes]:
                return b"", b"invalid media"

        job = Job(id="a" * 36, song_id="b" * 36)
        with patch("app.main.asyncio.create_subprocess_exec", new_callable=AsyncMock) as spawn:
            spawn.return_value = FakeProcess()
            with self.assertRaisesRegex(RuntimeError, "invalid media"):
                await run_command(job, "ffprobe", "sample.wav", timeout=1)


class DemucsBackendTests(unittest.TestCase):
    def test_torchaudio_has_a_backend_for_demucs_output(self) -> None:
        import torchaudio

        self.assertIn("soundfile", torchaudio.list_audio_backends())


if __name__ == "__main__":
    unittest.main()
