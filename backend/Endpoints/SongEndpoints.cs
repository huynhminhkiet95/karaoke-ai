using System.Text;
using Karaoke.Api.Contracts;
using Karaoke.Api.Data;
using Karaoke.Api.Infrastructure;
using Karaoke.Api.Services;
using Microsoft.EntityFrameworkCore;

namespace Karaoke.Api.Endpoints;

public static class SongEndpoints
{
    private static readonly HashSet<string> AllowedAudioExtensions =
        new(StringComparer.OrdinalIgnoreCase) { ".wav", ".mp3", ".flac", ".m4a", ".aac", ".ogg", ".webm" };

    public static RouteGroupBuilder MapSongEndpoints(this RouteGroupBuilder api)
    {
        api.MapGet("/songs", ListAsync)
            .WithSummary("List songs with optional search and pagination.");
        api.MapGet("/songs/search", SearchAsync)
            .WithSummary("Search songs by title or artist.");
        api.MapGet("/songs/recent", RecentAsync)
            .WithSummary("List songs the user recently played.");
        api.MapGet("/songs/{id:guid}", GetAsync)
            .WithSummary("Get a song and its available tracks.");
        api.MapPost("/songs", UploadAsync)
            .DisableAntiforgery()
            .WithSummary("Upload audio that the caller owns or is authorized to process.")
            .WithDescription("Optionally include youtubeUrl to link the uploaded audio to a YouTube video. Only the uploaded audio is sent for AI processing; a YouTube link alone cannot be processed.");
        api.MapPost("/songs/youtube", AddYouTubeAsync)
            .WithSummary("Save a YouTube video link without downloading or extracting its audio.");
        api.MapDelete("/songs/{id:guid}", DeleteAsync)
            .WithSummary("Delete a song and its associated records and local audio files.");
        api.MapPut("/songs/{id:guid}/favorite", SetFavoriteAsync)
            .WithSummary("Persist the favorite state for a song.");
        api.MapPost("/songs/{id:guid}/play", RecordPlayAsync)
            .WithSummary("Record a song as recently played.");
        api.MapPost("/songs/{id:guid}/process", ProcessAsync)
            .WithSummary("Queue a song for vocal separation and lyric transcription.");
        api.MapGet("/songs/{id:guid}/tracks", ListTracksAsync)
            .WithSummary("List a song's audio tracks.");
        api.MapGet("/songs/{id:guid}/lyrics", GetLyricsAsync)
            .WithSummary("Get timestamped lyrics.");
        api.MapPut("/songs/{id:guid}/lyrics", ReplaceLyricsAsync)
            .WithSummary("Replace a song's timestamped lyrics.");
        return api;
    }

    private static async Task<IResult> ListAsync(
        KaraokeDbContext db,
        string? search,
        int offset = 0,
        int limit = 50,
        string? sort = null,
        CancellationToken cancellationToken = default)
    {
        var query = db.Songs.Include(song => song.AudioTracks).AsNoTracking();
        if (!string.IsNullOrWhiteSpace(search))
        {
            var term = search.Trim();
            query = query.Where(song => song.Title.Contains(term) || song.Artist.Contains(term));
        }

        query = sort?.ToLowerInvariant() switch
        {
            "title" => query.OrderBy(song => song.Title),
            "duration" => query.OrderByDescending(song => song.Duration),
            "popular" => query.OrderByDescending(song => song.PlayCount).ThenByDescending(song => song.CreatedAt),
            _ => query.OrderByDescending(song => song.CreatedAt)
        };

        var total = await query.CountAsync(cancellationToken);
        var safeOffset = Math.Max(0, offset);
        var safeLimit = Math.Clamp(limit, 1, 100);
        var items = await query.Skip(safeOffset).Take(safeLimit).ToListAsync(cancellationToken);
        return Results.Ok(new ApiResponse<object>(
            new { items = items.Select(song => song.ToDto()), total, offset = safeOffset, limit = safeLimit }));
    }

    private static Task<IResult> SearchAsync(
        KaraokeDbContext db,
        string? q,
        int offset = 0,
        int limit = 50,
        CancellationToken cancellationToken = default) =>
        ListAsync(db, q, offset, limit, null, cancellationToken);

