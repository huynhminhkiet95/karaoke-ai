from __future__ import annotations

import argparse
import gc
import json
import os
import re
import unicodedata
from collections import defaultdict
from pathlib import Path
from typing import Iterable

from app.main import Job, transcribe_sync


def normalize(text: str) -> str:
    return " ".join(re.findall(r"\w+", unicodedata.normalize("NFC", text).casefold(), flags=re.UNICODE))


def edit_distance(left: list[str] | str, right: list[str] | str) -> int:
    previous = list(range(len(right) + 1))
    for row, left_item in enumerate(left, start=1):
        current = [row]
        for column, right_item in enumerate(right, start=1):
            current.append(min(
                current[-1] + 1,
                previous[column] + 1,
                previous[column - 1] + (left_item != right_item),
            ))
        previous = current
    return previous[-1]


def remove_diacritics(text: str) -> str:
    normalized = unicodedata.normalize("NFD", text.casefold().replace("đ", "d"))
    return "".join(char for char in normalized if unicodedata.category(char) != "Mn")


def transcript_metrics(reference: str, hypothesis: str) -> dict[str, float]:
    reference_words = normalize(reference).split()
    hypothesis_words = normalize(hypothesis).split()
    reference_chars = normalize(reference).replace(" ", "")
    hypothesis_chars = normalize(hypothesis).replace(" ", "")
    unaccented_reference = remove_diacritics(normalize(reference).replace(" ", ""))
    unaccented_hypothesis = remove_diacritics(normalize(hypothesis).replace(" ", ""))
    word_errors = edit_distance(reference_words, hypothesis_words)
    char_errors = edit_distance(reference_chars, hypothesis_chars)
    unaccented_errors = edit_distance(unaccented_reference, unaccented_hypothesis)
    return {
        "wer": word_errors / max(1, len(reference_words)),
        "cer": char_errors / max(1, len(reference_chars)),
        "diacritic_cer_delta": max(0, char_errors - unaccented_errors) / max(1, len(reference_chars)),
    }


def predicted_text(segments: Iterable[object]) -> str:
    return " ".join(segment.text for segment in segments).strip()


def instrumental_overlap_ratio(segments: list[object], intervals: list[list[float]]) -> float:
    predicted_duration = sum(max(0.0, segment.end - segment.start) for segment in segments)
    if predicted_duration <= 0:
        return 0.0
    overlap = 0.0
    for segment in segments:
        overlap += sum(
            max(0.0, min(segment.end, end) - max(segment.start, start))
            for start, end in intervals
        )
    return min(1.0, overlap / predicted_duration)


def run(manifest_path: Path, candidates: list[str]) -> dict[str, object]:
    entries = [json.loads(line) for line in manifest_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    results: dict[str, object] = {}
    for candidate in candidates:
        backend, separator, model = candidate.partition("=")
        if not separator or backend not in {"transformers", "faster_whisper"} or not model:
            raise ValueError(f"Candidate must be transformers=<model> or faster_whisper=<model>: {candidate}")
        os.environ["TRANSCRIPTION_BACKEND"] = backend
        os.environ.pop("TRANSCRIPTION_COMPARE_MODEL", None)
        if backend == "transformers":
            os.environ["VIETNAMESE_WHISPER_MODEL"] = model
        else:
            os.environ["WHISPER_MODEL"] = model
        all_metrics: list[dict[str, float]] = []
        per_genre: dict[str, list[dict[str, float]]] = defaultdict(list)
        per_song = []
        for index, entry in enumerate(entries):
            audio = (manifest_path.parent / entry["audio"]).resolve()
            if not audio.is_file():
                raise FileNotFoundError(f"Manifest audio file not found: {audio}")
            job = Job(id=f"{index + 1:036x}", song_id="0" * 36)
            segments = transcribe_sync(job, audio)
            metrics = transcript_metrics(entry["reference"], predicted_text(segments))
            metrics["instrumental_overlap_ratio"] = instrumental_overlap_ratio(
                segments,
                entry.get("instrumental_intervals", []),
            )
            all_metrics.append(metrics)
            per_genre[str(entry.get("genre", "unspecified"))].append(metrics)
            per_song.append({"audio": entry["audio"], **metrics})
            del segments
            gc.collect()
        metric_names = ("wer", "cer", "diacritic_cer_delta", "instrumental_overlap_ratio")
        results[candidate] = {
            "songs": len(entries),
            "overall": {
                metric: sum(item[metric] for item in all_metrics) / max(1, len(all_metrics))
                for metric in metric_names
            },
            "by_genre": {
                genre: {
                    metric: sum(item[metric] for item in metrics) / max(1, len(metrics))
                    for metric in metric_names
                }
                for genre, metrics in sorted(per_genre.items())
            },
            "per_song": per_song,
        }
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate Vietnamese ASR on a licensed local audio/reference manifest.")
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument(
        "--candidates",
        nargs="+",
        required=True,
        help="Sequential candidates, e.g. transformers=kelvinbksoh/... faster_whisper=base",
    )
    args = parser.parse_args()
    print(json.dumps(run(args.manifest, args.candidates), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
