# Vietnamese lyrics transcription and review

## Current pipeline

The API sends only user-uploaded audio to the Python worker. FFmpeg normalizes it, Demucs separates vocals and instrumental, and transcription runs on the vocal stem. The worker aligns recognized word timestamps into lyric segments and persists the transcript and review metadata through the API. YouTube links remain metadata/embed-only.

Compose selects `kelvinbksoh/whisper-medium-vietnamese-lyrics-transcription` through the Transformers backend. Every request fixes Vietnamese (`vi`) and `transcribe`, uses 30-second chunks with batch size one, disables conditioning on previous chunks, applies Whisper no-speech/log-probability/compression-ratio filters, and asks for word timestamps. CUDA uses FP16 only when the worker's existing free-VRAM guard allows it; CUDA OOM retries on CPU. The model is downloaded on first use and cached in the `model-cache` volume.

The model card identifies the fine-tuned medium checkpoint as 0.8B parameters in F32 and describes training on 8,000 Vietnamese songs. Its reported comparison uses a 1,000-song validation set. Those are maintainer-reported results, not measurements made in this project. The large-v2 checkpoint is about 2B parameters in F16; its weights alone are near the T400's 4GB VRAM limit, so it is not the Compose default.

## Confidence, alternatives, and confirmation

The worker preserves `OriginalText`, `CorrectedText`, `ConfidenceScore`, `AlternativeSuggestions`, `NeedsReview`, and `CorrectionReason` for every segment. It does not silently rewrite Vietnamese spelling or tone marks. The Transformers pipeline currently exposes no calibrated segment confidence, so its confidence is `null`, each generated line is marked for human review, and the reason is shown in AI Studio. The legacy faster-whisper backend reports an explicitly uncalibrated heuristic from log probability and no-speech probability; it is not a correctness probability.

To compare a second CTranslate2/faster-whisper candidate with the selected Transformers model, set `TRANSCRIPTION_COMPARE_MODEL` (for example, `base`) in the worker environment. Only differing text from an overlapping time interval is offered as an alternative; it is never automatically applied. Model disagreement marks the segment for review. Faster-whisper's VAD and no-speech filtering reduce instrumental hallucinations; the Transformers model also receives Whisper's no-speech thresholds. Neither mechanism guarantees that residual music will never produce text.

AI Studio lets a reviewer listen to a vocal segment in a loop, inspect model alternatives, edit line/word text, accept a proposal or keep the recognized text, and save a confirmed transcript. The Karaoke Player hides generated lyrics until all lines are confirmed. If a text change no longer maps one-to-one to the original word tokens, the UI drops those word timings and retains only the segment interval; it does not invent replacement alignment. WhisperX is not wired in because Vietnamese support for a suitable forced-alignment model has not been validated.

Lyrics review metadata is added by the `AddLyricsReviewMetadata` EF migration. SQL Server startup applies pending migrations without deleting songs or audio files. Older lyric rows remain readable and are treated as already confirmed by the migration default.

## Reproducible evaluation

No licensed Vietnamese song/reference corpus is checked into this project, so no model is claimed to be more accurate here. Prepare a local JSON Lines manifest from audio and reference lyrics you are authorized to use. Keep this data outside source control. Each record has:

```json
{"audio":"audio/song-01.wav","genre":"bolero","reference":"Authorized reference transcript","instrumental_intervals":[[0.0,18.0],[72.0,105.0]]}
```

`instrumental_intervals` is optional and supports a rough measure of predicted segment duration overlapping known instrumental intervals. Run candidates sequentially inside the worker:

```powershell
docker compose -f ".\Karaoke Fontend\docker-compose.yml" exec ai-worker `
  python -m app.evaluate_transcription `
  --manifest /data/evaluation/manifest.jsonl `
  --candidates `
  transformers=kelvinbksoh/whisper-medium-vietnamese-lyrics-transcription `
  faster_whisper=base
```

The report includes per-song and per-genre WER, accent-sensitive CER, a diacritic-related CER delta, and instrumental-overlap ratio. Include separate reference examples for nhạc trẻ, bolero, rap, remix, luyến láy, and long instrumental sections to compare those cases. These metrics are computed locally and do not upload reference lyrics. Do not compare model results until the same authorized examples are evaluated by both candidates.

The unit tests use short synthetic Vietnamese strings to validate metric behavior and review logic; they are not an acoustic benchmark.
