from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import re
import shutil
import subprocess
import tempfile
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from app.lyrics_correction import review_transcription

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
MAX_LYRIC_SEGMENT_WORDS = 8
MAX_LYRIC_SEGMENT_SECONDS = 6.0
MAX_LYRIC_WORD_GAP_SECONDS = 0.9
MAX_LYRIC_WORDS_PER_SECOND = 24.0


@dataclass
class Lyric:
    text: str
    start_time: float
    end_time: float
    words: list[LyricWord] = field(default_factory=list)
    original_text: str = ""
    corrected_text: str = ""
    confidence_score: float | None = None
    alternative_suggestions: list[str] = field(default_factory=list)
    needs_review: bool = True
    correction_reason: str | None = None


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
    confidence_score: float | None = None
    no_speech_probability: float | None = None
    alternative_suggestions: list[str] = field(default_factory=list)
    needs_review: bool = True
    correction_reason: str | None = None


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


class ProcessingCancelledError(Exception):
    pass


jobs: dict[str, Job] = {}
job_queue: asyncio.Queue[str] = asyncio.Queue(maxsize=100)
active_job_id: str | None = None
worker_task: asyncio.Task[None] | None = None
ai_processing_lock = asyncio.Lock()
transcription_lock = asyncio.Lock()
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
            "active_job_id": active_job_id,
            "worker_running": worker_task is not None and not worker_task.done(),
        }
    except ImportError:
        return {
            "status": "healthy",
            "cuda_available": False,
            "device": "cpu",
            "queue_length": job_queue.qsize(),
            "active_job_id": active_job_id,
            "worker_running": worker_task is not None and not worker_task.done(),
        }


@app.post("/worker/lyrics/recognize")
async def recognize_lyric_segment(
    file: UploadFile = File(...),
    start_time: float = Form(...),
    end_time: float = Form(...),
) -> dict[str, str]:
    duration = validate_recognition_window(start_time, end_time)
    extension = Path(file.filename or "").suffix.lower()
    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(status_code=415, detail="Unsupported audio format.")

    recognition_id = str(uuid.uuid4())
    recognition_dir = (DATA_DIR / "recognitions" / recognition_id).resolve()
    if not recognition_dir.is_relative_to(DATA_DIR):
        raise HTTPException(status_code=400, detail="Invalid recognition path.")
    recognition_dir.mkdir(parents=True, exist_ok=False)
    source_path = recognition_dir / f"source{extension}"
    clip_path = recognition_dir / "segment.wav"
    total = 0
    job = Job(id=recognition_id, song_id=recognition_id)
    try:
        with source_path.open("xb") as target:
            while chunk := await file.read(1024 * 1024):
                total += len(chunk)
                if total > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="Audio uploads are limited to 512 MiB.")
                target.write(chunk)
        if total == 0 or not valid_header(source_path, extension):
            raise HTTPException(status_code=415, detail="The selected file is not a supported audio file.")

        async with ai_processing_lock:
            await run_command(
                job,
                "ffmpeg",
                "-nostdin",
                "-y",
                "-i",
                str(source_path),
                "-ss",
                f"{start_time:.6f}",
                "-t",
                f"{duration:.6f}",
                "-vn",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-c:a",
                "pcm_s16le",
                str(clip_path),
                timeout=180,
            )
            if not clip_path.is_file() or clip_path.stat().st_size == 0:
                raise RuntimeError("FFmpeg did not create the selected audio segment.")
            async with transcription_lock:
                segments = await asyncio.to_thread(transcribe_sync, job, clip_path, False)
        text = " ".join(segment.text.strip() for segment in segments if segment.text.strip()).strip()
        return {
            "recognized_text": text,
            "model": transcription_model_name(),
            "language": "vi",
        }
    except OSError as error:
        raise HTTPException(status_code=500, detail="The selected audio segment could not be prepared.") from error
    finally:
        job.process = None
        shutil.rmtree(recognition_dir, ignore_errors=True)
        await file.close()


def validate_recognition_window(start_time: float, end_time: float) -> float:
    if not math.isfinite(start_time) or not math.isfinite(end_time):
        raise HTTPException(status_code=400, detail="Segment times must be finite.")
    duration = end_time - start_time
    if start_time < 0 or duration <= 0 or duration > 30:
        raise HTTPException(status_code=400, detail="A selected lyric segment must be between 0 and 30 seconds.")
    return duration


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
            async with ai_processing_lock:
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
        except ProcessingCancelledError:
            job.status = "cancelled"
            job.current_step = "Cancelled"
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
        "language": "vi",
        "transcription_model": transcription_model_name(),
        "lyrics": [asdict(item) for item in lyrics],
    }
    update_step(job, "Final karaoke generation")


