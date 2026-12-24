from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
logger = logging.getLogger("karaoke-worker")

DATA_DIR = Path(os.getenv("WORKER_DATA_DIR", "/data")).resolve()
MAX_UPLOAD_BYTES = 512 * 1024 * 1024
ALLOWED_EXTENSIONS = {".wav", ".mp3", ".flac", ".m4a", ".aac", ".ogg", ".webm"}
WORKER_ID_PATTERN = re.compile(r"^[0-9a-fA-F-]{36}$")
STEPS = {
    "Audio source validation": 5,
    "Audio preparation": 15,
    "AI vocal separation": 55,
    "Lyrics recognition": 80,
    "Lyrics alignment": 95,
    "Final karaoke generation": 99,
}


@dataclass
class Lyric:
    text: str
    start_time: float
    end_time: float
    words: list[LyricWord] = field(default_factory=list)


@dataclass
class LyricWord:
    text: str
    start_time: float
    end_time: float


@dataclass
class TranscriptionSegment:
    text: str
    start: float
    end: float
    words: list[LyricWord]


@dataclass
class Job:
    id: str
    song_id: str
    status: str = "queued"
    progress: int = 0
    current_step: str = "Queued"
    error_message: str | None = None
    output: dict[str, Any] | None = None
    source_path: str | None = None
    result_dir: str | None = None
    cancel_requested: bool = False
    process: asyncio.subprocess.Process | None = field(default=None, repr=False)

    def public(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "song_id": self.song_id,
            "status": self.status,
            "progress": self.progress,
            "current_step": self.current_step,
            "error_message": self.error_message,
            "output": self.output,
        }


jobs: dict[str, Job] = {}
job_queue: asyncio.Queue[str] = asyncio.Queue(maxsize=100)
active_job_id: str | None = None
worker_task: asyncio.Task[None] | None = None
app = FastAPI(
    title="AI Karaoke Processing Worker",
    version="1.0.0",
    description="Internal audio separation and transcription service. Not exposed to the browser.",
)


@app.on_event("startup")
async def start_worker() -> None:
    global worker_task
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    worker_task = asyncio.create_task(process_queue(), name="karaoke-ai-queue")


@app.on_event("shutdown")
async def stop_worker() -> None:
    if worker_task is not None:
        worker_task.cancel()
        try:
            await worker_task
        except asyncio.CancelledError:
            pass


@app.get("/worker/health")
async def health() -> dict[str, Any]:
    try:
        import torch

        cuda_available = torch.cuda.is_available()
        free_bytes = torch.cuda.mem_get_info()[0] if cuda_available else 0
        return {
            "status": "healthy",
            "cuda_available": cuda_available,
            "cuda_free_bytes": free_bytes,
            "device": choose_device(),
            "queue_length": job_queue.qsize(),
        }
    except ImportError:
        return {"status": "healthy", "cuda_available": False, "device": "cpu", "queue_length": job_queue.qsize()}


@app.post("/worker/process", status_code=202)
async def enqueue(
    file: UploadFile = File(...),
    song_id: str = Form(...),
    job_id: str = Form(...),
) -> dict[str, Any]:
    if not WORKER_ID_PATTERN.fullmatch(job_id) or not WORKER_ID_PATTERN.fullmatch(song_id):
        raise HTTPException(status_code=400, detail="Invalid song or job ID.")
    extension = Path(file.filename or "").suffix.lower()
    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(status_code=415, detail="Unsupported audio format.")
    if job_id in jobs:
        raise HTTPException(status_code=409, detail="Job already exists.")

    job_dir = (DATA_DIR / "jobs" / job_id).resolve()
    if not job_dir.is_relative_to(DATA_DIR):
        raise HTTPException(status_code=400, detail="Invalid job path.")
    input_dir = job_dir / "input"
    input_dir.mkdir(parents=True, exist_ok=True)
    source_path = input_dir / f"source{extension}"
    total = 0
    try:
        with source_path.open("xb") as target:
            while chunk := await file.read(1024 * 1024):
                total += len(chunk)
                if total > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="Audio uploads are limited to 512 MiB.")
                target.write(chunk)
        if total == 0 or not valid_header(source_path, extension):
            raise HTTPException(status_code=415, detail="The uploaded file is not a supported audio file.")
        job = Job(id=job_id, song_id=song_id, source_path=str(source_path), result_dir=str(job_dir / "output"))
        jobs[job_id] = job
        job_queue.put_nowait(job_id)
    except (OSError, asyncio.QueueFull) as error:
        shutil.rmtree(job_dir, ignore_errors=True)
        if isinstance(error, asyncio.QueueFull):
            raise HTTPException(status_code=503, detail="The AI processing queue is full.") from error
        raise
    except Exception:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise
    finally:
        await file.close()
    return job.public()


@app.get("/worker/jobs/{job_id}")
async def get_job(job_id: str) -> dict[str, Any]:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Worker job not found.")
    return job.public()


