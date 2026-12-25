using Karaoke.Api.Contracts;
using Karaoke.Api.Data;
using Karaoke.Api.Infrastructure;
using Karaoke.Api.Services;
using Microsoft.EntityFrameworkCore;

namespace Karaoke.Api.Endpoints;

public static class LyricsEndpoints
{
    public static RouteGroupBuilder MapLyricsEndpoints(this RouteGroupBuilder api)
    {
        api.MapPost("/songs/{id:guid}/lyrics", AddLyricAsync)
            .WithSummary("Add a manually timestamped lyric segment.");
        api.MapDelete("/songs/{id:guid}/lyrics/{lyricId:guid}", DeleteLyricAsync)
            .WithSummary("Delete a lyric segment without changing other timestamps.");
        api.MapPut("/songs/{id:guid}/lyrics/order", ReorderLyricsAsync)
            .WithSummary("Persist the order of all lyric segments.");
        api.MapPut("/songs/{id:guid}/lyrics/{lyricId:guid}", UpdateLyricTextAsync)
            .WithSummary("Save a manual edit to one timestamped lyric segment.");
        api.MapPost("/songs/{id:guid}/lyrics/{lyricId:guid}/recognize", RecognizeLyricAsync)
            .WithSummary("Re-recognize only the selected lyric segment from its audio.");
        api.MapGet("/songs/{id:guid}/lyrics/reference", GetReferenceAsync)
            .WithSummary("Get the latest saved reference lyrics for a song.");
        api.MapPost("/songs/{id:guid}/lyrics/reference", SaveReferenceAsync)
            .WithSummary("Save reference lyrics without changing the active transcript.");
        api.MapPost("/songs/{id:guid}/lyrics/compare", CompareAsync)
            .WithSummary("Compare Whisper lyrics and reference text using local word alignment.");
        api.MapPost("/songs/{id:guid}/lyrics/corrections/analyze", AnalyzeAsync)
            .WithSummary("Analyze only changed lyric spans with the configured local AI endpoint.");
        api.MapPut("/songs/{id:guid}/lyrics/corrections/{sessionId:guid}/decisions", UpdateDecisionsAsync)
            .WithSummary("Accept, reject, or manually edit correction suggestions.");
        api.MapPost("/songs/{id:guid}/lyrics/corrections/{sessionId:guid}/apply", ApplyAsync)
            .WithSummary("Apply reviewed suggestions and save a verified lyric version.");
        api.MapGet("/songs/{id:guid}/lyrics/versions", ListVersionsAsync)
            .WithSummary("List immutable lyric versions available for restore.");
        api.MapPost("/songs/{id:guid}/lyrics/restore/{versionId:guid}", RestoreAsync)
            .WithSummary("Restore a prior lyric version while preserving its timestamps.");
        return api;
    }

    private static async Task<IResult> AddLyricAsync(
        Guid id,
        LyricInput request,
        LyricsCorrectionService service,
        CancellationToken cancellationToken)
    {
        var lyric = await service.AddLyricAsync(id, request, cancellationToken);
        return Results.Created($"/api/songs/{id}/lyrics/{lyric.Id}", new ApiResponse<LyricDto>(lyric));
    }

    private static async Task<IResult> DeleteLyricAsync(
        Guid id,
        Guid lyricId,
        LyricsCorrectionService service,
        CancellationToken cancellationToken)
    {
        await service.DeleteLyricAsync(id, lyricId, cancellationToken);
        return Results.NoContent();
    }

    private static async Task<IResult> ReorderLyricsAsync(
        Guid id,
        ReorderLyricsRequest request,
        LyricsCorrectionService service,
        CancellationToken cancellationToken)
    {
        var lyrics = await service.ReorderLyricsAsync(id, request, cancellationToken);
        return Results.Ok(new ApiResponse<IReadOnlyList<LyricDto>>(lyrics));
    }

    private static async Task<IResult> UpdateLyricTextAsync(
        Guid id,
        Guid lyricId,
        UpdateLyricTextRequest request,
        LyricsCorrectionService service,
        CancellationToken cancellationToken)
    {
        var result = await service.UpdateLyricTextAsync(id, lyricId, request, cancellationToken);
        return Results.Ok(new ApiResponse<object>(new { lyric = result.Lyric, version = result.Version }));
    }