def update_step(job: Job, step: str) -> None:
    ensure_not_cancelled(job)
    job.current_step = step
    job.progress = STEPS[step]


def ensure_not_cancelled(job: Job) -> None:
    if job.cancel_requested:
        raise ProcessingCancelledError()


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


async def transcribe(job: Job, vocal_path: Path) -> list[TranscriptionSegment]:
    ensure_not_cancelled(job)
    async with transcription_lock:
        segments = await asyncio.to_thread(transcribe_sync, job, vocal_path)
    return segments


def transcribe_sync(job: Job, vocal_path: Path, compare_models: bool = True) -> list[TranscriptionSegment]:
    backend = os.getenv("TRANSCRIPTION_BACKEND", "faster_whisper").strip().lower()
    if backend == "transformers":
        primary = transcribe_transformers(job, vocal_path)
    elif backend == "faster_whisper":
        primary = transcribe_faster_whisper(job, vocal_path)
    else:
        raise ValueError(f"Unsupported TRANSCRIPTION_BACKEND: {backend}")
    comparison_model = os.getenv("TRANSCRIPTION_COMPARE_MODEL", "").strip()
    if compare_models and comparison_model:
        comparison = transcribe_faster_whisper(job, vocal_path, comparison_model)
        attach_alternative_suggestions(primary, comparison)
    return primary


def transcription_model_name() -> str:
    backend = os.getenv("TRANSCRIPTION_BACKEND", "faster_whisper").strip().lower()
    default = (
        "kelvinbksoh/whisper-medium-vietnamese-lyrics-transcription"
        if backend == "transformers"
        else "base"
    )
    return os.getenv("VIETNAMESE_WHISPER_MODEL" if backend == "transformers" else "WHISPER_MODEL", default)


def transcribe_faster_whisper(
    job: Job,
    vocal_path: Path,
    model_name: str | None = None,
) -> list[TranscriptionSegment]:
    import torch
    from faster_whisper import WhisperModel

    model_name = model_name or transcription_model_name()
    device = choose_device()
    for attempt_device in ([device, "cpu"] if device == "cuda" else ["cpu"]):
        try:
            compute_type = "float16" if attempt_device == "cuda" else "int8"
            model = WhisperModel(model_name, device=attempt_device, compute_type=compute_type)
            segments, _ = model.transcribe(
                str(vocal_path),
                language="vi",
                task="transcribe",
                word_timestamps=True,
                vad_filter=True,
                condition_on_previous_text=False,
                no_speech_threshold=0.65,
                log_prob_threshold=-1.0,
                compression_ratio_threshold=2.4,
            )
            result: list[TranscriptionSegment] = []
            for segment in segments:
                ensure_not_cancelled(job)
                text = segment.text.strip()
                if not text:
                    continue
                no_speech_probability = float(segment.no_speech_prob or 0.0)
                if no_speech_probability >= 0.8:
                    logger.info(
                        "Ignoring probable non-vocal segment job=%s start=%.2f no_speech=%.3f",
                        job.id,
                        float(segment.start),
                        no_speech_probability,
                    )
                    continue
                avg_log_probability = getattr(segment, "avg_logprob", None)
                confidence = None
                if avg_log_probability is not None:
                    confidence = max(0.0, min(1.0, math.exp(min(0.0, float(avg_log_probability)))))
                    confidence *= 1.0 - no_speech_probability
                review = review_transcription(text, confidence)
                words = [
                    LyricWord(word.word.strip(), float(word.start), float(word.end))
                    for word in (segment.words or [])
                    if word.word.strip() and word.start is not None and word.end is not None and word.end > word.start
                ]
                result.append(TranscriptionSegment(
                    text=text[:2000],
                    start=float(segment.start),
                    end=float(segment.end),
                    words=words,
                    confidence_score=review.confidence_score,
                    no_speech_probability=no_speech_probability,
                    alternative_suggestions=review.alternative_suggestions,
                    needs_review=True,
                    correction_reason=review.correction_reason or "Unconfirmed ASR output; listen and confirm before karaoke playback.",
                ))
            return result
        except Exception as error:
            if attempt_device != "cuda" or not is_cuda_memory_error(str(error)):
                raise
            logger.warning("CUDA transcription failed due to memory pressure; retrying on CPU.")
            torch.cuda.empty_cache()
    raise RuntimeError("Transcription failed on available devices.")


