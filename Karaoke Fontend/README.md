# AI Karaoke Studio

AI Karaoke Studio keeps the existing React interface and adds a .NET 10 API, SQL Server persistence, local audio storage, SignalR job updates, and an internal Python worker. The worker processes only audio uploaded by the user: FFmpeg prepares the file, Demucs separates vocals/instrumental, and the configured Vietnamese Whisper lyrics model transcribes the vocal stem with word timestamps. Generated lyrics require review in AI Studio before they appear in Karaoke Player. To use a YouTube video as a reference, save its metadata/embed and upload a separate audio file you own or are authorized to process; the application never downloads or extracts YouTube audio.

## Services

- `frontend`: existing React 19 + TypeScript + Vite UI, served by Nginx.
- `sqlserver`: SQL Server 2022 Developer database with a persistent Docker volume.
- `api`: ASP.NET Core 10 Minimal API, EF Core SQL Server, Swagger/OpenAPI, serialized background job queue, and `/hubs/processing`.
- `ai-worker`: Python 3.11 FastAPI worker with FFmpeg, Demucs, Vietnamese Whisper Transformers backend, faster-whisper comparison/fallback, and CPU fallback.

SQL Server data and uploaded/processed files are persisted in named Docker volumes. The legacy SQLite database is retained in the `karaoke-data` volume after migration.

## Run with Docker Compose

Requirements: Docker Desktop with Compose. The first build downloads .NET, Node, PyTorch, and AI dependencies; the first processing request downloads the Vietnamese Whisper-medium weights and may take several minutes. Model inference selects CUDA only when PyTorch and the configured free-memory threshold permit it; otherwise it runs on CPU.

```powershell
Copy-Item .env.example .env
# Set SQLSERVER_SA_PASSWORD in .env to a unique strong password before starting.
docker compose up --build
```

Open `http://localhost:3000` for the app and `http://localhost:7163/swagger` for API documentation. SQL Server data persists in `sqlserver-data`; uploaded audio and the preserved legacy SQLite file remain in `karaoke-data`; model caches use `model-cache`.

### Migrate existing SQLite data

The importer copies songs, tracks, jobs, lyrics, playlists, and recent-play records to a newly initialized SQL Server database. It preserves the relative audio paths; the existing audio files stay in `karaoke-data`. Keep the old SQLite file as a backup and stop the API while importing:

```powershell
docker compose stop api frontend
docker compose up -d sqlserver ai-worker
docker compose run --build --rm api --import-sqlite /app/data/karaoke.db
docker compose up --build -d
```

The import is refused if SQL Server already contains application rows, to avoid duplicates. The original SQLite file is read-only and is not deleted.

To allow the worker to use an NVIDIA GPU when Docker has compatible GPU support, use the optional override:

```powershell
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up --build
```

GPU access is not assumed by the worker. `AI_DEVICE=auto` selects CUDA only when PyTorch detects it and the configured free-memory threshold is met; otherwise it uses CPU. Do not install or change host GPU drivers for this project without authorization.

Set `API_PORT`, `FRONTEND_PORT`, or `VITE_API_BASE_URL` in `.env` to customize published ports or the frontend API base URL. For same-origin Docker hosting, keep `VITE_API_BASE_URL` empty; Nginx proxies `/api`, `/hubs`, `/swagger`, and `/openapi` to the API service.

YouTube text search uses the YouTube Data API v3 from the backend only. Set `YOUTUBE_API_KEY` in the untracked `.env`; the API reads it as `YouTube:ApiKey` or `YouTube__ApiKey`. `GET /api/youtube/config` returns only a configured/unconfigured boolean; the key is never returned or logged. Search returns embeddable video results through `GET /api/youtube/search?q=...`; when the key is unset, the endpoint returns HTTP 503 with setup guidance. `GET /api/youtube/videos/{videoId}` and `POST /api/youtube/metadata` provide safe oEmbed metadata without downloading audio. YouTube video playback uses the official IFrame API in the privacy-enhanced `youtube-nocookie.com` embed and never downloads/extracts video audio.