@app.post("/worker/jobs/{job_id}/cancel")
async def cancel_job(job_id: str) -> dict[str, Any]:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Worker job not found.")
    if job.status in {"completed", "failed", "cancelled"}:
        raise HTTPException(status_code=409, detail="Worker job has already finished.")
    job.cancel_requested = True
    if job.process is not None and job.process.returncode is None:
        job.process.terminate()
    return job.public()


@app.get("/worker/jobs/{job_id}/tracks/{track_type}")
async def get_track(job_id: str, track_type: str) -> FileResponse:
    job = jobs.get(job_id)
    if job is None or job.status != "completed" or not job.result_dir:
        raise HTTPException(status_code=404, detail="Completed worker output is not available.")
    names = {"vocals": "vocals.wav", "instrumental": "instrumental.wav"}
    file_name = names.get(track_type)
    if file_name is None:
        raise HTTPException(status_code=404, detail="Audio track not found.")
    path = (Path(job.result_dir) / file_name).resolve()
    if not path.is_relative_to(DATA_DIR) or not path.is_file():
        raise HTTPException(status_code=404, detail="Audio track not found.")
    return FileResponse(path, media_type="audio/wav", filename=file_name)


async def process_queue() -> None:
    global active_job_id
    while True:
        job_id = await job_queue.get()
        job = jobs.get(job_id)
        if job is None or job.cancel_requested:
            if job is not None:
                job.status = "cancelled"
                job.current_step = "Cancelled"
            job_queue.task_done()
            continue
        active_job_id = job_id
        job.status = "processing"
        try:
            await process_job(job)
            if job.cancel_requested:
                job.status = "cancelled"
                job.current_step = "Cancelled"
            else:
                job.status = "completed"
                job.progress = 100
                job.current_step = "Completed"
        except asyncio.CancelledError:
            job.status = "cancelled"
            job.current_step = "Cancelled"
            raise
        except Exception:
            logger.exception("Processing failed for job %s", job.id)
            job.status = "failed"
            job.current_step = "Failed"
            job.error_message = "Audio processing failed. Check the worker logs and input audio."
        finally:
            job.process = None
            active_job_id = None
            job_queue.task_done()