def transcribe_transformers(job: Job, vocal_path: Path) -> list[TranscriptionSegment]:
    import gc

    import torch

    patch_whisper_no_speech_detection_inputs()
    model_name = transcription_model_name()
    device = choose_device()
    for attempt_device in ([device, "cpu"] if device == "cuda" else ["cpu"]):
        try:
            recognizer = build_transformers_pipeline(model_name, attempt_device)
            segments: list[TranscriptionSegment] = []
            chunk_window_seconds = 28.0
            chunk_overlap_seconds = 1.0
            chunk_stride_seconds = chunk_window_seconds - chunk_overlap_seconds
            duration = soundfile_duration(vocal_path)

            with tempfile.TemporaryDirectory(prefix="karaoke-whisper-") as temp_dir:
                chunk_index = 0
                owner_start = 0.0
                while owner_start < duration:
                    ensure_not_cancelled(job)
                    chunk_start = max(0.0, owner_start - chunk_overlap_seconds)
                    chunk_end = min(duration, owner_start + chunk_window_seconds)
                    owner_end = min(duration, owner_start + chunk_stride_seconds)
                    chunk_path = Path(temp_dir) / f"chunk-{chunk_index:04d}.wav"
                    extract_transcription_chunk(vocal_path, chunk_path, chunk_start, chunk_end)
                    output = recognizer(
                        str(chunk_path),
                        return_timestamps="word",
                        generate_kwargs={
                            "language": "vi",
                            "task": "transcribe",
                            "temperature": 0.0,
                            "condition_on_prev_tokens": False,
                            "no_speech_threshold": 0.6,
                            "logprob_threshold": -1.0,
                            "compression_ratio_threshold": 2.4,
                        },
                    )
                    segments.extend(transformers_chunks_to_segments(
                        output.get("chunks", []),
                        time_offset=chunk_start,
                        include_start_from=owner_start if owner_start > 0 else None,
                        include_start_before=owner_end if owner_end < duration else None,
                    ))
                    chunk_index += 1
                    if chunk_end >= duration:
                        break
                    owner_start += chunk_stride_seconds

            for segment in segments:
                review = review_transcription(segment.text, None)
                segment.confidence_score = review.confidence_score
                segment.alternative_suggestions = review.alternative_suggestions
                segment.needs_review = True
                segment.correction_reason = (
                    "The Vietnamese lyrics model does not expose calibrated segment confidence; listen and confirm before karaoke playback."
                )
            return segments
        except Exception as error:
            if attempt_device != "cuda" or not is_cuda_memory_error(str(error)):
                raise
            logger.warning("CUDA Vietnamese transcription ran out of memory; retrying on CPU.")
            gc.collect()
            torch.cuda.empty_cache()
    raise RuntimeError("Vietnamese transcription failed on available devices.")


def soundfile_duration(audio_path: Path) -> float:
    import soundfile

    info = soundfile.info(str(audio_path))
    if info.samplerate <= 0:
        raise RuntimeError("The vocal audio has no valid sample rate.")
    duration = info.frames / info.samplerate
    if not math.isfinite(duration) or duration <= 0:
        raise RuntimeError("The vocal audio has no valid duration.")
    return duration


def extract_transcription_chunk(
    source_path: Path,
    target_path: Path,
    start_time: float,
    end_time: float,
) -> None:
    result = subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            str(start_time),
            "-i",
            str(source_path),
            "-t",
            str(end_time - start_time),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(target_path),
        ],
        check=False,
        capture_output=True,
        text=True,
        timeout=180,
    )
    if result.returncode != 0:
        raise RuntimeError(f"FFmpeg could not prepare a transcription chunk: {result.stderr.strip()}")
    if not target_path.is_file() or target_path.stat().st_size == 0:
        raise RuntimeError("FFmpeg created an empty transcription chunk.")


def build_transformers_pipeline(model_name: str, device: str) -> Any:
    import torch
    from transformers import pipeline

    return pipeline(
        "automatic-speech-recognition",
        model=model_name,
        tokenizer=model_name,
        chunk_length_s=30,
        batch_size=1,
        device=0 if device == "cuda" else -1,
        torch_dtype=torch.float16 if device == "cuda" else torch.float32,
    )


def patch_whisper_no_speech_detection_inputs() -> None:
    from transformers.generation.logits_process import WhisperNoSpeechDetection

    original_set_inputs = WhisperNoSpeechDetection.set_inputs
    if getattr(original_set_inputs, "_karaoke_compatibility_patch", False):
        return

    def set_inputs(processor: Any, inputs: dict[str, Any]) -> None:
        original_set_inputs(processor, inputs)
        if "decoder_input_ids" in processor.inputs:
            processor.inputs.pop("input_ids", None)

    setattr(set_inputs, "_karaoke_compatibility_patch", True)
    WhisperNoSpeechDetection.set_inputs = set_inputs


