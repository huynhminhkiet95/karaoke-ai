# Frontend Analysis

## Scope and current state

The existing application is a single-page React 19 + TypeScript + Vite 8 app. Its UI is implemented in `src/App.tsx`; `src/studio/service.ts` contains its demo models, sample data, YouTube helpers, lyric clock, and Web Audio synthesizer; `src/index.css` contains the Tailwind v4 theme and global styles. `src/main.tsx` mounts the app. There is no existing API client, backend, persistence, upload flow, test suite, or SignalR integration. The current in-memory state is reset on reload.

The layout, styles, responsive behavior, animations, artwork, and navigation are existing product UI and are to be preserved. Integration should replace state/data sources and wire existing controls, not redesign the screens.

## Screens, routes, and important components

| Route / screen | Existing functionality and data | Integration mapping |
| --- | --- | --- |
| `/` — Home (`Dashboard`) | Recent songs, featured playlists, AI processing card/history, and links to Explore, Studio, and Karaoke. Reads the shared in-memory songs, playlists, recent IDs, and jobs. | `GET /api/songs?sort=recent&limit=4`, `GET /api/playlists`, and `GET /api/jobs?limit=...`; render real job state and server data. |
| `/explore` — Explore YouTube (`Explorer`) | Accepts a YouTube video URL, validates/extracts its ID in the browser, looks up title/author via YouTube oEmbed, embeds a privacy-enhanced YouTube player, and adds a session-only preview entry. It explicitly does not download or process YouTube audio. | `POST /api/youtube/metadata` for URL validation and metadata; preserve the embed-only playback and never send the video to AI processing. Persist a link only if the backend supports link-only songs. |
| `/studio` — AI Processing Studio (`ProcessingStudio`, `ProcessingCard`, `JobHistory`) | Selects a hard-coded demo song and runs a timed six-stage simulation with pause/resume; the screen explicitly says it does not call AI or process audio. | Add an upload/source-selection control without changing the visual design; `POST /api/songs` for an authorized audio upload, then `POST /api/songs/{id}/process`; display actual jobs from `GET /api/jobs/{id}` and SignalR events; support cancellation. |
| `/karaoke` — Karaoke Player (`Karaoke`) | Shows a YouTube embed for YouTube entries, otherwise highlights sample lyric lines against a synthetic playhead. Includes play/pause, previous/next, shuffle, repeat, seek, fullscreen/immersive mode, and compact mix controls. | Load real tracks and timed lyrics (`GET /api/songs/{id}/tracks`, `GET /api/songs/{id}/lyrics`); stream instrumental/original audio with range requests and use real lyric timestamps. Keep YouTube on its embed path. |
| `/library` — My Music Library (`Library`) | All/favorites/recent/playlist views, local text search, status filter, title/duration sort, play/select, and favorite toggling. Favorites and history are session-only. No delete action is currently present. | `GET /api/songs` with search/filter/sort; persist favorites/recent only if a corresponding backend model is introduced; add deletion only if the existing design has an appropriate interaction. |
| `/playlists` and `/playlists/:id` (`Playlists`) | Lists and opens playlists; native dialog creates/edits a playlist name and its song membership, and deletes a playlist. State is session-only. | `GET/POST/PUT/DELETE /api/playlists`, `POST /api/playlists/{id}/songs`, and `DELETE /api/playlists/{id}/songs/{songId}`. Preserve the dialog and map its song checkboxes to membership changes. |
| `/mixer` — Audio Control Center (`Mixer`, `MixSliders`) | Master volume, vocal/instrumental levels, pitch, tempo, echo, reverb, reset, and a live spectrum. These currently alter a generated oscillator demo, not separated song stems. | Apply volume and effects to actual audio tracks in the browser only when implemented; keep controls honest/disabled or clearly unavailable where a real stem/effect path is not supported. |
| `/settings` — Settings (`Settings`) | Toggles ambient visual effects; the screen says settings are session-only and there is no backend/account. | No backend API is required for this visual preference unless persistence is explicitly added. |
| `*` — Not found | Existing 404 page with a Home link. | No API mapping. |

The shared shell is `Shell` with `Sidebar`, responsive navigation dialog, search form, status indicators, `Outlet`, and `MiniPlayer`. Shared presentation/behavior components include `Art`, `Wave`, `SectionTitle`, `Status`, `SongRows`, `ListCard`, `ProcessingCard`, `JobHistory`, `Transport`, `Timeline`, and `MixSliders`. `useStudioState` owns all current app state in one React context. Existing design effects use `motion/react`, Tailwind utilities, reduced-motion support, and the browser Fullscreen API.

## Existing data and demo-only behavior

`src/studio/service.ts` defines:

- `Song`: `id`, `title`, `artist`, `duration`, artwork index, `genre`, status (`Ready | In queue | Preview`), optional YouTube `videoId`.
- `Playlist`: `id`, `title`, `description`, artwork index, and an array of song IDs.
- `Job`: `id`, `songId`, and numeric progress.
- Six mixer controls: vocal, instrumental, pitch, tempo, echo, and reverb.

