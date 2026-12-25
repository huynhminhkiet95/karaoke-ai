# Reference Lyrics & AI Correction Design

## Existing integration points

- The React AI Processing Studio already loads, edits, previews, and saves timestamped lyrics through `lyricsService`.
- ASP.NET Core exposes `GET` and `PUT /api/songs/{id}/lyrics`; `Lyric` stores line and word timestamps plus ASR review metadata.
- SQL Server is the production database. EF Core migrations run at API startup; tests use SQLite.
- The Python worker performs audio separation and transcription. It does not provide a text-correction LLM or Vietnamese forced alignment.

## Design

Keep the existing lyric endpoints and add nested song-lyrics endpoints rather than introducing a competing `/api/lyrics/{id}` API:

- Save a reference text and optional source label.
- Compare normalized Unicode text locally, retaining diacritics and punctuation. A word-level Levenshtein alignment returns only changed spans with token and character positions.
- Analyze only those spans through a configurable local Ollama chat endpoint. Require JSON output; validate item indexes, error types, confidence bounds, and constrain proposed text to the Whisper/reference evidence. Suggestions remain pending until the user decides.
- Persist references, correction sessions/items, and immutable lyric-version snapshots in new EF entities. No audio data is stored in these tables.
- Persist accept/reject/manual-edit decisions. Applying requires all differences to be resolved and the current lyric snapshot to match the comparison snapshot. Save a pre-correction snapshot, apply only accepted spans, and save the verified result.
- Preserve each existing line's start/end time. Preserve word times only for one-to-one token substitutions. Insertions/deletions clear affected word timings and set `NeedsAlignment`; never synthesize timestamps. The player must not animate lyrics marked for review/alignment.
- Restore from a persisted version snapshot; restoring an unverified version leaves its lines requiring review.

## Data model

- `ReferenceLyrics`: song FK, NFC content, optional source label, creation time.
- `LyricsCorrectionSession`: song/reference FKs, status, original-lyrics hash, creation/completion times.
- `LyricsCorrectionItem`: session FK, original/reference/suggested text, error type, optional confidence, reason, character/token positions, decision status, and affected lyric sequences.
- `LyricsVersion`: song FK, unique per-song version number, serialized lyric/timestamp snapshot, version type, verified flag, creation time.
- `Lyric.NeedsAlignment`: identifies changed text whose previous timing cannot safely be reused.

All child records cascade with the song; indexes cover song/time and session/status lookups. Existing `Lyrics` rows are not rewritten by the schema migration.

## Local AI configuration

The API calls Ollama's native JSON chat endpoint with only differing spans, `think=false`, bounded context/output, and a configurable model. Base URL and model come from environment/app configuration, never source-controlled secrets. If unavailable or malformed, analysis returns an explicit error; deterministic comparison and saved references remain available.

Confidence is a model-provided review hint, not a calibrated probability, and is capped at 0.75 because the text model cannot hear the audio. The model cannot modify lyrics directly, produce accepted decisions, or replace unchanged text.

## Timestamp and verification behavior

Line start/end values are retained exactly. Word timings are retained only if the edited token count still maps one-to-one; otherwise they are cleared and the line is marked `NeedsAlignment`. The current worker has no validated Vietnamese forced-alignment model, so the application reports this state and does not invent replacement times. Verified versions become the current lyrics only after explicit apply; normal song processing is not triggered by comparison or correction.

## Validation plan

- Unit tests: NFC equivalence, whitespace and line-wrap differences, Vietnamese tone changes, insertions/deletions, punctuation preservation, and ordering.
- API integration tests: save/compare, AI JSON validation and failure, decisions, optimistic conflict, apply/versioning, timestamps, and restore.
- Frontend: paste/edit/clear reference; compare; inspect and edit suggestions; accept/reject single/all; preview; apply; restore; show alignment warnings.
- Build/test backend and frontend after each implementation phase. A real LLM smoke test requires a running configured local endpoint; no model is downloaded or started automatically.