def transformers_chunks_to_segments(
    chunks: list[dict[str, Any]],
    time_offset: float = 0.0,
    include_start_from: float | None = None,
    include_start_before: float | None = None,
) -> list[TranscriptionSegment]:
    result: list[TranscriptionSegment] = []
    current_words: list[LyricWord] = []
    unaligned_suffix: list[str] = []

    def flush_word_group() -> None:
        if not current_words:
            unaligned_suffix.clear()
            return
        start = current_words[0].start_time
        end = current_words[-1].end_time
        duration = end - start
        word_count = len(current_words)
        if (
            duration <= 0
            or duration > MAX_LYRIC_SEGMENT_SECONDS
            or word_count / duration > MAX_LYRIC_WORDS_PER_SECOND
        ):
            logger.warning(
                "Discarding implausible Whisper word group start=%.2f end=%.2f words=%d",
                start,
                end,
                word_count,
            )
            current_words.clear()
            unaligned_suffix.clear()
            return
        words = current_words.copy()
        result.append(TranscriptionSegment(
            text=" ".join([word.text for word in words] + unaligned_suffix),
            start=start,
            end=end,
            words=words,
        ))
        current_words.clear()
        unaligned_suffix.clear()

    for chunk in chunks:
        text = str(chunk.get("text", "")).strip()
        timestamp = chunk.get("timestamp")
        if not text or not isinstance(timestamp, (tuple, list)) or len(timestamp) != 2:
            continue
        start, end = timestamp
        if start is None:
            logger.warning("Ignoring Whisper output without a complete timestamp.")
            continue
        start_time = float(start) + time_offset
        if not math.isfinite(start_time) or start_time < 0:
            continue
        if (
            (include_start_from is not None and start_time < include_start_from)
            or (include_start_before is not None and start_time >= include_start_before)
        ):
            flush_word_group()
            continue
        if end is None:
            logger.warning("Ignoring Whisper output without a complete timestamp.")
            if current_words:
                unaligned_suffix.append(text)
            continue
        end_time = float(end) + time_offset
        if not math.isfinite(end_time) or end_time <= start_time:
            continue
        if len(text.split()) != 1:
            flush_word_group()
            duration = end_time - start_time
            if (
                duration > MAX_LYRIC_SEGMENT_SECONDS
                or len(text.split()) / duration > MAX_LYRIC_WORDS_PER_SECOND
            ):
                logger.warning(
                    "Discarding implausible Whisper segment start=%.2f end=%.2f words=%d",
                    start_time,
                    end_time,
                    len(text.split()),
                )
                continue
            result.append(TranscriptionSegment(text, start_time, end_time, []))
            continue

        word = LyricWord(text, start_time, end_time)
        if current_words:
            previous = current_words[-1]
            group_duration = word.end_time - current_words[0].start_time
            should_start_new_group = (
                word.start_time < previous.start_time
                or word.start_time - previous.end_time > MAX_LYRIC_WORD_GAP_SECONDS
                or len(current_words) >= MAX_LYRIC_SEGMENT_WORDS
                or group_duration > MAX_LYRIC_SEGMENT_SECONDS
            )
            if should_start_new_group:
                flush_word_group()

        current_words.append(word)
        if re.search(r"[.!?;]$", text):
            flush_word_group()

    flush_word_group()
    return result


def attach_alternative_suggestions(
    primary: list[TranscriptionSegment],
    comparison: list[TranscriptionSegment],
) -> None:
    for segment in primary:
        overlapping = [
            candidate
            for candidate in comparison
            if max(0.0, min(segment.end, candidate.end) - max(segment.start, candidate.start))
            >= min(segment.end - segment.start, candidate.end - candidate.start) * 0.35
        ]
        if not overlapping:
            continue
        candidate = max(overlapping, key=lambda item: item.confidence_score or 0.0)
        review = review_transcription(
            segment.text,
            segment.confidence_score,
            [candidate.text],
        )
        segment.alternative_suggestions = review.alternative_suggestions
        segment.needs_review = segment.needs_review or review.needs_review
        segment.correction_reason = review.correction_reason or segment.correction_reason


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
            review = review_transcription(
                segment.text,
                segment.confidence_score,
                segment.alternative_suggestions,
            )
            lyrics.append(Lyric(
                text=review.corrected_text,
                start_time=start,
                end_time=end,
                words=valid_words,
                original_text=review.original_text,
                corrected_text=review.corrected_text,
                confidence_score=review.confidence_score,
                alternative_suggestions=review.alternative_suggestions,
                needs_review=segment.needs_review or review.needs_review,
                correction_reason=segment.correction_reason or review.correction_reason,
            ))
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
