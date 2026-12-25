using System.Collections.Concurrent;
using Karaoke.Api.Contracts;
using Karaoke.Api.Data;
using Karaoke.Api.Hubs;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace Karaoke.Api.Services;

public sealed class ProcessingJobService(
    IServiceScopeFactory scopeFactory,
    ProcessingQueue queue,
    WorkerClient worker,
    LocalStorage storage,
    IHubContext<ProcessingHub> hub,
    ILogger<ProcessingJobService> logger) : BackgroundService
{
    private readonly ConcurrentDictionary<Guid, CancellationTokenSource> activeJobs = new();

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await foreach (var jobId in queue.ReadAllAsync(stoppingToken))
            await ProcessAsync(jobId, stoppingToken);
    }

    public async Task<bool> CancelAsync(Guid jobId, CancellationToken cancellationToken)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<KaraokeDbContext>();
        var job = await db.ProcessingJobs.Include(item => item.Song)
            .ThenInclude(song => song.AudioTracks)
            .SingleOrDefaultAsync(item => item.Id == jobId, cancellationToken);
        if (job is null || job.Status is JobStatus.Completed or JobStatus.Failed or JobStatus.Cancelled)
            return false;

        if (job.Status == JobStatus.Queued)
        {
            job.Status = JobStatus.Cancelled;
            job.CurrentStep = "Cancelled";
            job.CompletedAt = DateTimeOffset.UtcNow;
            job.Song.Status = job.Song.AudioTracks.Any(track => track.TrackType == TrackType.Instrumental)
                ? SongStatus.Ready
                : SongStatus.Uploaded;
            await db.SaveChangesAsync(cancellationToken);
            await SendAsync("JobCancelled", job, cancellationToken);
            return true;
        }

        if (activeJobs.TryGetValue(jobId, out var active))
            await active.CancelAsync();
        return true;
    }

    private async Task ProcessAsync(Guid jobId, CancellationToken stoppingToken)
    {
        using var jobCancellation = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
        if (!activeJobs.TryAdd(jobId, jobCancellation))
            return;

        string? workerJobId = null;
        try
        {
            var source = await LoadJobAsync(jobId, jobCancellation.Token);
            if (source is null)
                return;

            await UpdateAsync(jobId, job =>
            {
                job.Status = JobStatus.Processing;
                job.Progress = 1;
                job.CurrentStep = "Audio source validation";
                job.StartedAt = DateTimeOffset.UtcNow;
                job.Song.Status = SongStatus.Processing;
                job.Song.UpdatedAt = DateTimeOffset.UtcNow;
            }, jobCancellation.Token);
            await SendAsync("JobStarted", jobId, jobCancellation.Token);
            await SendAsync("JobStepChanged", jobId, jobCancellation.Token);

            await using var input = new FileStream(storage.Resolve(source.Value.FilePath), FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true);
            var workerJob = await worker.StartAsync(input, source.Value.FileName, source.Value.SongId, jobId, jobCancellation.Token);
            workerJobId = workerJob.Id;
            await UpdateAsync(jobId, job => job.WorkerJobId = workerJobId, jobCancellation.Token);

            var currentStep = "Audio source validation";
            var currentProgress = 1;
            while (true)
            {
                await Task.Delay(TimeSpan.FromSeconds(2), jobCancellation.Token);
                workerJob = await worker.GetAsync(workerJobId, jobCancellation.Token);
                if (workerJob.Progress != currentProgress || workerJob.CurrentStep != currentStep)
                {
                    var stepChanged = workerJob.CurrentStep != currentStep;
                    currentProgress = Math.Clamp(workerJob.Progress, 0, 99);
                    currentStep = workerJob.CurrentStep;
                    await UpdateAsync(jobId, job =>
                    {
                        job.Progress = currentProgress;
                        job.CurrentStep = currentStep;
                    }, jobCancellation.Token);
                    await SendAsync(stepChanged ? "JobStepChanged" : "JobProgressChanged", jobId, jobCancellation.Token);
                    if (stepChanged)
                        await SendAsync("JobProgressChanged", jobId, jobCancellation.Token);
                }

                if (workerJob.Status.Equals("failed", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException(workerJob.ErrorMessage ?? "AI worker processing failed.");
                if (workerJob.Status.Equals("cancelled", StringComparison.OrdinalIgnoreCase))
                    throw new OperationCanceledException(jobCancellation.Token);
                if (workerJob.Status.Equals("completed", StringComparison.OrdinalIgnoreCase))
                {
                    await SaveResultsAsync(jobId, workerJob, jobCancellation.Token);
                    await UpdateAsync(jobId, job =>
                    {
                        job.Status = JobStatus.Completed;
                        job.Progress = 100;
                        job.CurrentStep = "Completed";
                        job.CompletedAt = DateTimeOffset.UtcNow;
                        job.Song.Status = SongStatus.Ready;
                        job.Song.UpdatedAt = DateTimeOffset.UtcNow;
                    }, jobCancellation.Token);
                    await SendAsync("JobCompleted", jobId, jobCancellation.Token);
                    break;
                }
            }
        }
        catch (OperationCanceledException) when (jobCancellation.IsCancellationRequested)
        {
            if (!string.IsNullOrWhiteSpace(workerJobId))
            {
                try
                {
                    await worker.CancelAsync(workerJobId, CancellationToken.None);
                }
                catch (Exception exception)
                {
                    logger.LogWarning(exception, "Could not cancel worker job {WorkerJobId}", workerJobId);
                }
            }
            await MarkCancelledAsync(jobId);
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "AI processing job {JobId} failed", jobId);
            await MarkFailedAsync(jobId);
        }
        finally
        {
            activeJobs.TryRemove(jobId, out _);
        }
    }

    private async Task<(Guid SongId, string FilePath, string FileName)?> LoadJobAsync(Guid jobId, CancellationToken cancellationToken)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<KaraokeDbContext>();
        var job = await db.ProcessingJobs
            .Include(item => item.Song)
            .ThenInclude(song => song.AudioTracks)
            .SingleOrDefaultAsync(item => item.Id == jobId, cancellationToken);
        var original = job?.Song.AudioTracks.FirstOrDefault(track => track.TrackType == TrackType.Original);
        if (job is null || job.Status != JobStatus.Queued || original is null)
            return null;

        return (job.SongId, original.FilePath, Path.GetFileName(original.FilePath));
    }

    private async Task SaveResultsAsync(Guid jobId, WorkerJobDto workerJob, CancellationToken cancellationToken)
    {
        if (workerJob.Output is null || !double.IsFinite(workerJob.Output.Duration) || workerJob.Output.Duration <= 0)
            throw new InvalidOperationException("AI worker completed without valid audio metadata.");

        var songId = await GetSongIdAsync(jobId, cancellationToken)
            ?? throw new InvalidOperationException("The song for this processing job no longer exists.");
        await SaveTrackAsync(songId, jobId, workerJob.Id, TrackType.Vocal, "vocals", workerJob.Output.Duration, cancellationToken);
        await SaveTrackAsync(songId, jobId, workerJob.Id, TrackType.Instrumental, "instrumental", workerJob.Output.Duration, cancellationToken);

        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<KaraokeDbContext>();
        var song = await db.Songs.Include(item => item.AudioTracks).Include(item => item.Lyrics)
            .SingleAsync(item => item.Id == songId, cancellationToken);
        song.Duration = workerJob.Output.Duration;
        db.Lyrics.RemoveRange(song.Lyrics);
        song.Lyrics.Clear();
        var replacementLyrics = new List<Lyric>();
        foreach (var (lyric, sequence) in workerJob.Output.Lyrics.Select((lyric, index) => (lyric, index)))
        {
            if (string.IsNullOrWhiteSpace(lyric.Text) ||
                !double.IsFinite(lyric.StartTime) ||
                !double.IsFinite(lyric.EndTime) ||
                lyric.StartTime < 0 ||
                lyric.EndTime <= lyric.StartTime ||
                lyric.EndTime > workerJob.Output.Duration + 1)
                continue;

            var words = lyric.Words
                .Where(word =>
                    !string.IsNullOrWhiteSpace(word.Text) &&
                    word.Text.Length <= 200 &&
                    double.IsFinite(word.StartTime) &&
                    double.IsFinite(word.EndTime) &&
                    word.StartTime >= lyric.StartTime &&
                    word.EndTime > word.StartTime &&
                    word.EndTime <= lyric.EndTime + 0.05)
                .Select(word => new LyricWordDto(word.Text.Trim(), word.StartTime, word.EndTime))
                .ToArray();

            var originalText = string.IsNullOrWhiteSpace(lyric.OriginalText) ? lyric.Text : lyric.OriginalText;
            var correctedText = string.IsNullOrWhiteSpace(lyric.CorrectedText) ? lyric.Text : lyric.CorrectedText;
            replacementLyrics.Add(new Lyric
            {
                SongId = song.Id,
                Text = lyric.Text.Trim()[..Math.Min(lyric.Text.Trim().Length, 2000)],
                OriginalText = originalText.Trim()[..Math.Min(originalText.Trim().Length, 2000)],
                CorrectedText = correctedText.Trim()[..Math.Min(correctedText.Trim().Length, 2000)],
                ConfidenceScore = lyric.ConfidenceScore is { } score && double.IsFinite(score) && score is >= 0 and <= 1
                    ? score
                    : null,
                AlternativeSuggestions = DtoMappings.SerializeSuggestions(
                    lyric.AlternativeSuggestions.Where(item => !string.IsNullOrWhiteSpace(item)).Take(10).ToArray()),
                NeedsReview = lyric.NeedsReview,
                CorrectionReason = string.IsNullOrWhiteSpace(lyric.CorrectionReason)
                    ? null
                    : lyric.CorrectionReason.Trim()[..Math.Min(lyric.CorrectionReason.Trim().Length, 1000)],
                StartTime = lyric.StartTime,
                EndTime = lyric.EndTime,
                WordTimings = DtoMappings.SerializeWords(words),
                Sequence = sequence
            });
        }
        foreach (var lyric in replacementLyrics)
            song.Lyrics.Add(lyric);
        db.Lyrics.AddRange(replacementLyrics);
        foreach (var track in song.AudioTracks)
            track.Duration = song.Duration;
        song.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(cancellationToken);
    }

    private async Task<Guid?> GetSongIdAsync(Guid jobId, CancellationToken cancellationToken)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<KaraokeDbContext>();
        return await db.ProcessingJobs
            .Where(job => job.Id == jobId)
            .Select(job => (Guid?)job.SongId)
            .SingleOrDefaultAsync(cancellationToken);
    }

    private async Task SaveTrackAsync(
        Guid songId,
        Guid jobId,
        string workerJobId,
        TrackType type,
        string workerName,
        double duration,
        CancellationToken cancellationToken)
    {
        await using var workerTrack = await worker.GetTrackAsync(workerJobId, workerName, cancellationToken);
        var relativePath = $"songs/{songId:N}/{jobId:N}/{workerName}.wav";
        await storage.SaveAsync(relativePath, workerTrack.Stream, cancellationToken);

        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<KaraokeDbContext>();
        var existing = await db.AudioTracks.SingleOrDefaultAsync(
            track => track.SongId == songId && track.TrackType == type,
            cancellationToken);
        if (existing is null)
        {
            db.AudioTracks.Add(new AudioTrack { SongId = songId, TrackType = type, FilePath = relativePath, Duration = duration });
        }
        else
        {
            existing.FilePath = relativePath;
            existing.Duration = duration;
            existing.CreatedAt = DateTimeOffset.UtcNow;
        }
        await db.SaveChangesAsync(cancellationToken);
    }

    private async Task UpdateAsync(Guid jobId, Action<ProcessingJob> update, CancellationToken cancellationToken)
    {
        await using var scope = scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<KaraokeDbContext>();
        var job = await db.ProcessingJobs.Include(item => item.Song)
            .ThenInclude(song => song.AudioTracks)
            .SingleOrDefaultAsync(item => item.Id == jobId, cancellationToken);
        if (job is null)
            return;
        update(job);
        await db.SaveChangesAsync(cancellationToken);
    }

    private async Task MarkCancelledAsync(Guid jobId)
    {
        try
        {
            await UpdateAsync(jobId, job =>
            {
                job.Status = JobStatus.Cancelled;
                job.CurrentStep = "Cancelled";
                job.CompletedAt = DateTimeOffset.UtcNow;
                job.Song.Status = job.Song.AudioTracks.Any(track => track.TrackType == TrackType.Instrumental)
                    ? SongStatus.Ready
                    : SongStatus.Uploaded;
            }, CancellationToken.None);
            await SendAsync("JobCancelled", jobId, CancellationToken.None);
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "Could not persist cancellation for job {JobId}", jobId);
        }
    }

    private async Task MarkFailedAsync(Guid jobId)
    {
        try
        {
            await UpdateAsync(jobId, job =>
            {
                job.Status = JobStatus.Failed;
                job.CurrentStep = "Failed";
                job.ErrorMessage = "AI processing failed. Check that the worker and its model dependencies are available.";
                job.CompletedAt = DateTimeOffset.UtcNow;
                job.Song.Status = SongStatus.Failed;
                job.Song.UpdatedAt = DateTimeOffset.UtcNow;
            }, CancellationToken.None);
            await SendAsync("JobFailed", jobId, CancellationToken.None);
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "Could not persist failure for job {JobId}", jobId);
        }
    }

    private async Task SendAsync(string eventName, Guid jobId, CancellationToken cancellationToken)
    {
        ProcessingEvent? payload;
        await using (var scope = scopeFactory.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<KaraokeDbContext>();
            var job = await db.ProcessingJobs.AsNoTracking().SingleOrDefaultAsync(item => item.Id == jobId, cancellationToken);
            if (job is null)
                return;
            payload = new ProcessingEvent(job.Id, job.SongId, job.Progress, job.CurrentStep, job.Status.ToString(), job.ErrorMessage);
        }

        await hub.Clients.Group(ProcessingHub.JobGroup(jobId)).SendAsync(eventName, payload, cancellationToken);
    }

    private async Task SendAsync(string eventName, ProcessingJob job, CancellationToken cancellationToken)
    {
        var payload = new ProcessingEvent(job.Id, job.SongId, job.Progress, job.CurrentStep, job.Status.ToString(), job.ErrorMessage);
        await hub.Clients.Group(ProcessingHub.JobGroup(job.Id)).SendAsync(eventName, payload, cancellationToken);
    }
}
