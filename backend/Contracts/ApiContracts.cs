using System.Text.Json;
using Karaoke.Api.Data;

namespace Karaoke.Api.Contracts;

public sealed record ApiResponse<T>(T Data, object? Meta = null);

public sealed record SongDto(
    Guid Id,
    string Title,
    string Artist,
    string? ThumbnailUrl,
    string SourceType,
    string? SourceUrl,
    double Duration,
    string Status,
    bool IsFavorite,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    IReadOnlyList<AudioTrackDto> Tracks);

public sealed record AudioTrackDto(Guid Id, string TrackType, double Duration, string StreamUrl);
public sealed record LyricWordDto(string Text, double StartTime, double EndTime);
public sealed record LyricDto(Guid Id, string Text, double StartTime, double EndTime, int Sequence, IReadOnlyList<LyricWordDto> Words);
public sealed record PlaylistDto(
    Guid Id,
    string Name,
    string? Description,
    string? CoverImage,
    DateTimeOffset CreatedAt,
    IReadOnlyList<Guid> SongIds);
public sealed record ProcessingJobDto(
    Guid Id,
    Guid SongId,
    string JobType,
    string Status,
    int Progress,
    string CurrentStep,
    string? ErrorMessage,
    DateTimeOffset CreatedAt,
    DateTimeOffset? StartedAt,
    DateTimeOffset? CompletedAt);
public sealed record ProcessingEvent(
    Guid JobId,
    Guid SongId,
    int Progress,
    string CurrentStep,
    string Status,
    string? ErrorMessage = null);
public sealed record YouTubeMetadataDto(string VideoId, string Title, string Artist, string ThumbnailUrl);
public sealed record PlaylistRequest(string Name, string? Description, string? CoverImage, IReadOnlyList<Guid>? SongIds);
public sealed record AddPlaylistSongsRequest(IReadOnlyList<Guid> SongIds);
public sealed record LyricInput(string Text, double StartTime, double EndTime, int Sequence, IReadOnlyList<LyricWordDto>? Words = null);
public sealed record ReplaceLyricsRequest(IReadOnlyList<LyricInput> Lyrics);
public sealed record SetFavoriteRequest(bool IsFavorite);
public sealed record YouTubeMetadataRequest(string Url);

public static class DtoMappings
{
    private static readonly JsonSerializerOptions LyricWordJsonOptions = new(JsonSerializerDefaults.Web);

    public static string? SerializeWords(IReadOnlyList<LyricWordDto>? words) =>
        words is { Count: > 0 } ? JsonSerializer.Serialize(words, LyricWordJsonOptions) : null;

    public static IReadOnlyList<LyricWordDto> DeserializeWords(string? json) =>
        string.IsNullOrWhiteSpace(json)
            ? []
            : JsonSerializer.Deserialize<List<LyricWordDto>>(json, LyricWordJsonOptions) ?? [];

    public static LyricDto ToDto(this Lyric lyric) => new(
        lyric.Id,
        lyric.Text,
        lyric.StartTime,
        lyric.EndTime,
        lyric.Sequence,
        DeserializeWords(lyric.WordTimings));

    public static SongDto ToDto(this Song song) => new(
        song.Id,
        song.Title,
        song.Artist,
        song.ThumbnailUrl,
        song.SourceType,
        song.SourceUrl,
        song.Duration,
        song.Status.ToString(),
        song.IsFavorite,
        song.CreatedAt,
        song.UpdatedAt,
        song.AudioTracks.OrderBy(track => track.TrackType)
            .Select(track => new AudioTrackDto(
                track.Id,
                track.TrackType.ToString(),
                track.Duration,
                $"/api/audio/{track.Id}/stream"))
            .ToArray());

    public static ProcessingJobDto ToDto(this ProcessingJob job) => new(
        job.Id,
        job.SongId,
        job.JobType,
        job.Status.ToString(),
        job.Progress,
        job.CurrentStep,
        job.ErrorMessage,
        job.CreatedAt,
        job.StartedAt,
        job.CompletedAt);

    public static PlaylistDto ToDto(this Playlist playlist) => new(
        playlist.Id,
        playlist.Name,
        playlist.Description,
        playlist.CoverImage,
        playlist.CreatedAt,
        playlist.Songs.OrderBy(item => item.SortOrder).Select(item => item.SongId).ToArray());
}