    private static async Task<IResult> RecentAsync(KaraokeDbContext db, int limit = 20, CancellationToken cancellationToken = default)
    {
        var songs = await db.Songs.Include(song => song.AudioTracks).Include(song => song.RecentPlay)
            .AsNoTracking()
            .Where(song => song.RecentPlay != null)
            .OrderByDescending(song => song.RecentPlay!.PlayedAt)
            .Take(Math.Clamp(limit, 1, 100))
            .ToListAsync(cancellationToken);
        return Results.Ok(new ApiResponse<IReadOnlyList<SongDto>>(songs.Select(song => song.ToDto()).ToArray()));
    }

    private static async Task<IResult> GetAsync(Guid id, KaraokeDbContext db, CancellationToken cancellationToken)
    {
        var song = await db.Songs.Include(item => item.AudioTracks).AsNoTracking()
            .SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
        return song is null
            ? throw new ApiException(StatusCodes.Status404NotFound, "song_not_found", "The requested song was not found.")
            : Results.Ok(new ApiResponse<SongDto>(song.ToDto()));
    }

    private static async Task<IResult> UploadAsync(
        HttpRequest request,
        KaraokeDbContext db,
        LocalStorage storage,
        YouTubeMetadataService youtubeMetadata,
        CancellationToken cancellationToken)
    {
        if (!request.HasFormContentType)
            throw new ApiException(StatusCodes.Status415UnsupportedMediaType, "multipart_required", "Upload audio as multipart/form-data.");

        var form = await request.ReadFormAsync(cancellationToken);
        var file = form.Files.GetFile("file");
        if (file is null || file.Length == 0)
            throw new ApiException(StatusCodes.Status400BadRequest, "file_required", "Choose a non-empty audio file.");
        if (file.Length > 512L * 1024 * 1024)
            throw new ApiException(StatusCodes.Status413PayloadTooLarge, "file_too_large", "Audio uploads are limited to 512 MiB.");

        var extension = Path.GetExtension(Path.GetFileName(file.FileName));
        if (!AllowedAudioExtensions.Contains(extension))
            throw new ApiException(StatusCodes.Status415UnsupportedMediaType, "unsupported_audio", "Supported formats are WAV, MP3, FLAC, M4A, AAC, OGG, and WebM.");

        await using var input = file.OpenReadStream();
        if (!await HasSupportedAudioHeaderAsync(input, extension, cancellationToken))
            throw new ApiException(StatusCodes.Status415UnsupportedMediaType, "invalid_audio", "The uploaded file does not have a valid audio header.");

        var youtubeUrl = TrimTo(form["youtubeUrl"].FirstOrDefault(), 2048);
        var metadata = youtubeUrl is null
            ? null
            : await youtubeMetadata.GetMetadataAsync(youtubeUrl, cancellationToken);
        var sourceUrl = metadata is null ? null : $"https://www.youtube.com/watch?v={metadata.VideoId}";
        var existingSong = sourceUrl is null
            ? null
            : await db.Songs.Include(song => song.AudioTracks)
                .SingleOrDefaultAsync(song => song.SourceType == "YouTube" && song.SourceUrl == sourceUrl, cancellationToken);
        if (existingSong?.AudioTracks.Any(track => track.TrackType == TrackType.Original) == true)
            throw new ApiException(StatusCodes.Status409Conflict, "audio_already_uploaded", "This YouTube link already has an uploaded audio track.");

        if (existingSong is not null && await db.ProcessingJobs.AnyAsync(
                job => job.SongId == existingSong.Id && (job.Status == JobStatus.Queued || job.Status == JobStatus.Processing),
                cancellationToken))
            throw new ApiException(StatusCodes.Status409Conflict, "song_is_processing", "Cancel or wait for active processing before replacing its audio.");

        var songId = existingSong?.Id ?? Guid.NewGuid();
        var storedPath = $"uploads/{songId:N}/original{extension.ToLowerInvariant()}";
        input.Position = 0;
        await storage.SaveAsync(storedPath, input, cancellationToken);
        var title = TrimTo(form["title"].FirstOrDefault(), 300) ?? metadata?.Title ?? Path.GetFileNameWithoutExtension(file.FileName);
        var artist = TrimTo(form["artist"].FirstOrDefault(), 300) ?? metadata?.Artist ?? "Unknown artist";
        var song = existingSong ?? new Song
        {
            Id = songId,
            Title = title,
            Artist = artist,
            ThumbnailUrl = metadata?.ThumbnailUrl,
            SourceType = metadata is null ? "Upload" : "YouTube",
            SourceUrl = sourceUrl,
            Status = SongStatus.Uploaded
        };
        if (existingSong is not null)
        {
            song.Title = title;
            song.Artist = artist;
            song.ThumbnailUrl = metadata!.ThumbnailUrl;
            song.Status = SongStatus.Uploaded;
            song.UpdatedAt = DateTimeOffset.UtcNow;
        }
        var originalTrack = new AudioTrack
        {
            SongId = song.Id,
            TrackType = TrackType.Original,
            FilePath = storedPath,
            Duration = 0
        };
        song.AudioTracks.Add(originalTrack);

        try
        {
            if (existingSong is null)
                db.Songs.Add(song);
            else
                db.AudioTracks.Add(originalTrack);
            await db.SaveChangesAsync(cancellationToken);
        }
        catch
        {
            storage.DeleteSongFiles(songId);
            throw;
        }

        return existingSong is null
            ? Results.Created($"/api/songs/{song.Id}", new ApiResponse<SongDto>(song.ToDto()))
            : Results.Ok(new ApiResponse<SongDto>(song.ToDto()));
    }