async def process_job(job: Job) -> None:
    assert job.source_path and job.result_dir
    source = Path(job.source_path)
    output_dir = Path(job.result_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    ensure_not_cancelled(job)

    duration = await probe_duration(job, source)
    update_step(job, "Audio source validation")
    normalized = output_dir / "prepared.wav"
    await run_command(
        job,
        "ffmpeg",
        "-nostdin",
        "-y",
        "-i",
        str(source),
        "-vn",
        "-ac",
        "2",
        "-ar",
        "44100",
        "-c:a",
        "pcm_s16le",
        str(normalized),
        timeout=1800,
    )
    update_step(job, "Audio preparation")

    separated = output_dir / "separated"
    await separate_stems(job, normalized, separated)
    update_step(job, "AI vocal separation")
    vocal_path = find_stem(separated, "vocals.wav")
    instrumental_path = find_stem(separated, "no_vocals.wav")

    update_step(job, "Lyrics recognition")
    segments = await transcribe(job, vocal_path)
    update_step(job, "Lyrics alignment")
    lyrics = align_lyrics(segments, duration)

    await asyncio.gather(
        normalize_output(job, vocal_path, output_dir / "vocals.wav"),
        normalize_output(job, instrumental_path, output_dir / "instrumental.wav"),
    )
    job.output = {
        "duration": duration,
        "lyrics": [asdict(item) for item in lyrics],
    }
    update_step(job, "Final karaoke generation")


def update_step(job: Job, step: str) -> None:
    ensure_not_cancelled(job)
    job.current_step = step
    job.progress = STEPS[step]


def ensure_not_cancelled(job: Job) -> None:
    if job.cancel_requested:
        raise asyncio.CancelledError()


async def probe_duration(job: Job, source: Path) -> float:
    result = await run_command(
        job,
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "json",
        str(source),
        timeout=120,
    )
    try:
        duration = float(json.loads(result)["format"]["duration"])
    except (KeyError, TypeError, ValueError, json.JSONDecodeError) as error:
        raise ValueError("The uploaded file has no valid audio duration.") from error
    if duration <= 0:
        raise ValueError("The uploaded file has no valid audio duration.")
    return duration


async def separate_stems(job: Job, source: Path, output_dir: Path) -> None:
    device = choose_device()
    command = [
        "python",
        "-m",
        "demucs.separate",
        "--two-stems=vocals",
        "-n",
        os.getenv("DEMUCS_MODEL", "htdemucs"),
        "--device",
        device,
        "--out",
        str(output_dir),
        str(source),
    ]
    try:
        await run_command(job, *command, timeout=14_400)
    except RuntimeError as error:
        if device != "cuda" or not is_cuda_memory_error(str(error)):
            raise
        logger.warning("CUDA separation failed due to memory pressure; retrying on CPU.")
        await run_command(job, *command[: command.index("--device") + 1], "cpu", *command[command.index("--device") + 2 :], timeout=14_400)


async def transcribe(job: Job, vocal_path: Path) -> list[Lyric]:
    ensure_not_cancelled(job)
    return await asyncio.to_thread(transcribe_sync, job, vocal_path)


def transcribe_sync(job: Job, vocal_path: Path) -> list[TranscriptionSegment]:
    import torch
    from faster_whisper import WhisperModel

    model_name = os.getenv("WHISPER_MODEL", "base")
    device = choose_device()
    for attempt_device in ([device, "cpu"] if device == "cuda" else ["cpu"]):
        try:
            compute_type = "float16" if attempt_device == "cuda" else "int8"
            model = WhisperModel(model_name, device=attempt_device, compute_type=compute_type)
            segments, _ = model.transcribe(str(vocal_path), word_timestamps=True, vad_filter=True)
            result: list[TranscriptionSegment] = []
            for segment in segments:
                ensure_not_cancelled(job)
                text = segment.text.strip()
                if not text:
                    continue
                words = [
                    LyricWord(word.word.strip(), float(word.start), float(word.end))
                    for word in (segment.words or [])
                    if word.word.strip() and word.start is not None and word.end is not None and word.end > word.start
                ]
                result.append(TranscriptionSegment(text[:2000], float(segment.start), float(segment.end), words))
            return result
        except Exception as error:
            if attempt_device != "cuda" or not is_cuda_memory_error(str(error)):
                raise
            logger.warning("CUDA transcription failed due to memory pressure; retrying on CPU.")
            torch.cuda.empty_cache()
    raise RuntimeError("Transcription failed on available devices.")


def align_lyrics(segments: list[TranscriptionSegment], duration: float) -> list[Lyric]:
    lyrics: list[Lyric] = []
    for segment in segments:
        valid_words = [
            word
            for word in segment.words
            if 0 <= word.start_time < word.end_time <= duration + 1
        ]
        start = min((word.start_time for word in valid_words), default=segment.start)
        end = max((word.end_time for word in valid_words), default=segment.end)
        start = max(0.0, min(start, duration))
        end = min(max(start + 0.01, end), duration)
        if end > start:
            lyrics.append(Lyric(segment.text, start, end, valid_words))
    return lyrics


async def normalize_output(job: Job, source: Path, target: Path) -> None:
    await run_command(
        job,
        "ffmpeg",
        "-nostdin",
        "-y",
        "-i",
        str(source),
        "-vn",
        "-ac",
        "2",
        "-ar",
        "44100",
        "-c:a",
        "pcm_s16le",
        str(target),
        timeout=1800,
    )


async def run_command(job: Job, *command: str, timeout: int) -> str:
    ensure_not_cancelled(job)
    process = await asyncio.create_subprocess_exec(
        *command,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    job.process = process
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=timeout)
    except (asyncio.TimeoutError, asyncio.CancelledError):
        if process.returncode is None:
            process.terminate()
            try:
                await asyncio.wait_for(process.wait(), timeout=5)
            except asyncio.TimeoutError:
                process.kill()
                await process.wait()
        ensure_not_cancelled(job)
        raise
    finally:
        job.process = None
    ensure_not_cancelled(job)
    if process.returncode != 0:
        message = stderr.decode("utf-8", errors="replace")[-4000:]
        raise RuntimeError(f"Command failed ({process.returncode}): {message}")
    return stdout.decode("utf-8", errors="replace")


def choose_device() -> str:
    requested = os.getenv("AI_DEVICE", "auto").lower()
    if requested == "cpu":
        return "cpu"
    try:
        import torch

        if not torch.cuda.is_available():
            return "cpu"
        free_bytes, _ = torch.cuda.mem_get_info()
        minimum_free_bytes = int(os.getenv("CUDA_MIN_FREE_BYTES", str(2 * 1024**3)))
        return "cuda" if free_bytes >= minimum_free_bytes else "cpu"
    except Exception:
        logger.exception("CUDA probe failed; using CPU.")
        return "cpu"


def is_cuda_memory_error(message: str) -> bool:
    lowered = message.lower()
    return "out of memory" in lowered or "cuda error" in lowered or "cublas" in lowered


def find_stem(root: Path, filename: str) -> Path:
    matches = list(root.rglob(filename))
    if len(matches) != 1 or not matches[0].is_file():
        raise FileNotFoundError(f"Demucs did not produce the expected {filename} track.")
    return matches[0]


def valid_header(path: Path, extension: str) -> bool:
    with path.open("rb") as source:
        header = source.read(16)
    return {
        ".wav": lambda: len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WAVE",
        ".flac": lambda: header.startswith(b"fLaC"),
        ".ogg": lambda: header.startswith(b"OggS"),
        ".webm": lambda: header.startswith(bytes.fromhex("1a45dfa3")),
        ".m4a": lambda: len(header) >= 8 and header[4:8] == b"ftyp",
        ".mp3": lambda: header.startswith(b"ID3") or len(header) >= 2 and header[0] == 0xFF and header[1] & 0xE0 == 0xE0,
        ".aac": lambda: len(header) >= 2 and header[0] == 0xFF and header[1] & 0xF6 == 0xF0,
    }.get(extension, lambda: False)()
