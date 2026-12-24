namespace Karaoke.Api.Data;

public enum SongStatus
{
    Uploaded,
    Queued,
    Processing,
    Ready,
    Failed
}

public enum JobStatus
{
    Queued,
    Processing,
    Completed,
    Failed,
    Cancelled
}

public enum TrackType
{
    Original,
    Vocal,
    Instrumental
}

public sealed class Song
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public required string Title { get; set; }
    public required string Artist { get; set; }
    public string? ThumbnailUrl { get; set; }
    public required string SourceType { get; set; }
    public string? SourceUrl { get; set; }
    public double Duration { get; set; }
    public SongStatus Status { get; set; } = SongStatus.Uploaded;
    public bool IsFavorite { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset UpdatedAt { get; set; } = DateTimeOffset.UtcNow;
    public ICollection<AudioTrack> AudioTracks { get; set; } = new List<AudioTrack>();
    public ICollection<ProcessingJob> ProcessingJobs { get; set; } = new List<ProcessingJob>();
    public ICollection<Lyric> Lyrics { get; set; } = new List<Lyric>();
    public ICollection<PlaylistSong> PlaylistSongs { get; set; } = new List<PlaylistSong>();
    public RecentPlay? RecentPlay { get; set; }
}

public sealed class RecentPlay
{
    public Guid SongId { get; set; }
    public DateTimeOffset PlayedAt { get; set; } = DateTimeOffset.UtcNow;
    public Song Song { get; set; } = null!;
}

public sealed class ProcessingJob
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid SongId { get; set; }
    public required string JobType { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public JobStatus Status { get; set; } = JobStatus.Queued;
    public int Progress { get; set; }
    public string CurrentStep { get; set; } = "Queued";
    public string? ErrorMessage { get; set; }
    public DateTimeOffset? StartedAt { get; set; }
    public DateTimeOffset? CompletedAt { get; set; }
    public string? WorkerJobId { get; set; }
    public Song Song { get; set; } = null!;
}

public sealed class AudioTrack
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid SongId { get; set; }
    public TrackType TrackType { get; set; }
    public required string FilePath { get; set; }
    public double Duration { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public Song Song { get; set; } = null!;
}

public sealed class Lyric
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid SongId { get; set; }
    public required string Text { get; set; }
    public double StartTime { get; set; }
    public double EndTime { get; set; }
    public string? WordTimings { get; set; }
    public int Sequence { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public Song Song { get; set; } = null!;
}

public sealed class Playlist
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public required string Name { get; set; }
    public string? Description { get; set; }
    public string? CoverImage { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public ICollection<PlaylistSong> Songs { get; set; } = new List<PlaylistSong>();
}

public sealed class PlaylistSong
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid PlaylistId { get; set; }
    public Guid SongId { get; set; }
    public int SortOrder { get; set; }
    public Playlist Playlist { get; set; } = null!;
    public Song Song { get; set; } = null!;
}