    private static async Task<IResult> AddYouTubeAsync(
        YouTubeSongRequest input,
        YouTubeMetadataService metadata,
        KaraokeDbContext db,
        CancellationToken cancellationToken)
    {
        var details = await metadata.GetMetadataAsync(input.Url, cancellationToken);
        var sourceUrl = $"https://www.youtube.com/watch?v={details.VideoId}";
        var existing = await db.Songs.Include(song => song.AudioTracks)
            .SingleOrDefaultAsync(song => song.SourceType == "YouTube" && song.SourceUrl == sourceUrl, cancellationToken);
        if (existing is not null)
            return Results.Ok(new ApiResponse<SongDto>(existing.ToDto()));

        var song = new Song
        {
            Title = details.Title,
            Artist = details.Artist,
            ThumbnailUrl = details.ThumbnailUrl,
            SourceType = "YouTube",
            SourceUrl = sourceUrl,
            Status = SongStatus.Uploaded
        };
        db.Songs.Add(song);
        await db.SaveChangesAsync(cancellationToken);
        return Results.Created($"/api/songs/{song.Id}", new ApiResponse<SongDto>(song.ToDto()));
    }

    private static async Task<IResult> DeleteAsync(
        Guid id,
        KaraokeDbContext db,
        LocalStorage storage,
        ILoggerFactory loggerFactory,
        CancellationToken cancellationToken)
    {
        var song = await db.Songs.SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
        if (song is null)
            throw new ApiException(StatusCodes.Status404NotFound, "song_not_found", "The requested song was not found.");

        var active = await db.ProcessingJobs.AnyAsync(
            job => job.SongId == id && (job.Status == JobStatus.Queued || job.Status == JobStatus.Processing),
            cancellationToken);
        if (active)
            throw new ApiException(StatusCodes.Status409Conflict, "song_is_processing", "Cancel or wait for active processing before deleting this song.");

        db.Songs.Remove(song);
        await db.SaveChangesAsync(cancellationToken);
        try
        {
            storage.DeleteSongFiles(id);
        }
        catch (IOException exception)
        {
            loggerFactory.CreateLogger(nameof(SongEndpoints)).LogWarning(exception, "Could not delete audio files for song {SongId}", id);
        }
        return Results.NoContent();
    }

    private static async Task<IResult> SetFavoriteAsync(
        Guid id,
        SetFavoriteRequest input,
        KaraokeDbContext db,
        CancellationToken cancellationToken)
    {
        var song = await db.Songs.Include(item => item.AudioTracks)
            .SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
        if (song is null)
            throw new ApiException(StatusCodes.Status404NotFound, "song_not_found", "The requested song was not found.");
        song.IsFavorite = input.IsFavorite;
        song.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(cancellationToken);
        return Results.Ok(new ApiResponse<SongDto>(song.ToDto()));
    }

