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
    int PlayCount,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    IReadOnlyList<AudioTrackDto> Tracks);

public sealed record AudioTrackDto(Guid Id, string TrackType, double Duration, string StreamUrl);
public sealed record LyricWordDto(string Text, double StartTime, double EndTime);
public sealed record LyricDto(
    Guid Id,
    string Text,
    double StartTime,
    double EndTime,
    int Sequence,
    IReadOnlyList<LyricWordDto> Words,
    string OriginalText,
    string CorrectedText,
    double? ConfidenceScore,
    IReadOnlyList<string> AlternativeSuggestions,
    bool NeedsReview,
    string? CorrectionReason,
    bool NeedsAlignment);
public sealed record PlaylistDto(
    Guid Id,
    string Name,
    string? Description,
    string? CoverImage,
    DateTimeOffset CreatedAt,
    IReadOnlyList<Guid> SongIds);
public sealed record PlaybackQueueItemDto(Guid Id, Guid SongId, int SortOrder, SongDto Song);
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
public sealed record YouTubeSearchResultDto(string VideoId, string Title, string Artist, string ThumbnailUrl);
public sealed record YouTubeConfigDto(bool SearchConfigured);
public sealed record PlaylistRequest(string Name, string? Description, string? CoverImage, IReadOnlyList<Guid>? SongIds);
public sealed record AddPlaylistSongsRequest(IReadOnlyList<Guid> SongIds);
public sealed record AddPlaybackQueueItemRequest(Guid SongId);
public sealed record ReorderPlaybackQueueRequest(IReadOnlyList<Guid> ItemIds);
public sealed record LyricInput(
    string Text,
    double StartTime,
    double EndTime,
    int Sequence,
    IReadOnlyList<LyricWordDto>? Words = null,
    string? OriginalText = null,
    string? CorrectedText = null,
    double? ConfidenceScore = null,
    IReadOnlyList<string>? AlternativeSuggestions = null,
    bool NeedsReview = false,
    string? CorrectionReason = null,
    bool NeedsAlignment = false);
public sealed record ReplaceLyricsRequest(IReadOnlyList<LyricInput> Lyrics);
public sealed record UpdateLyricTextRequest(string? Text = null, double? StartTime = null, double? EndTime = null);
public sealed record ReorderLyricsRequest(IReadOnlyList<Guid> LyricIds);
public sealed record RecognizeLyricDto(Guid LyricId, string RecognizedText, string Model, string Language, double StartTime, double EndTime);
public sealed record SaveReferenceLyricsRequest(string Content, string? SourceName = null);
public sealed record CompareLyricsRequest(Guid ReferenceLyricsId);
public sealed record AnalyzeLyricsCorrectionsRequest(Guid SessionId);
public sealed record LyricsCorrectionDecision(Guid ItemId, string Status, string? SuggestedText = null);
public sealed record UpdateLyricsCorrectionDecisionsRequest(IReadOnlyList<LyricsCorrectionDecision> Decisions);
public sealed record ApplyLyricsCorrectionsRequest(Guid SessionId);
public sealed record ReferenceLyricsDto(Guid Id, string Content, string? SourceName, DateTimeOffset CreatedAt);
public sealed record LyricsCorrectionItemDto(
    Guid Id,
    int Sequence,
    string OriginalText,
    string ReferenceText,
    string SuggestedText,
    string ErrorType,
    double? ConfidenceScore,
    string Reason,
    int StartPosition,
    int EndPosition,
    int StartToken,
    int OriginalTokenCount,
    string Status);
public sealed record LyricsCorrectionSessionDto(
    Guid Id,
    Guid ReferenceLyricsId,
    string Status,
    DateTimeOffset CreatedAt,
    DateTimeOffset? CompletedAt,
    IReadOnlyList<LyricsCorrectionItemDto> Suggestions);
public sealed record LyricsVersionDto(
    Guid Id,
    int VersionNumber,
    string VersionType,
    bool IsVerified,
    DateTimeOffset CreatedAt,
    IReadOnlyList<LyricInput> Lyrics);
public sealed record SetFavoriteRequest(bool IsFavorite);
public sealed record YouTubeMetadataRequest(string Url);

public static class DtoMappings
{
    private static readonly JsonSerializerOptions LyricWordJsonOptions = new(JsonSerializerDefaults.Web);

    public static string? SerializeWords(IReadOnlyList<LyricWordDto>? words) =>
        words is { Count: > 0 } ? JsonSerializer.Serialize(words, LyricWordJsonOptions) : null;

    public static string? SerializeSuggestions(IReadOnlyList<string>? suggestions) =>
        suggestions is { Count: > 0 } ? JsonSerializer.Serialize(suggestions, LyricWordJsonOptions) : null;

    public static IReadOnlyList<LyricWordDto> DeserializeWords(string? json) =>
        string.IsNullOrWhiteSpace(json)
            ? []
            : JsonSerializer.Deserialize<List<LyricWordDto>>(json, LyricWordJsonOptions) ?? [];

    public static IReadOnlyList<string> DeserializeSuggestions(string? json) =>
        string.IsNullOrWhiteSpace(json)
            ? []
            : JsonSerializer.Deserialize<List<string>>(json, LyricWordJsonOptions) ?? [];

    public static LyricDto ToDto(this Lyric lyric) => new(
        lyric.Id,
        lyric.Text,
        lyric.StartTime,
        lyric.EndTime,
        lyric.Sequence,
        DeserializeWords(lyric.WordTimings),
        lyric.OriginalText ?? lyric.Text,
        lyric.CorrectedText ?? lyric.Text,
        lyric.ConfidenceScore,
        DeserializeSuggestions(lyric.AlternativeSuggestions),
        lyric.NeedsReview,
        lyric.CorrectionReason,
        lyric.NeedsAlignment);

    public static LyricsCorrectionItemDto ToDto(this LyricsCorrectionItem item) => new(
        item.Id,
        item.Sequence,
        item.OriginalText,
        item.ReferenceText,
        item.SuggestedText,
        item.ErrorType,
        item.ConfidenceScore,
        item.Reason,
        item.StartPosition,
        item.EndPosition,
        item.StartToken,
        item.OriginalTokenCount,
        item.Status);

    public static LyricsCorrectionSessionDto ToDto(this LyricsCorrectionSession session) => new(
        session.Id,
        session.ReferenceLyricsId,
        session.Status,
        session.CreatedAt,
        session.CompletedAt,
        session.Items.OrderBy(item => item.Sequence).Select(item => item.ToDto()).ToArray());

    public static ReferenceLyricsDto ToDto(this ReferenceLyrics reference) => new(
        reference.Id,
        reference.Content,
        reference.SourceName,
        reference.CreatedAt);

    public static LyricsVersionDto ToDto(this LyricsVersion version) => new(
        version.Id,
        version.VersionNumber,
        version.VersionType,
        version.IsVerified,
        version.CreatedAt,
        JsonSerializer.Deserialize<List<LyricInput>>(version.Content, LyricWordJsonOptions) ?? []);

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
        song.PlayCount,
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

    public static PlaybackQueueItemDto ToDto(this PlaybackQueueItem item) => new(
        item.Id,
        item.SongId,
        item.SortOrder,
        item.Song.ToDto());
}