    private static async Task<IResult> RecognizeLyricAsync(
        Guid id,
        Guid lyricId,
        KaraokeDbContext db,
        LocalStorage storage,
        WorkerClient worker,
        CancellationToken cancellationToken)
    {
        var song = await db.Songs.Include(item => item.AudioTracks)
            .SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
        if (song is null)
            throw new ApiException(StatusCodes.Status404NotFound, "song_not_found", "The requested song was not found.");
        var lyric = await db.Lyrics.AsNoTracking()
            .SingleOrDefaultAsync(item => item.Id == lyricId && item.SongId == id, cancellationToken);
        if (lyric is null)
            throw new ApiException(StatusCodes.Status404NotFound, "lyric_not_found",
                "The requested lyric segment was not found for this song.");

        var track = song.AudioTracks.FirstOrDefault(item => item.TrackType == TrackType.Vocal)
            ?? song.AudioTracks.FirstOrDefault(item => item.TrackType == TrackType.Original);
        if (track is null)
            throw new ApiException(StatusCodes.Status409Conflict, "audio_track_unavailable",
                "A vocal or original audio track is required to recognize this lyric segment.");
        if (lyric.EndTime - lyric.StartTime > 30)
            throw new ApiException(StatusCodes.Status400BadRequest, "lyric_segment_too_long",
                "A selected lyric segment must be 30 seconds or shorter.");
        if (lyric.StartTime < 0 || lyric.EndTime > track.Duration + 0.05)
            throw new ApiException(StatusCodes.Status400BadRequest, "lyric_segment_out_of_range",
                "The selected lyric timestamps are outside the available audio track.");

        var path = storage.Resolve(track.FilePath);
        if (!File.Exists(path))
            throw new ApiException(StatusCodes.Status404NotFound, "audio_track_unavailable",
                "The selected audio track is not available in local storage.");

        await using var audio = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read,
            81920, FileOptions.Asynchronous | FileOptions.SequentialScan);
        var recognition = await worker.RecognizeLyricsAsync(
            audio, path, lyric.StartTime, lyric.EndTime, cancellationToken);
        return Results.Ok(new ApiResponse<RecognizeLyricDto>(new RecognizeLyricDto(
            lyric.Id,
            recognition.RecognizedText,
            recognition.Model,
            recognition.Language,
            lyric.StartTime,
            lyric.EndTime)));
    }

    private static async Task<IResult> GetReferenceAsync(
        Guid id,
        LyricsCorrectionService service,
        CancellationToken cancellationToken)
    {
        var reference = await service.GetLatestReferenceAsync(id, cancellationToken);
        return Results.Ok(new ApiResponse<ReferenceLyricsDto?>(reference?.ToDto()));
    }

    private static async Task<IResult> SaveReferenceAsync(
        Guid id,
        SaveReferenceLyricsRequest request,
        LyricsCorrectionService service,
        CancellationToken cancellationToken)
    {
        var reference = await service.SaveReferenceAsync(id, request, cancellationToken);
        return Results.Ok(new ApiResponse<ReferenceLyricsDto>(reference.ToDto()));
    }

    private static async Task<IResult> CompareAsync(
        Guid id,
        CompareLyricsRequest request,
        LyricsCorrectionService service,
        CancellationToken cancellationToken)
    {
        var session = await service.CompareAsync(id, request, cancellationToken);
        return Results.Ok(new ApiResponse<LyricsCorrectionSessionDto>(session.ToDto()));
    }

    private static async Task<IResult> AnalyzeAsync(
        Guid id,
        AnalyzeLyricsCorrectionsRequest request,
        LyricsCorrectionService service,
        LyricsCorrectionAnalyzer analyzer,
        KaraokeDbContext db,
        CancellationToken cancellationToken)
    {
        var session = await service.GetSessionAsync(id, request.SessionId, cancellationToken);
        if (session.Status == "Applied" || session.Items.Any(item => item.Status != "Pending"))
            throw new ApiException(StatusCodes.Status409Conflict, "correction_session_not_analyzable",
                "AI analysis is only available before correction decisions are made.");

        var candidates = session.Items.OrderBy(item => item.Sequence)
            .Select(item => new LyricsCorrectionCandidate(item.Sequence, item.OriginalText, item.ReferenceText, item.ErrorType))
            .ToArray();
        var results = await analyzer.AnalyzeAsync(candidates, cancellationToken);
        var analyses = results.ToDictionary(result => result.Sequence);
        foreach (var item in session.Items)
        {
            if (!analyses.TryGetValue(item.Sequence, out var analysis))
                throw new ApiException(StatusCodes.Status502BadGateway, "lyrics_ai_invalid_response",
                    "The local lyrics AI omitted a changed span. No corrections were saved.");
            item.SuggestedText = analysis.SuggestedText;
            item.ErrorType = analysis.ErrorType;
            item.ConfidenceScore = analysis.ConfidenceScore;
            item.Reason = analysis.Reason;
        }

        session.Status = "Analyzed";
        await db.SaveChangesAsync(cancellationToken);
        return Results.Ok(new ApiResponse<LyricsCorrectionSessionDto>(session.ToDto()));
    }

    private static async Task<IResult> UpdateDecisionsAsync(
        Guid id,
        Guid sessionId,
        UpdateLyricsCorrectionDecisionsRequest request,
        LyricsCorrectionService service,
        CancellationToken cancellationToken)
    {
        await service.UpdateDecisionsAsync(id, sessionId, request, cancellationToken);
        var session = await service.GetSessionAsync(id, sessionId, cancellationToken);
        return Results.Ok(new ApiResponse<LyricsCorrectionSessionDto>(session.ToDto()));
    }

    private static async Task<IResult> ApplyAsync(
        Guid id,
        Guid sessionId,
        LyricsCorrectionService service,
        CancellationToken cancellationToken)
    {
        var result = await service.ApplyAsync(id, sessionId, cancellationToken);
        return Results.Ok(new ApiResponse<object>(new { lyrics = result.Lyrics, version = result.Version }));
    }

    private static async Task<IResult> ListVersionsAsync(
        Guid id,
        LyricsCorrectionService service,
        CancellationToken cancellationToken)
    {
        var versions = await service.GetVersionsAsync(id, cancellationToken);
        return Results.Ok(new ApiResponse<IReadOnlyList<LyricsVersionDto>>(versions));
    }

    private static async Task<IResult> RestoreAsync(
        Guid id,
        Guid versionId,
        LyricsCorrectionService service,
        CancellationToken cancellationToken)
    {
        var result = await service.RestoreAsync(id, versionId, cancellationToken);
        return Results.Ok(new ApiResponse<object>(new { lyrics = result.Lyrics, version = result.Version }));
    }
}