An opt-in real-provider smoke test is available for a configured backend environment: set `YOUTUBE_SEARCH_SMOKE=1` and run `dotnet test ..\backend.tests\Karaoke.Api.Tests.csproj --filter Category=LiveSmoke`. The standard test suite uses mocked provider responses and makes no YouTube API calls.

## Run services locally

Requirements: .NET 10 SDK, Node.js 24, pnpm, Python 3.11, and FFmpeg on `PATH`. Install a PyTorch build appropriate to the machine before installing the worker requirements. The CUDA 12.4 wheel example is optional; CPU PyTorch is also supported.

```powershell
dotnet run --project ..\backend\Karaoke.Api.csproj
```

The API applies SQL Server EF Core migrations at startup. Configure `ConnectionStrings__Karaoke` for a reachable SQL Server instance, plus `AIWorker__BaseUrl`, `Storage__RootDirectory`, and `Frontend__Origins__0`.

In another terminal, from the frontend project directory, switch to the sibling worker folder:

```powershell
Set-Location ..\ai-worker
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu124
python -m pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8001
```

For a CPU-only machine, install the CPU PyTorch wheels instead of the CUDA command. Configure `AI_DEVICE=cpu` if CPU execution is desired even when CUDA is available. Keep the worker on a trusted internal network; it is an internal service and is not intended to be exposed publicly.

In another terminal, from the repository root:

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

Set `VITE_API_BASE_URL=http://localhost:5000` in the frontend environment when the API is running on port 5000. The API's default CORS origins include Vite's `http://localhost:5173`.

## API and real-time updates

Swagger is available at `/swagger`; OpenAPI JSON is at `/openapi/v1.json`. JSON success responses use a `{ "data": ... }` envelope; errors use `{ "error": { "code": "...", "message": "..." } }`. Audio streams support HTTP Range requests for seeking.

Main endpoints:

- Songs: `GET/POST /api/songs`, `GET/DELETE /api/songs/{id}`, `GET /api/songs/search`, `GET /api/songs/recent`, favorite and play endpoints.
- YouTube search and metadata: `GET /api/youtube/config`, `GET /api/youtube/search?q=...` (server-configured Data API v3 key), `GET /api/youtube/videos/{videoId}`, and `POST /api/youtube/metadata`; link-only song creation is `POST /api/songs/youtube`.
- Processing: `POST /api/songs/{id}/process`, `GET /api/jobs/{id}`, `POST /api/jobs/{id}/cancel`.
- Tracks and audio: `GET /api/songs/{id}/tracks`, `GET /api/audio/{trackId}`, `GET /api/audio/{trackId}/stream`.
- Lyrics: `GET/PUT /api/songs/{id}/lyrics`; reference comparison, corrections, versions, and restore are nested under `/api/songs/{id}/lyrics`.
- Playlists: `GET/POST /api/playlists`, `PUT/DELETE /api/playlists/{id}`, and playlist-song add/remove endpoints.
- Playback queue: `GET/POST /api/queue`, `POST /api/queue/play-next`, `PUT /api/queue/reorder`, `DELETE /api/queue/{itemId}`, and `DELETE /api/queue`. The queue is shared by this single-station app and persists in SQL Server across API and browser restarts; the API applies the additive queue-table migration at startup. Run the focused frontend queue tests with `npm run test:queue` from the frontend directory.

SignalR connects at `/hubs/processing`. Clients subscribe to a job with `SubscribeToJob(jobId)` and receive `JobStarted`, `JobProgressChanged`, `JobStepChanged`, `JobCompleted`, `JobFailed`, and `JobCancelled`. The frontend reconnects and refreshes job state from the REST API.

## Reference lyrics review

In **AI Processing Studio**, paste reference lyrics and choose **Compare & Analyze**. Unicode is normalized to NFC and compared locally by words; only changed spans are sent to the configured local Ollama model. Whisper and reference text are both fallible evidence. Suggestions remain pending until accepted or rejected, and applying them creates a version that can be restored. AI confidence is a review hint capped at 75%, not a calibrated probability.

