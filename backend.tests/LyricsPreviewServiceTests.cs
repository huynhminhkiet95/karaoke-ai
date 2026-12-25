using Karaoke.Api.Contracts;
using Karaoke.Api.Data;
using Karaoke.Api.Infrastructure;
using Karaoke.Api.Services;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

namespace Karaoke.Api.Tests;

public sealed class LyricsPreviewServiceTests
{
    [Fact]
    public async Task Manual_preview_edit_preserves_segment_timing_and_saves_a_verified_version()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var song = new Song { Title = "Preview song", Artist = "Artist", SourceType = "Upload" };
        var lyric = new Lyric
        {
            Song = song,
            Text = "Anh mãi bên nhâu",
            OriginalText = "Anh mãi bên nhâu",
            StartTime = 12.5,
            EndTime = 16.75,
            Sequence = 0,
            NeedsReview = true
        };
        db.AddRange(song, lyric);
        await db.SaveChangesAsync();

        var service = new LyricsCorrectionService(db);
        var result = await service.UpdateLyricTextAsync(
            song.Id, lyric.Id, new UpdateLyricTextRequest("Anh mãi bên nhau"), CancellationToken.None);

        Assert.Equal("Anh mãi bên nhau", result.Lyric.Text);
        Assert.Equal("Anh mãi bên nhâu", result.Lyric.OriginalText);
        Assert.Equal(12.5, result.Lyric.StartTime);
        Assert.Equal(16.75, result.Lyric.EndTime);
        Assert.False(result.Lyric.NeedsReview);
        Assert.False(result.Lyric.NeedsAlignment);
        Assert.True(result.Version.IsVerified);
        Assert.Equal(2, await db.LyricsVersions.CountAsync());
    }

    [Fact]
    public async Task Multiword_edit_is_saved_but_marked_for_alignment()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var song = new Song { Title = "Preview song", Artist = "Artist", SourceType = "Upload" };
        var lyric = new Lyric
        {
            Song = song,
            Text = "Anh mãi bên nhâu",
            WordTimings = DtoMappings.SerializeWords([
                new LyricWordDto("Anh", 1.1, 1.4),
                new LyricWordDto("mãi", 1.5, 1.8),
                new LyricWordDto("bên", 1.9, 2.1),
                new LyricWordDto("nhâu", 2.2, 2.6)
            ]),
            StartTime = 1,
            EndTime = 4,
            Sequence = 0
        };
        db.AddRange(song, lyric);
        await db.SaveChangesAsync();

        var service = new LyricsCorrectionService(db);
        var result = await service.UpdateLyricTextAsync(
            song.Id, lyric.Id, new UpdateLyricTextRequest("Em luôn ở đó"), CancellationToken.None);

        Assert.Equal("Em luôn ở đó", result.Lyric.Text);
        Assert.True(result.Lyric.NeedsAlignment);
        Assert.Empty(result.Lyric.Words);
        Assert.False(result.Version.IsVerified);
    }

    [Fact]
    public async Task Single_word_edit_keeps_the_existing_word_timestamps()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var song = new Song { Title = "Preview song", Artist = "Artist", SourceType = "Upload" };
        var lyric = new Lyric
        {
            Song = song,
            Text = "Anh mãi bên nhâu",
            WordTimings = DtoMappings.SerializeWords([
                new LyricWordDto("Anh", 1.1, 1.4),
                new LyricWordDto("mãi", 1.5, 1.8),
                new LyricWordDto("bên", 1.9, 2.1),
                new LyricWordDto("nhâu", 2.2, 2.6)
            ]),
            StartTime = 1,
            EndTime = 4,
            Sequence = 0
        };
        db.AddRange(song, lyric);
        await db.SaveChangesAsync();

        var service = new LyricsCorrectionService(db);
        var result = await service.UpdateLyricTextAsync(
            song.Id, lyric.Id, new UpdateLyricTextRequest("Anh mãi bên nhau"), CancellationToken.None);

        Assert.False(result.Lyric.NeedsAlignment);
        Assert.Equal(["Anh", "mãi", "bên", "nhau"], result.Lyric.Words.Select(word => word.Text));
        Assert.Equal([1.1, 1.5, 1.9, 2.2], result.Lyric.Words.Select(word => word.StartTime));
    }

    [Fact]
    public async Task Manual_preview_edit_rejects_empty_text()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var service = new LyricsCorrectionService(db);

        var error = await Assert.ThrowsAsync<ApiException>(() => service.UpdateLyricTextAsync(
            Guid.NewGuid(), Guid.NewGuid(), new UpdateLyricTextRequest(" "), CancellationToken.None));

        Assert.Equal("invalid_lyric_text", error.Code);
    }

    [Fact]
    public async Task Manual_preview_timing_edit_preserves_text_and_saves_a_version()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var song = new Song { Title = "Preview song", Artist = "Artist", SourceType = "Upload", Duration = 20 };
        var lyric = new Lyric
        {
            Song = song,
            Text = "Anh mãi bên nhau",
            StartTime = 1,
            EndTime = 4,
            Sequence = 0
        };
        db.AddRange(song, lyric);
        await db.SaveChangesAsync();

        var result = await new LyricsCorrectionService(db).UpdateLyricTextAsync(
            song.Id, lyric.Id, new UpdateLyricTextRequest(StartTime: 1.25, EndTime: 4.5), CancellationToken.None);

        Assert.Equal("Anh mãi bên nhau", result.Lyric.Text);
        Assert.Equal(1.25, result.Lyric.StartTime);
        Assert.Equal(4.5, result.Lyric.EndTime);
        Assert.Equal(2, await db.LyricsVersions.CountAsync());
    }

    [Fact]
    public async Task Manual_preview_timing_edit_rejects_invalid_ranges_without_saving()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var song = new Song { Title = "Preview song", Artist = "Artist", SourceType = "Upload", Duration = 20 };
        var lyric = new Lyric { Song = song, Text = "Anh mãi", StartTime = 1, EndTime = 4, Sequence = 0 };
        db.AddRange(song, lyric);
        await db.SaveChangesAsync();

        var error = await Assert.ThrowsAsync<ApiException>(() => new LyricsCorrectionService(db).UpdateLyricTextAsync(
            song.Id, lyric.Id, new UpdateLyricTextRequest(StartTime: 5), CancellationToken.None));

        Assert.Equal("invalid_lyric_timing", error.Code);
        Assert.Equal(1, lyric.StartTime);
        Assert.Empty(await db.LyricsVersions.ToListAsync());
    }

    [Fact]
    public async Task Manual_preview_timing_edit_clears_word_times_that_fall_outside_the_new_segment()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var song = new Song { Title = "Preview song", Artist = "Artist", SourceType = "Upload", Duration = 20 };
        var lyric = new Lyric
        {
            Song = song,
            Text = "Anh mãi",
            StartTime = 1,
            EndTime = 4,
            Sequence = 0,
            WordTimings = DtoMappings.SerializeWords([
                new LyricWordDto("Anh", 1.1, 1.5),
                new LyricWordDto("mãi", 2, 2.5)
            ])
        };
        db.AddRange(song, lyric);
        await db.SaveChangesAsync();

        var result = await new LyricsCorrectionService(db).UpdateLyricTextAsync(
            song.Id, lyric.Id, new UpdateLyricTextRequest(EndTime: 2.25), CancellationToken.None);

        Assert.Empty(result.Lyric.Words);
        Assert.True(result.Lyric.NeedsAlignment);
    }

    [Fact]
    public async Task Manual_lyric_can_be_added_and_deleted_without_changing_other_timestamps()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var song = new Song { Title = "Preview song", Artist = "Artist", SourceType = "Upload", Duration = 30 };
        var existing = new Lyric { Song = song, Text = "Existing line", StartTime = 1, EndTime = 3, Sequence = 0 };
        db.AddRange(song, existing);
        await db.SaveChangesAsync();
        var service = new LyricsCorrectionService(db);

        var added = await service.AddLyricAsync(song.Id,
            new LyricInput("Manual line", 5, 8, 0), CancellationToken.None);
        await service.DeleteLyricAsync(song.Id, existing.Id, CancellationToken.None);

        var remaining = await db.Lyrics.SingleAsync();
        Assert.Equal(added.Id, remaining.Id);
        Assert.Equal(0, remaining.Sequence);
        Assert.Equal(5, remaining.StartTime);
        Assert.Equal(8, remaining.EndTime);
        Assert.Equal(4, await db.LyricsVersions.CountAsync());
    }

    [Fact]
    public async Task Reordering_lyrics_changes_sequence_without_changing_timestamps()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var song = new Song { Title = "Preview song", Artist = "Artist", SourceType = "Upload", Duration = 30 };
        var first = new Lyric { Song = song, Text = "First", StartTime = 1, EndTime = 3, Sequence = 0 };
        var second = new Lyric { Song = song, Text = "Second", StartTime = 5, EndTime = 7, Sequence = 1 };
        var third = new Lyric { Song = song, Text = "Third", StartTime = 9, EndTime = 11, Sequence = 2 };
        db.AddRange(song, first, second, third);
        await db.SaveChangesAsync();

        var result = await new LyricsCorrectionService(db).ReorderLyricsAsync(
            song.Id, new ReorderLyricsRequest([third.Id, first.Id, second.Id]), CancellationToken.None);

        Assert.Equal([third.Id, first.Id, second.Id], result.Select(item => item.Id));
        Assert.Equal([0, 1, 2], result.Select(item => item.Sequence));
        Assert.Equal([9d, 1d, 5d], result.Select(item => item.StartTime));
        Assert.Equal([1, 2], await db.LyricsVersions.Select(version => version.VersionNumber).ToListAsync());
    }

    [Fact]
    public async Task Reordering_requires_each_existing_lyric_exactly_once()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var song = new Song { Title = "Preview song", Artist = "Artist", SourceType = "Upload" };
        var lyric = new Lyric { Song = song, Text = "First", StartTime = 1, EndTime = 3, Sequence = 0 };
        db.AddRange(song, lyric);
        await db.SaveChangesAsync();

        var error = await Assert.ThrowsAsync<ApiException>(() =>
            new LyricsCorrectionService(db).ReorderLyricsAsync(
                song.Id, new ReorderLyricsRequest([]), CancellationToken.None));

        Assert.Equal("invalid_lyric_order", error.Code);
        Assert.Equal(0, lyric.Sequence);
        Assert.Empty(await db.LyricsVersions.ToListAsync());
    }
}
