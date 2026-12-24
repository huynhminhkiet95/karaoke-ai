using Karaoke.Api.Contracts;
using Karaoke.Api.Data;
using Karaoke.Api.Infrastructure;
using Karaoke.Api.Services;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.EntityFrameworkCore;

namespace Karaoke.Api.Endpoints;

public static class JobEndpoints
{
    private static readonly FileExtensionContentTypeProvider ContentTypes = new();

    public static RouteGroupBuilder MapJobEndpoints(this RouteGroupBuilder api)
    {
        api.MapGet("/jobs", ListAsync).WithSummary("List recent processing jobs.");
        api.MapGet("/jobs/{id:guid}", GetAsync).WithSummary("Get a processing job's current state.");
        api.MapPost("/jobs/{id:guid}/cancel", CancelAsync).WithSummary("Cancel a queued or active processing job.");
        api.MapGet("/audio/{trackId:guid}", GetAudioMetadataAsync).WithSummary("Get safe audio track metadata and its stream URL.");
        api.MapGet("/audio/{trackId:guid}/stream", StreamAsync).WithSummary("Stream an audio track with HTTP Range support.");
        return api;
    }

    private static async Task<IResult> ListAsync(KaraokeDbContext db, int limit = 20, CancellationToken cancellationToken = default)
    {
        var jobs = await db.ProcessingJobs.AsNoTracking()
            .OrderByDescending(job => job.CreatedAt)
            .Take(Math.Clamp(limit, 1, 100))
            .ToListAsync(cancellationToken);
        return Results.Ok(new ApiResponse<IReadOnlyList<ProcessingJobDto>>(jobs.Select(job => job.ToDto()).ToArray()));
    }

    private static async Task<IResult> GetAsync(Guid id, KaraokeDbContext db, CancellationToken cancellationToken)
    {
        var job = await db.ProcessingJobs.AsNoTracking().SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
        return job is null
            ? throw new ApiException(StatusCodes.Status404NotFound, "job_not_found", "The requested processing job was not found.")
            : Results.Ok(new ApiResponse<ProcessingJobDto>(job.ToDto()));
    }

    private static async Task<IResult> CancelAsync(
        Guid id,
        KaraokeDbContext db,
        ProcessingJobService processor,
        CancellationToken cancellationToken)
    {
        var cancelled = await processor.CancelAsync(id, cancellationToken);
        if (!cancelled)
        {
            var exists = await db.ProcessingJobs.AnyAsync(job => job.Id == id, cancellationToken);
            if (!exists)
                throw new ApiException(StatusCodes.Status404NotFound, "job_not_found", "The requested processing job was not found.");
            throw new ApiException(StatusCodes.Status409Conflict, "job_not_active", "The processing job has already finished.");
        }
        return Results.Accepted($"/api/jobs/{id}", new ApiResponse<ProcessingJobDto>(await db.ProcessingJobs.AsNoTracking()
            .Where(job => job.Id == id)
            .Select(job => new ProcessingJobDto(
                job.Id, job.SongId, job.JobType, job.Status.ToString(), job.Progress,
                job.CurrentStep, job.ErrorMessage, job.CreatedAt, job.StartedAt, job.CompletedAt))
            .SingleAsync(cancellationToken)));
    }

    private static async Task<IResult> GetAudioMetadataAsync(Guid trackId, KaraokeDbContext db, CancellationToken cancellationToken)
    {
        var track = await db.AudioTracks.AsNoTracking().SingleOrDefaultAsync(item => item.Id == trackId, cancellationToken);
        if (track is null)
            throw new ApiException(StatusCodes.Status404NotFound, "track_not_found", "The requested audio track was not found.");
        return Results.Ok(new ApiResponse<AudioTrackDto>(new AudioTrackDto(track.Id, track.TrackType.ToString(), track.Duration, $"/api/audio/{track.Id}/stream")));
    }

    private static async Task<IResult> StreamAsync(
        Guid trackId,
        KaraokeDbContext db,
        LocalStorage storage,
        CancellationToken cancellationToken)
    {
        var track = await db.AudioTracks.AsNoTracking().SingleOrDefaultAsync(item => item.Id == trackId, cancellationToken);
        if (track is null)
            throw new ApiException(StatusCodes.Status404NotFound, "track_not_found", "The requested audio track was not found.");

        var path = storage.Resolve(track.FilePath);
        if (!File.Exists(path))
            throw new ApiException(StatusCodes.Status404NotFound, "audio_file_not_found", "The audio file is not available.");

        var contentType = ContentTypes.TryGetContentType(path, out var detected) ? detected : "application/octet-stream";
        return Results.File(path, contentType, lastModified: track.CreatedAt, enableRangeProcessing: true);
    }
}