It supplies four fabricated sample songs, four fabricated playlists, fabricated completed/in-progress jobs, eight sample lyric lines, and a simulated line/word clock. `DemoAudio` creates tones and synthetic effects with Web Audio; it does not play uploaded/original audio or real vocal/instrumental stems. `Explorer` currently calls YouTube oEmbed directly from the browser, and silently falls back to generic metadata on lookup errors. The processing screen increments progress locally and marks a song complete without running an AI pipeline. These values are suitable only as design/demo fixtures; they must not be presented as persisted or AI-generated results after API integration.

## Input/output and API mapping

| UI input/action | Data sent / result shown | API or event |
| --- | --- | --- |
| Search in shell/library | Search text; filtered songs (and current playlist cards on Home) | `GET /api/songs?search=...`; preserve playlist filtering client-side or add a playlist search query. |
| YouTube URL preview | URL; title, channel/artist, thumbnail, video ID; embed-only preview | `POST /api/youtube/metadata`; response includes `videoId`, `title`, `artist`, `thumbnailUrl`, and optional duration. |
| Add audio for processing (UI not present) | User-owned/permitted audio file; created song metadata | `POST /api/songs` multipart upload; return song ID and safe metadata. Reject unsupported media. |
| Process/cancel (simulation button exists) | Song ID and job type; persisted job state, progress, step, failure/result | `POST /api/songs/{id}/process`, `GET /api/jobs/{id}`, `POST /api/jobs/{id}/cancel`; SignalR processing events. |
| Browse/play audio (controls exist) | Track type and byte range; audio bytes and duration | `GET /api/songs/{id}/tracks`, `GET /api/audio/{trackId}/stream` with HTTP Range support. |
| View/highlight lyrics | Ordered lines/words with start/end timestamps; current play position | `GET /api/songs/{id}/lyrics`; highlight from playback time, not a generated timer. |
| Edit playlist | Name, description, cover, ordered song IDs | `POST/PUT /api/playlists`, playlist-song add/remove endpoints; preserve current editor. |
| Favorite/delete | Favorite state or song ID | No existing persistence API/UI for delete. Do not add fake backend actions; introduce UI affordances only where consistent with the existing design. |
| Playback and audio controls | Track selection, play/pause/seek, master/stem volumes, pitch/tempo/effects | Stream actual audio and implement effects locally where supported; these are not CRUD API operations. |

Backend entity relationships should map existing UI concepts to `Song`, `ProcessingJob`, `AudioTrack`, timestamped `Lyric`, `Playlist`, and ordered `PlaylistSong`. Add `Favorite`/user entities only if persisted user-specific favorites are in scope; this UI currently has no account model.

## Required integration surface

- API client configuration, typed song/playlist/job/track/lyric models, and isolated API services for songs, playlists, lyrics, processing, and YouTube metadata.
- A processing SignalR client for `/hubs/processing`, subscribing to `JobStarted`, `JobProgressChanged`, `JobStepChanged`, `JobCompleted`, `JobFailed`, and `JobCancelled`. On reconnect, refresh job state through the REST API.
- Upload interaction on the existing AI Studio screen, since there is currently no file input or authorization/source selection. This is necessary to uphold the rule that only user-provided audio may be processed.
- Real audio element/Web Audio graph integration for play, pause, seek, duration, instrumental/vocal levels, and lyric clock. No UI/API path should process or stream extracted YouTube audio.
- Loading, empty, and API/worker failure feedback using existing layout and interaction patterns; do not report success for a failed or simulated job.

## Environment observation

The development host reports Windows 11, NVIDIA T400 4 GB, NVIDIA driver 571.59 with CUDA 12.8 reported by `nvidia-smi`, and 32 GB RAM. At inspection time the GPU had about 722 MiB free, so CUDA availability for a model must be tested inside the selected PyTorch environment and cannot be assumed from the driver alone. Neither Python nor the `py` launcher is installed, and FFmpeg is not on PATH. .NET SDKs 9.0.306, 10.0.300, and 10.0.402 and Docker CLI 29.1.3 are present. The frontend's `node_modules` is absent; Node 24.19.0 and npm 11.17.0 are present. Do not change system drivers or install system-wide tooling without approval.

## Integration status

The sections above record the original Figma-generated app as analyzed before implementation. The existing screens and layout have since been wired to the backend without replacing the visual design:

- Dashboard, library, recent plays, favorites, and playlists now read and mutate API-backed data.
- YouTube URLs are validated and resolved by the backend, then played only through the privacy-enhanced embed; they are not uploaded or processed.
- AI Studio uploads user-selected audio, enqueues backend jobs, and receives real job state over SignalR. A job failure is shown as a failure, not a completed simulation.
- Karaoke playback streams uploaded/original or processed tracks; lyrics are fetched from persisted timestamps. Empty lyrics remain explicitly empty until a worker has produced them.
- Mixer controls operate on actual HTML audio tracks and the Web Audio graph. Pitch/tempo use browser playback-rate controls; effects are local browser processing.
- Upload, delete, favorite, cancellation, and playlist interactions use the corresponding API operations.

The local machine still has no Python interpreter or FFmpeg. Node modules are only partially present, so a frontend production build has not been verified. See the repository README for verified checks and remaining runtime limitations.