    private static async Task<IResult> RecordPlayAsync(Guid id, KaraokeDbContext db, CancellationToken cancellationToken)
    {
        var song = await db.Songs.SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
        if (song is null)
            throw new ApiException(StatusCodes.Status404NotFound, "song_not_found", "The requested song was not found.");
        song.PlayCount++;
        var recent = await db.Set<RecentPlay>().SingleOrDefaultAsync(play => play.SongId == id, cancellationToken);
        if (recent is null)
            db.Add(new RecentPlay { SongId = id, PlayedAt = DateTimeOffset.UtcNow });
        else
            recent.PlayedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(cancellationToken);
        return Results.NoContent();
    }

    private static async Task<IResult> ProcessAsync(
        Guid id,
        KaraokeDbContext db,
        ProcessingQueue queue,
        CancellationToken cancellationToken)
    {
        var song = await db.Songs.Include(item => item.AudioTracks).SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
        if (song is null)
            throw new ApiException(StatusCodes.Status404NotFound, "song_not_found", "The requested song was not found.");
        if (song.AudioTracks.All(track => track.TrackType != TrackType.Original))
            throw new ApiException(StatusCodes.Status400BadRequest, "audio_upload_required", "Upload audio that you own or are authorized to process. A YouTube link alone can only be played with the YouTube embed.");

        var job = new ProcessingJob { SongId = song.Id, JobType = "SeparateAndTranscribe" };
        db.ProcessingJobs.Add(job);
        song.Status = SongStatus.Queued;
        song.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(cancellationToken);
        await queue.EnqueueAsync(job.Id, CancellationToken.None);
        return Results.Accepted($"/api/jobs/{job.Id}", new ApiResponse<ProcessingJobDto>(job.ToDto()));
    }

    private static async Task<IResult> ListTracksAsync(Guid id, KaraokeDbContext db, CancellationToken cancellationToken)
    {
        var tracks = await db.AudioTracks.AsNoTracking()
            .Where(track => track.SongId == id)
            .OrderBy(track => track.TrackType)
            .Select(track => new AudioTrackDto(track.Id, track.TrackType.ToString(), track.Duration, $"/api/audio/{track.Id}/stream"))
            .ToListAsync(cancellationToken);
        if (!await db.Songs.AnyAsync(song => song.Id == id, cancellationToken))
            throw new ApiException(StatusCodes.Status404NotFound, "song_not_found", "The requested song was not found.");
        return Results.Ok(new ApiResponse<IReadOnlyList<AudioTrackDto>>(tracks));
    }

    private static async Task<IResult> GetLyricsAsync(Guid id, KaraokeDbContext db, CancellationToken cancellationToken)
    {
        if (!await db.Songs.AnyAsync(song => song.Id == id, cancellationToken))
            throw new ApiException(StatusCodes.Status404NotFound, "song_not_found", "The requested song was not found.");
        var lyrics = await db.Lyrics.AsNoTracking()
            .Where(lyric => lyric.SongId == id)
            .OrderBy(lyric => lyric.Sequence)
            .ToListAsync(cancellationToken);
        return Results.Ok(new ApiResponse<IReadOnlyList<LyricDto>>(lyrics.Select(lyric => lyric.ToDto()).ToArray()));
    }

