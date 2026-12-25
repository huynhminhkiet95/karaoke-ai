using Karaoke.Api.Contracts;
using Karaoke.Api.Data;
using Karaoke.Api.Infrastructure;
using Karaoke.Api.Services;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

namespace Karaoke.Api.Tests;

public sealed class PlaybackQueueServiceTests
{
    [Fact]
    public async Task Queue_supports_append_play_next_reorder_remove_and_clear()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var songs = new[]
        {
            new Song { Title = "First", Artist = "Artist", SourceType = "Upload" },
            new Song { Title = "Second", Artist = "Artist", SourceType = "YouTube" },
            new Song { Title = "Next", Artist = "Artist", SourceType = "Upload" }
        };
        db.Songs.AddRange(songs);
        await db.SaveChangesAsync();
        var service = new PlaybackQueueService(db);

        var first = await service.AddAsync(songs[0].Id, CancellationToken.None);
        var second = await service.AddAsync(songs[1].Id, CancellationToken.None);
        var next = await service.PlayNextAsync(songs[2].Id, CancellationToken.None);

        Assert.Equal([songs[2].Id, songs[0].Id, songs[1].Id], next.Select(item => item.SongId));
        Assert.Equal([0, 1, 2], next.Select(item => item.SortOrder));
        Assert.All(next, item => Assert.NotNull(item.Song));

        var reordered = await service.ReorderAsync(
            [second[1].Id, next[0].Id, first[0].Id],
            CancellationToken.None);
        Assert.Equal([songs[1].Id, songs[2].Id, songs[0].Id], reordered.Select(item => item.SongId));

        var removed = await service.RemoveAsync(reordered[1].Id, CancellationToken.None);
        Assert.Equal([songs[1].Id, songs[0].Id], removed.Select(item => item.SongId));

        await service.ClearAsync(CancellationToken.None);
        Assert.Empty(await service.ListAsync(CancellationToken.None));
    }

    [Fact]
    public async Task Queue_rejects_missing_songs_and_stale_or_duplicate_reorder_requests()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var options = new DbContextOptionsBuilder<KaraokeDbContext>().UseSqlite(connection).Options;
        await using var db = new KaraokeDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var song = new Song { Title = "Song", Artist = "Artist", SourceType = "Upload" };
        db.Songs.Add(song);
        await db.SaveChangesAsync();
        var service = new PlaybackQueueService(db);

        var missingSong = await Assert.ThrowsAsync<ApiException>(() =>
            service.AddAsync(Guid.NewGuid(), CancellationToken.None));
        Assert.Equal("song_not_found", missingSong.Code);

        var item = Assert.Single(await service.AddAsync(song.Id, CancellationToken.None));
        var duplicateIds = await Assert.ThrowsAsync<ApiException>(() =>
            service.ReorderAsync([item.Id, item.Id], CancellationToken.None));
        Assert.Equal("invalid_queue_order", duplicateIds.Code);

        var staleOrder = await Assert.ThrowsAsync<ApiException>(() =>
            service.ReorderAsync([], CancellationToken.None));
        Assert.Equal("queue_changed", staleOrder.Code);

        var missingItem = await Assert.ThrowsAsync<ApiException>(() =>
            service.RemoveAsync(Guid.NewGuid(), CancellationToken.None));
        Assert.Equal("queue_item_not_found", missingItem.Code);
        Assert.Single(await service.ListAsync(CancellationToken.None));
    }
}
