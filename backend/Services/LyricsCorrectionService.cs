using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Karaoke.Api.Contracts;
using Karaoke.Api.Data;
using Karaoke.Api.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace Karaoke.Api.Services;

public sealed partial class LyricsCorrectionService(KaraokeDbContext db)
{
    private const int MaxReferenceCharacters = 100_000;
    private const int MaxManualSuggestionCharacters = 4_000;
    private const int MaxManualLyricCharacters = 2_000;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public async Task<ReferenceLyrics?> GetLatestReferenceAsync(Guid songId, CancellationToken cancellationToken)
    {
        EnsureSongExists(await db.Songs.AnyAsync(song => song.Id == songId, cancellationToken));
        return await db.ReferenceLyrics.AsNoTracking()
            .Where(reference => reference.SongId == songId)
            .OrderByDescending(reference => reference.CreatedAt)
            .FirstOrDefaultAsync(cancellationToken);
    }

    public async Task<ReferenceLyrics> SaveReferenceAsync(
        Guid songId,
        SaveReferenceLyricsRequest request,
        CancellationToken cancellationToken)
    {
        EnsureSongExists(await db.Songs.AnyAsync(song => song.Id == songId, cancellationToken));
        if (string.IsNullOrWhiteSpace(request.Content) || request.Content.Length > MaxReferenceCharacters)
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_reference_lyrics",
                $"Reference lyrics must contain text and be at most {MaxReferenceCharacters} characters.");
        if (request.SourceName is { Length: > 200 })
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_reference_source",
                "Reference source names are limited to 200 characters.");

        var reference = new ReferenceLyrics
        {
            SongId = songId,
            Content = request.Content.Normalize(NormalizationForm.FormC),
            SourceName = TrimTo(request.SourceName, 200)
        };
        db.ReferenceLyrics.Add(reference);
        await db.SaveChangesAsync(cancellationToken);
        return reference;
    }

    public async Task<LyricsCorrectionSession> CompareAsync(
        Guid songId,
        CompareLyricsRequest request,
        CancellationToken cancellationToken)
    {
        var song = await db.Songs.Include(item => item.Lyrics)
            .SingleOrDefaultAsync(item => item.Id == songId, cancellationToken);
        if (song is null)
            throw SongNotFound();

        var reference = await db.ReferenceLyrics.SingleOrDefaultAsync(
            item => item.Id == request.ReferenceLyricsId && item.SongId == songId,
            cancellationToken);
        if (reference is null)
            throw new ApiException(StatusCodes.Status404NotFound, "reference_lyrics_not_found",
                "The reference lyrics were not found for this song.");

        var original = ToInputs(song.Lyrics.OrderBy(lyric => lyric.Sequence));
        LyricsTextComparisonResult comparison;
        try
        {
            comparison = LyricsTextComparison.Compare(
                string.Join('\n', original.Select(lyric => lyric.Text)),
                reference.Content);
        }
        catch (ArgumentException exception)
        {
            throw new ApiException(StatusCodes.Status400BadRequest, "lyrics_comparison_too_large", exception.Message);
        }

        var session = new LyricsCorrectionSession
        {
            SongId = songId,
            ReferenceLyricsId = reference.Id,
            OriginalLyricsHash = HashInputs(original),
            Status = "Compared",
            Items = comparison.Differences.Select((difference, sequence) => new LyricsCorrectionItem
            {
                Sequence = sequence,
                OriginalText = difference.OriginalText,
                ReferenceText = difference.ReferenceText,
                SuggestedText = difference.ReferenceText,
                ErrorType = difference.ErrorType,
                Reason = "The reference differs from Whisper. Verify both against the audio; the reference is not assumed to be correct.",
                StartPosition = difference.StartPosition,
                EndPosition = difference.EndPosition,
                StartToken = difference.StartToken,
                OriginalTokenCount = difference.OriginalTokenCount,
                Status = "Pending"
            }).ToList()
        };
        db.LyricsCorrectionSessions.Add(session);
        await db.SaveChangesAsync(cancellationToken);
        return session;
    }

    public async Task<LyricsCorrectionSession> GetSessionAsync(
        Guid songId,
        Guid sessionId,
        CancellationToken cancellationToken)
    {
        var session = await db.LyricsCorrectionSessions.Include(item => item.Items)
            .SingleOrDefaultAsync(item => item.Id == sessionId && item.SongId == songId, cancellationToken);
        return session ?? throw new ApiException(StatusCodes.Status404NotFound, "lyrics_correction_session_not_found",
            "The lyrics correction session was not found.");
    }

    public async Task UpdateDecisionsAsync(
        Guid songId,
        Guid sessionId,
        UpdateLyricsCorrectionDecisionsRequest request,
        CancellationToken cancellationToken)
    {
        var session = await GetSessionAsync(songId, sessionId, cancellationToken);
        if (session.Status == "Applied")
            throw new ApiException(StatusCodes.Status409Conflict, "lyrics_correction_already_applied",
                "This correction session has already been applied.");
        if (request.Decisions.Count is 0 or > 5_000 ||
            request.Decisions.Select(item => item.ItemId).Distinct().Count() != request.Decisions.Count)
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_correction_decisions",
                "Provide one or more unique correction decisions.");

        var items = session.Items.ToDictionary(item => item.Id);
        foreach (var decision in request.Decisions)
        {
            if (!items.TryGetValue(decision.ItemId, out var item) ||
                decision.Status is not ("Accepted" or "Rejected") ||
                decision.SuggestedText is { Length: > MaxManualSuggestionCharacters })
                throw new ApiException(StatusCodes.Status400BadRequest, "invalid_correction_decision",
                    "A correction decision is invalid or does not belong to this session.");

            if (decision.SuggestedText is not null)
                item.SuggestedText = decision.SuggestedText.Normalize(NormalizationForm.FormC);
            item.Status = decision.Status;
        }

        await db.SaveChangesAsync(cancellationToken);
    }

    public async Task<(LyricDto Lyric, LyricsVersionDto Version)> UpdateLyricTextAsync(
        Guid songId,
        Guid lyricId,
        UpdateLyricTextRequest request,
        CancellationToken cancellationToken)
    {
        if (request.Text is null && request.StartTime is null && request.EndTime is null)
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_lyric_update",
                "Provide lyric text or segment timestamps to update.");

        var text = request.Text?.Normalize(NormalizationForm.FormC).Trim();
        if (request.Text is not null && (string.IsNullOrWhiteSpace(text) || text.Length > MaxManualLyricCharacters))
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_lyric_text",
                $"Lyric text must contain text and be at most {MaxManualLyricCharacters} characters.");

        await using var transaction = await db.Database.BeginTransactionAsync(
            System.Data.IsolationLevel.Serializable, cancellationToken);
        var song = await db.Songs.Include(item => item.Lyrics)
            .SingleOrDefaultAsync(item => item.Id == songId, cancellationToken);
        if (song is null)
            throw SongNotFound();
        var lyric = song.Lyrics.SingleOrDefault(item => item.Id == lyricId);
        if (lyric is null)
            throw new ApiException(StatusCodes.Status404NotFound, "lyric_not_found",
                "The requested lyric segment was not found for this song.");

        var startTime = request.StartTime ?? lyric.StartTime;
        var endTime = request.EndTime ?? lyric.EndTime;
        if (!double.IsFinite(startTime) || !double.IsFinite(endTime) ||
            startTime < 0 || endTime <= startTime ||
            song.Duration > 0 && endTime > song.Duration + 1)
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_lyric_timing",
                "Lyric segment timestamps must be finite, non-negative, ordered, and within the song duration.");

        var previousVersion = await db.LyricsVersions
            .Where(version => version.SongId == songId)
            .OrderByDescending(version => version.VersionNumber)
            .FirstOrDefaultAsync(cancellationToken);
        var nextVersion = previousVersion?.VersionNumber + 1 ?? 1;
        db.LyricsVersions.Add(new LyricsVersion
        {
            SongId = songId,
            VersionNumber = nextVersion,
            Content = SerializeInputs(ToInputs(song.Lyrics.OrderBy(item => item.Sequence))),
            VersionType = "BeforePreviewEdit",
            IsVerified = previousVersion?.IsVerified ?? false
        });

        if (text is not null)
            ApplyManualText(lyric, text);
        if (startTime != lyric.StartTime || endTime != lyric.EndTime)
        {
            var words = DtoMappings.DeserializeWords(lyric.WordTimings);
            if (words.Any(word => word.StartTime < startTime || word.EndTime > endTime + 0.05))
            {
                lyric.WordTimings = null;
                lyric.NeedsAlignment = true;
            }
            lyric.StartTime = startTime;
            lyric.EndTime = endTime;
        }
        var verified = song.Lyrics.All(item => !item.NeedsReview && !item.NeedsAlignment);
        var version = new LyricsVersion
        {
            SongId = songId,
            VersionNumber = nextVersion + 1,
            Content = SerializeInputs(ToInputs(song.Lyrics.OrderBy(item => item.Sequence))),
            VersionType = verified ? "Verified" : "PreviewEdit",
            IsVerified = verified
        };
        db.LyricsVersions.Add(version);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        return (lyric.ToDto(), version.ToDto());
    }

    public async Task<LyricDto> AddLyricAsync(
        Guid songId,
        LyricInput request,
        CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(
            System.Data.IsolationLevel.Serializable, cancellationToken);
        var song = await db.Songs.Include(item => item.Lyrics)
            .SingleOrDefaultAsync(item => item.Id == songId, cancellationToken);
        if (song is null)
            throw SongNotFound();
        if (song.Lyrics.Count >= 10_000)
            throw new ApiException(StatusCodes.Status400BadRequest, "too_many_lyrics",
                "A song can contain at most 10,000 lyric segments.");
        ValidateManualLyric(song, request);

        var versionNumber = await AddBeforeStructureVersionAsync(song, cancellationToken);
        var text = request.Text.Normalize(NormalizationForm.FormC).Trim();
        var lyric = new Lyric
        {
            SongId = songId,
            Text = text,
            OriginalText = TrimTo(request.OriginalText, MaxManualLyricCharacters) ?? text,
            CorrectedText = TrimTo(request.CorrectedText, MaxManualLyricCharacters) ?? text,
            ConfidenceScore = request.ConfidenceScore,
            AlternativeSuggestions = DtoMappings.SerializeSuggestions(request.AlternativeSuggestions),
            NeedsReview = request.NeedsReview,
            NeedsAlignment = request.NeedsAlignment,
            CorrectionReason = TrimTo(request.CorrectionReason, 1000),
            StartTime = request.StartTime,
            EndTime = request.EndTime,
            WordTimings = DtoMappings.SerializeWords(request.Words),
            Sequence = song.Lyrics.Count == 0 ? 0 : song.Lyrics.Max(item => item.Sequence) + 1
        };
        db.Lyrics.Add(lyric);
        song.UpdatedAt = DateTimeOffset.UtcNow;
        AddAfterStructureVersion(song, versionNumber + 1);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return lyric.ToDto();
    }

    public async Task DeleteLyricAsync(Guid songId, Guid lyricId, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(
            System.Data.IsolationLevel.Serializable, cancellationToken);
        var song = await db.Songs.Include(item => item.Lyrics)
            .SingleOrDefaultAsync(item => item.Id == songId, cancellationToken);
        if (song is null)
            throw SongNotFound();
        var lyric = song.Lyrics.SingleOrDefault(item => item.Id == lyricId);
        if (lyric is null)
            throw new ApiException(StatusCodes.Status404NotFound, "lyric_not_found",
                "The requested lyric segment was not found for this song.");

        var versionNumber = await AddBeforeStructureVersionAsync(song, cancellationToken);
        db.Lyrics.Remove(lyric);
        song.Lyrics.Remove(lyric);
        await db.SaveChangesAsync(cancellationToken);
        var remaining = song.Lyrics.OrderBy(item => item.Sequence).ToArray();
        for (var index = 0; index < remaining.Length; index++)
            remaining[index].Sequence = index;
        song.UpdatedAt = DateTimeOffset.UtcNow;
        AddAfterStructureVersion(song, versionNumber + 1);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<LyricDto>> ReorderLyricsAsync(
        Guid songId,
        ReorderLyricsRequest request,
        CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(
            System.Data.IsolationLevel.Serializable, cancellationToken);
        var song = await db.Songs.Include(item => item.Lyrics)
            .SingleOrDefaultAsync(item => item.Id == songId, cancellationToken);
        if (song is null)
            throw SongNotFound();
        if (request.LyricIds is null ||
            request.LyricIds.Count != song.Lyrics.Count ||
            request.LyricIds.Distinct().Count() != request.LyricIds.Count ||
            request.LyricIds.Any(id => song.Lyrics.All(item => item.Id != id)))
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_lyric_order",
                "Provide each existing lyric segment exactly once.");

        var ordered = request.LyricIds
            .Select(id => song.Lyrics.Single(item => item.Id == id))
            .ToArray();
        var versionNumber = await AddBeforeStructureVersionAsync(song, cancellationToken);
        var offset = song.Lyrics.Select(item => item.Sequence).DefaultIfEmpty(-1).Max() + ordered.Length + 1;
        for (var index = 0; index < ordered.Length; index++)
            ordered[index].Sequence = offset + index;
        await db.SaveChangesAsync(cancellationToken);

        for (var index = 0; index < ordered.Length; index++)
            ordered[index].Sequence = index;
        song.UpdatedAt = DateTimeOffset.UtcNow;
        AddAfterStructureVersion(song, versionNumber + 1);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return ordered.Select(item => item.ToDto()).ToArray();
    }

    private async Task<int> AddBeforeStructureVersionAsync(Song song, CancellationToken cancellationToken)
    {
        var latest = await db.LyricsVersions
            .Where(version => version.SongId == song.Id)
            .OrderByDescending(version => version.VersionNumber)
            .FirstOrDefaultAsync(cancellationToken);
        var versionNumber = latest?.VersionNumber + 1 ?? 1;
        db.LyricsVersions.Add(new LyricsVersion
        {
            SongId = song.Id,
            VersionNumber = versionNumber,
            Content = SerializeInputs(ToInputs(song.Lyrics.OrderBy(item => item.Sequence))),
            VersionType = "BeforeTranscriptStructureEdit",
            IsVerified = latest?.IsVerified ?? false
        });
        return versionNumber;
    }

    private void AddAfterStructureVersion(Song song, int versionNumber)
    {
        var verified = song.Lyrics.All(item => !item.NeedsReview && !item.NeedsAlignment);
        db.LyricsVersions.Add(new LyricsVersion
        {
            SongId = song.Id,
            VersionNumber = versionNumber,
            Content = SerializeInputs(ToInputs(song.Lyrics.OrderBy(item => item.Sequence))),
            VersionType = verified ? "TranscriptStructureEdit" : "TranscriptDraft",
            IsVerified = verified
        });
    }

    private static void ValidateManualLyric(Song song, LyricInput request)
    {
        if (string.IsNullOrWhiteSpace(request.Text) || request.Text.Length > MaxManualLyricCharacters ||
            request.OriginalText is { Length: > MaxManualLyricCharacters } ||
            request.CorrectedText is { Length: > MaxManualLyricCharacters } ||
            request.ConfidenceScore is { } confidence && (!double.IsFinite(confidence) || confidence is < 0 or > 1) ||
            request.AlternativeSuggestions is { Count: > 10 } ||
            request.AlternativeSuggestions?.Any(suggestion =>
                string.IsNullOrWhiteSpace(suggestion) || suggestion.Length > MaxManualLyricCharacters) == true ||
            request.CorrectionReason is { Length: > 1000 } ||
            !double.IsFinite(request.StartTime) || !double.IsFinite(request.EndTime) ||
            request.StartTime < 0 || request.EndTime <= request.StartTime ||
            song.Duration > 0 && request.EndTime > song.Duration + 1 ||
            request.Words is { Count: > 2000 } ||
            request.Words?.Any(word =>
                string.IsNullOrWhiteSpace(word.Text) || word.Text.Length > 200 ||
                !double.IsFinite(word.StartTime) || !double.IsFinite(word.EndTime) ||
                word.StartTime < request.StartTime || word.EndTime <= word.StartTime ||
                word.EndTime > request.EndTime + 0.05) == true)
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_lyric",
                "Lyric text, word timings, and timestamps must be valid and within the song duration.");
    }

    public async Task<(IReadOnlyList<LyricDto> Lyrics, LyricsVersionDto Version)> ApplyAsync(
        Guid songId,
        Guid sessionId,
        CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(
            System.Data.IsolationLevel.Serializable, cancellationToken);
        var song = await db.Songs.Include(item => item.Lyrics)
            .SingleOrDefaultAsync(item => item.Id == songId, cancellationToken);
        if (song is null)
            throw SongNotFound();

        var session = await db.LyricsCorrectionSessions.Include(item => item.Items)
            .SingleOrDefaultAsync(item => item.Id == sessionId && item.SongId == songId, cancellationToken);
        if (session is null)
            throw new ApiException(StatusCodes.Status404NotFound, "lyrics_correction_session_not_found",
                "The lyrics correction session was not found.");
        if (session.Status == "Applied")
            throw new ApiException(StatusCodes.Status409Conflict, "lyrics_correction_already_applied",
                "This correction session has already been applied.");
        if (session.Items.Any(item => item.Status == "Pending"))
            throw new ApiException(StatusCodes.Status409Conflict, "corrections_need_review",
                "Accept or reject every proposed correction before applying the lyrics.");

        var lines = song.Lyrics.OrderBy(lyric => lyric.Sequence).ToArray();
        var inputs = ToInputs(lines);
        if (!string.Equals(session.OriginalLyricsHash, HashInputs(inputs), StringComparison.Ordinal))
            throw new ApiException(StatusCodes.Status409Conflict, "lyrics_changed_since_comparison",
                "The lyrics changed after comparison. Compare the reference again before applying suggestions.");
        if (lines.Length == 0 && session.Items.Any(item => item.Status == "Accepted"))
            throw new ApiException(StatusCodes.Status409Conflict, "lyrics_have_no_timestamps",
                "Corrections cannot be applied because there are no existing lyric timestamps to preserve.");

        var previousVersion = await db.LyricsVersions
            .Where(version => version.SongId == songId)
            .OrderByDescending(version => version.VersionNumber)
            .FirstOrDefaultAsync(cancellationToken);
        var nextVersion = previousVersion?.VersionNumber + 1 ?? 1;
        var beforeVersion = new LyricsVersion
        {
            SongId = songId,
            VersionNumber = nextVersion,
            Content = SerializeInputs(inputs),
            VersionType = "BeforeCorrection",
            IsVerified = previousVersion?.IsVerified ?? false
        };
        db.LyricsVersions.Add(beforeVersion);

        ApplyAcceptedItems(lines, session.Items.Where(item => item.Status == "Accepted").OrderBy(item => item.StartToken).ToArray());
        foreach (var lyric in lines)
            lyric.NeedsReview = false;

        session.Status = "Applied";
        session.CompletedAt = DateTimeOffset.UtcNow;
        var verifiedVersion = new LyricsVersion
        {
            SongId = songId,
            VersionNumber = nextVersion + 1,
            Content = SerializeInputs(ToInputs(lines)),
            VersionType = "Verified",
            IsVerified = true
        };
        db.LyricsVersions.Add(verifiedVersion);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        return (lines.Select(lyric => lyric.ToDto()).ToArray(), verifiedVersion.ToDto());
    }

    public async Task<IReadOnlyList<LyricsVersionDto>> GetVersionsAsync(Guid songId, CancellationToken cancellationToken)
    {
        EnsureSongExists(await db.Songs.AnyAsync(song => song.Id == songId, cancellationToken));
        var versions = await db.LyricsVersions.AsNoTracking()
            .Where(version => version.SongId == songId)
            .OrderByDescending(version => version.VersionNumber)
            .ToListAsync(cancellationToken);
        return versions.Select(version => version.ToDto()).ToArray();
    }

    public async Task<(IReadOnlyList<LyricDto> Lyrics, LyricsVersionDto Version)> RestoreAsync(
        Guid songId,
        Guid versionId,
        CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(
            System.Data.IsolationLevel.Serializable, cancellationToken);
        var song = await db.Songs.Include(item => item.Lyrics)
            .SingleOrDefaultAsync(item => item.Id == songId, cancellationToken);
        if (song is null)
            throw SongNotFound();
        var source = await db.LyricsVersions.SingleOrDefaultAsync(
            version => version.Id == versionId && version.SongId == songId,
            cancellationToken);
        if (source is null)
            throw new ApiException(StatusCodes.Status404NotFound, "lyrics_version_not_found",
                "The requested lyrics version was not found.");

        var currentVersion = await db.LyricsVersions
            .Where(version => version.SongId == songId)
            .OrderByDescending(version => version.VersionNumber)
            .FirstOrDefaultAsync(cancellationToken);
        var nextVersion = currentVersion?.VersionNumber + 1 ?? 1;
        db.LyricsVersions.Add(new LyricsVersion
        {
            SongId = songId,
            VersionNumber = nextVersion,
            Content = SerializeInputs(ToInputs(song.Lyrics.OrderBy(lyric => lyric.Sequence))),
            VersionType = "BeforeRestore",
            IsVerified = currentVersion?.IsVerified ?? false
        });

        var restoredInputs = JsonSerializer.Deserialize<List<LyricInput>>(source.Content, JsonOptions) ?? [];
        db.Lyrics.RemoveRange(song.Lyrics);
        song.Lyrics.Clear();
        var restoredLyrics = restoredInputs.OrderBy(lyric => lyric.Sequence).Select(input => FromInput(song.Id, input, !source.IsVerified)).ToArray();
        foreach (var lyric in restoredLyrics)
            song.Lyrics.Add(lyric);
        db.Lyrics.AddRange(restoredLyrics);

        var restoredVersion = new LyricsVersion
        {
            SongId = songId,
            VersionNumber = nextVersion + 1,
            Content = SerializeInputs(ToInputs(restoredLyrics)),
            VersionType = "Restored",
            IsVerified = source.IsVerified
        };
        db.LyricsVersions.Add(restoredVersion);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        return (restoredLyrics.Select(lyric => lyric.ToDto()).ToArray(), restoredVersion.ToDto());
    }

    private static void ApplyAcceptedItems(IReadOnlyList<Lyric> lines, IReadOnlyList<LyricsCorrectionItem> items)
    {
        if (items.Count == 0)
            return;

        var sourceTokens = lines.SelectMany((line, segmentIndex) =>
            TokenRegex().Matches(line.Text).Select(match => new SegmentToken(match.Value, segmentIndex))).ToArray();
        var output = Enumerable.Range(0, lines.Count).Select(_ => new List<string>()).ToArray();
        var needsAlignment = new HashSet<int>();
        var cursor = 0;

        void CopyOriginalRange(int start, int end)
        {
            for (var index = start; index < end; index++)
                output[sourceTokens[index].SegmentIndex].Add(sourceTokens[index].Text);
        }

        foreach (var item in items)
        {
            if (item.StartToken < cursor || item.StartToken > sourceTokens.Length ||
                item.OriginalTokenCount < 0 || item.StartToken + item.OriginalTokenCount > sourceTokens.Length)
                throw new ApiException(StatusCodes.Status409Conflict, "invalid_correction_positions",
                    "The saved correction positions no longer match the current lyrics.");

            CopyOriginalRange(cursor, item.StartToken);
            var originalRange = sourceTokens.Skip(item.StartToken).Take(item.OriginalTokenCount).ToArray();
            var replacementTokens = TokenRegex().Matches(item.SuggestedText).Select(match => match.Value).ToArray();
            var affectedSegments = originalRange.Select(token => token.SegmentIndex).Distinct().ToArray();
            var significantChange = originalRange.Length != replacementTokens.Length ||
                originalRange.Length > 1 && !string.Equals(
                    string.Join(' ', originalRange.Select(token => token.Text)),
                    string.Join(' ', replacementTokens),
                    StringComparison.Ordinal);

            if (originalRange.Length == 0 && replacementTokens.Length > 0)
            {
                var anchor = item.StartToken > 0
                    ? sourceTokens[item.StartToken - 1].SegmentIndex
                    : sourceTokens.Length > 0 ? sourceTokens[0].SegmentIndex : 0;
                output[anchor].AddRange(replacementTokens);
                affectedSegments = [anchor];
            }
            else
            {
                for (var index = 0; index < replacementTokens.Length; index++)
                {
                    var sourceIndex = Math.Min(originalRange.Length - 1,
                        (int)((long)index * originalRange.Length / replacementTokens.Length));
                    output[originalRange[sourceIndex].SegmentIndex].Add(replacementTokens[index]);
                }
            }

            if (significantChange)
                foreach (var segment in affectedSegments)
                    needsAlignment.Add(segment);
            cursor = item.StartToken + item.OriginalTokenCount;
        }

        CopyOriginalRange(cursor, sourceTokens.Length);
        for (var segmentIndex = 0; segmentIndex < lines.Count; segmentIndex++)
        {
            var line = lines[segmentIndex];
            var originalTokens = sourceTokens.Count(token => token.SegmentIndex == segmentIndex);
            var nextText = string.Join(' ', output[segmentIndex]);
            var nextTokens = output[segmentIndex];
            if (!string.Equals(line.Text, nextText, StringComparison.Ordinal))
            {
                line.Text = nextText;
                line.CorrectedText = nextText;
                var words = DtoMappings.DeserializeWords(line.WordTimings);
                if (needsAlignment.Contains(segmentIndex) || originalTokens != nextTokens.Count)
                {
                    line.NeedsAlignment = true;
                    line.WordTimings = null;
                }
                else if (words.Count > 0)
                {
                    if (words.Count == nextTokens.Count)
                        line.WordTimings = DtoMappings.SerializeWords(words.Select((word, index) =>
                            word with { Text = nextTokens[index] }).ToArray());
                    else
                    {
                        line.NeedsAlignment = true;
                        line.WordTimings = null;
                    }
                }
            }
        }
    }

    private static void ApplyManualText(Lyric lyric, string text)
    {
        var oldTokens = TokenRegex().Matches(lyric.Text).Select(match => match.Value).ToArray();
        var newTokens = TokenRegex().Matches(text).Select(match => match.Value).ToArray();
        var changedTokens = oldTokens.Zip(newTokens, (oldToken, newToken) =>
            !string.Equals(oldToken, newToken, StringComparison.Ordinal)).Count(changed => changed);
        var needsAlignment = oldTokens.Length != newTokens.Length || changedTokens > 1;
        var words = DtoMappings.DeserializeWords(lyric.WordTimings);

        if (!string.Equals(lyric.Text, text, StringComparison.Ordinal))
        {
            if (words.Count > 0)
            {
                if (!needsAlignment && words.Count == newTokens.Length)
                    lyric.WordTimings = DtoMappings.SerializeWords(words.Select((word, index) =>
                        word with { Text = newTokens[index] }).ToArray());
                else
                {
                    lyric.WordTimings = null;
                    lyric.NeedsAlignment = true;
                }
            }
            else if (needsAlignment)
            {
                lyric.NeedsAlignment = true;
            }
        }

        lyric.OriginalText ??= lyric.Text;
        lyric.Text = text;
        lyric.CorrectedText = text;
        lyric.NeedsReview = false;
        lyric.CorrectionReason = null;
    }

    private static Lyric FromInput(Guid songId, LyricInput input, bool requireReview) => new()
    {
        SongId = songId,
        Text = input.Text,
        OriginalText = input.OriginalText,
        CorrectedText = input.CorrectedText,
        ConfidenceScore = input.ConfidenceScore,
        AlternativeSuggestions = DtoMappings.SerializeSuggestions(input.AlternativeSuggestions),
        NeedsReview = requireReview || input.NeedsReview,
        NeedsAlignment = input.NeedsAlignment,
        CorrectionReason = input.CorrectionReason,
        StartTime = input.StartTime,
        EndTime = input.EndTime,
        WordTimings = DtoMappings.SerializeWords(input.Words),
        Sequence = input.Sequence
    };

    private static LyricInput[] ToInputs(IEnumerable<Lyric> lyrics) => lyrics.Select(lyric => new LyricInput(
        lyric.Text,
        lyric.StartTime,
        lyric.EndTime,
        lyric.Sequence,
        DtoMappings.DeserializeWords(lyric.WordTimings),
        lyric.OriginalText,
        lyric.CorrectedText,
        lyric.ConfidenceScore,
        DtoMappings.DeserializeSuggestions(lyric.AlternativeSuggestions),
        lyric.NeedsReview,
        lyric.CorrectionReason,
        lyric.NeedsAlignment)).ToArray();

    private static string SerializeInputs(IEnumerable<LyricInput> inputs) => JsonSerializer.Serialize(inputs, JsonOptions);

    private static string HashInputs(IEnumerable<LyricInput> inputs) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(SerializeInputs(inputs))));

    private static string? TrimTo(string? value, int maxLength)
    {
        var trimmed = value?.Trim();
        return string.IsNullOrEmpty(trimmed) ? null : trimmed[..Math.Min(trimmed.Length, maxLength)];
    }

    private static void EnsureSongExists(bool exists)
    {
        if (!exists)
            throw SongNotFound();
    }

    private static ApiException SongNotFound() =>
        new(StatusCodes.Status404NotFound, "song_not_found", "The requested song was not found.");

    [GeneratedRegex(@"\S+", RegexOptions.CultureInvariant)]
    private static partial Regex TokenRegex();

    private sealed record SegmentToken(string Text, int SegmentIndex);
}