    private static async Task<IResult> ReplaceLyricsAsync(
        Guid id,
        ReplaceLyricsRequest input,
        KaraokeDbContext db,
        CancellationToken cancellationToken)
    {
        if (input.Lyrics.Count > 10_000)
            throw new ApiException(StatusCodes.Status400BadRequest, "too_many_lyrics", "A song can contain at most 10,000 lyric segments.");

        var song = await db.Songs.Include(item => item.Lyrics).SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
        if (song is null)
            throw new ApiException(StatusCodes.Status404NotFound, "song_not_found", "The requested song was not found.");

        var ordered = input.Lyrics.OrderBy(lyric => lyric.Sequence).ToArray();
        if (ordered.Any(lyric =>
                string.IsNullOrWhiteSpace(lyric.Text) || lyric.Text.Length > 2000 ||
                lyric.OriginalText is { Length: > 2000 } ||
                lyric.CorrectedText is { Length: > 2000 } ||
                lyric.ConfidenceScore is { } confidence && (!double.IsFinite(confidence) || confidence is < 0 or > 1) ||
                lyric.AlternativeSuggestions is { Count: > 10 } ||
                lyric.AlternativeSuggestions?.Any(suggestion => string.IsNullOrWhiteSpace(suggestion) || suggestion.Length > 2000) == true ||
                lyric.CorrectionReason is { Length: > 1000 } ||
                !double.IsFinite(lyric.StartTime) || !double.IsFinite(lyric.EndTime) ||
                lyric.StartTime < 0 || lyric.EndTime <= lyric.StartTime ||
                lyric.Words is { Count: > 2000 } ||
                lyric.Words?.Any(word =>
                    string.IsNullOrWhiteSpace(word.Text) || word.Text.Length > 200 ||
                    !double.IsFinite(word.StartTime) || !double.IsFinite(word.EndTime) ||
                    word.StartTime < lyric.StartTime || word.EndTime <= word.StartTime ||
                    word.EndTime > lyric.EndTime + 0.05) == true ||
                (song.Duration > 0 && lyric.EndTime > song.Duration + 1)) ||
            ordered.Select(lyric => lyric.Sequence).Distinct().Count() != ordered.Length)
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_lyrics", "Lyric text, word timings, timestamps, and sequence values must be valid and unique.");

        db.Lyrics.RemoveRange(song.Lyrics);
        song.Lyrics.Clear();
        var replacementLyrics = ordered.Select(lyric => new Lyric
        {
            SongId = song.Id,
            Text = lyric.Text.Trim(),
            OriginalText = TrimTo(lyric.OriginalText, 2000),
            CorrectedText = TrimTo(lyric.CorrectedText, 2000),
            ConfidenceScore = lyric.ConfidenceScore,
            AlternativeSuggestions = DtoMappings.SerializeSuggestions(lyric.AlternativeSuggestions),
            NeedsReview = lyric.NeedsReview,
            NeedsAlignment = lyric.NeedsAlignment,
            CorrectionReason = TrimTo(lyric.CorrectionReason, 1000),
            StartTime = lyric.StartTime,
            EndTime = lyric.EndTime,
            WordTimings = DtoMappings.SerializeWords(lyric.Words),
            Sequence = lyric.Sequence
        }).ToArray();
        foreach (var lyric in replacementLyrics)
            song.Lyrics.Add(lyric);
        db.Lyrics.AddRange(replacementLyrics);
        await db.SaveChangesAsync(cancellationToken);
        return Results.Ok(new ApiResponse<IReadOnlyList<LyricDto>>(song.Lyrics.OrderBy(lyric => lyric.Sequence)
            .Select(lyric => lyric.ToDto()).ToArray()));
    }

    private static async Task<bool> HasSupportedAudioHeaderAsync(Stream stream, string extension, CancellationToken cancellationToken)
    {
        var header = new byte[16];
        var count = await stream.ReadAsync(header.AsMemory(), cancellationToken);
        stream.Position = 0;
        return extension.ToLowerInvariant() switch
        {
            ".wav" => count >= 12 && Encoding.ASCII.GetString(header, 0, 4) == "RIFF" && Encoding.ASCII.GetString(header, 8, 4) == "WAVE",
            ".flac" => count >= 4 && Encoding.ASCII.GetString(header, 0, 4) == "fLaC",
            ".ogg" => count >= 4 && Encoding.ASCII.GetString(header, 0, 4) == "OggS",
            ".webm" => count >= 4 && header[0] == 0x1A && header[1] == 0x45 && header[2] == 0xDF && header[3] == 0xA3,
            ".m4a" => count >= 8 && Encoding.ASCII.GetString(header, 4, 4) == "ftyp",
            ".mp3" => count >= 3 && (Encoding.ASCII.GetString(header, 0, 3) == "ID3" || header[0] == 0xFF && (header[1] & 0xE0) == 0xE0),
            ".aac" => count >= 2 && header[0] == 0xFF && (header[1] & 0xF6) == 0xF0,
            _ => false
        };
    }

    private static string? TrimTo(string? value, int length)
    {
        var trimmed = value?.Trim();
        return string.IsNullOrEmpty(trimmed) ? null : trimmed[..Math.Min(trimmed.Length, length)];
    }

    public sealed record YouTubeSongRequest(string Url);
}