The API exposes `GET/POST /api/songs/{id}/lyrics/reference`, `POST /api/songs/{id}/lyrics/compare`, `POST /api/songs/{id}/lyrics/corrections/analyze`, correction decision/apply routes, and `GET /api/songs/{id}/lyrics/versions` plus `POST /api/songs/{id}/lyrics/restore/{versionId}`. See [the design](../docs/REFERENCE_LYRICS_DESIGN.md) for persistence and timestamp rules.

Docker Compose defaults to Ollama's native JSON chat API at `http://host.docker.internal:11434/` and model `qwen3:4b`. Override with `LYRICS_AI_BASE_URL` and `LYRICS_AI_MODEL` in the untracked `.env`. The endpoint must be reachable from the API container. No model is downloaded or started automatically. If it is unavailable, comparison remains available and no AI correction is saved.

Existing line start/end times are retained. A one-word substitution can keep one-to-one word times; insertions, deletions, and multi-word edits clear affected word times and mark `NeedsAlignment`. The current worker has no validated Vietnamese forced-alignment model, so the Karaoke Player hides lyrics that need alignment instead of showing misleading synchronization.

## Validation and current limits

Verified in this workspace:

- `dotnet test .\backend.tests\Karaoke.Api.Tests.csproj --no-restore`: all 18 backend tests pass, including Unicode comparison, AI response validation, correction acceptance/rejection, timestamp preservation, stale edits, and version restore.
- `python -m unittest discover -s tests -v` in the worker image: all 15 worker tests pass, including Vietnamese decoding configuration, review metadata, and evaluation metrics.
- Docker Compose rebuilt and started the frontend, API, and AI worker. SQL Server passed its readiness check and applied `AddReferenceLyricsCorrection` without changing existing song rows.
- The deployed API called the local `qwen3:4b` model on a generated test lyric, returned an evidence-backed suggestion, applied it while preserving line timestamps, and created correction versions. The temporary uploaded test song and file were deleted afterward.
- The legacy SQLite importer copied 4 songs, 9 jobs, 3 tracks, and 1 recent-play record; the API returned all 4 songs from SQL Server. The original SQLite file remains in the persistent data volume.
- Frontend, API health endpoint, API through the frontend proxy, Swagger, and internal worker health endpoint returned healthy responses.
- The worker reports `cuda_available: false` on this machine and correctly selected CPU.
- End-to-end processing completed for an uploaded 181.632-second audio sample on CPU. Demucs vocal/instrumental tracks and 39 lyric segments with 334 word timestamps were persisted; byte-range streaming returned HTTP 206.

Not verified on this machine:

- Browser playback/lyric synchronization and end-to-end SignalR reconnect have not been exercised.
- WhisperX forced alignment is not integrated; Vietnamese alignment support has not been validated. See [Vietnamese lyrics engine](docs/VIETNAMESE_LYRICS_ENGINE.md) for model configuration, review policy, and the authorized evaluation workflow.

The MVP has no authentication or user accounts. The API and worker should remain on a trusted network until an authentication and deployment security model is added.

The interface supports English and Vietnamese. Choose the language in **Settings**; the selection is saved in browser local storage. Preview supports persistent lyric text and segment start/end-time edits through the existing lyrics update endpoint; timestamp edits are versioned and out-of-range timings are rejected.

## Troubleshooting

- **Worker unavailable:** confirm `AIWorker__BaseUrl` points to the worker and check its logs. Jobs become `Failed` when the worker cannot process them.
- **No lyrics/stems:** upload an audio file you own or are authorized to process, either independently or alongside a saved YouTube URL. A YouTube embed link alone has no processable audio track.
- **CUDA not selected:** inspect `/worker/health` from the internal network and worker logs. Automatic selection falls back to CPU if CUDA is unavailable or free VRAM is below the configured threshold.
- **Upload rejected:** use a supported audio format (WAV, MP3, FLAC, M4A, AAC, OGG, or WebM) below the 512 MiB limit.
- **Slow first job:** model weights are downloaded on first use and are cached in the Docker `model-cache` volume.
