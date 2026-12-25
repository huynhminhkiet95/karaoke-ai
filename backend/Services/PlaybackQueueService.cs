using System.Data;
using Karaoke.Api.Contracts;
using Karaoke.Api.Data;
using Karaoke.Api.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace Karaoke.Api.Services;

public sealed class PlaybackQueueService(KaraokeDbContext db)
{
    private const int MaximumQueueItems = 10_000;

    public async Task<IReadOnlyList<PlaybackQueueItemDto>> ListAsync(CancellationToken cancellationToken)
    {
        var items = await QueryItems().AsNoTracking().ToListAsync(cancellationToken);
        return items.Select(item => item.ToDto()).ToArray();
    }

    public Task<IReadOnlyList<PlaybackQueueItemDto>> AddAsync(
        Guid songId,
        CancellationToken cancellationToken) =>
        InsertAsync(songId, playNext: false, cancellationToken);

    public Task<IReadOnlyList<PlaybackQueueItemDto>> PlayNextAsync(
        Guid songId,
        CancellationToken cancellationToken) =>
        InsertAsync(songId, playNext: true, cancellationToken);

    public async Task<IReadOnlyList<PlaybackQueueItemDto>> RemoveAsync(
        Guid itemId,
        CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken);
        var items = await QueryItems().ToListAsync(cancellationToken);
        var removed = items.SingleOrDefault(item => item.Id == itemId);
        if (removed is null)
            throw new ApiException(StatusCodes.Status404NotFound, "queue_item_not_found", "The requested queue item was not found.");

        db.PlaybackQueueItems.Remove(removed);
        items.Remove(removed);
        SetSortOrder(items);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return await ListAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<PlaybackQueueItemDto>> ReorderAsync(
        IReadOnlyList<Guid> itemIds,
        CancellationToken cancellationToken)
    {
        if (itemIds is null || itemIds.Count > MaximumQueueItems || itemIds.Distinct().Count() != itemIds.Count)
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_queue_order", $"Queue item IDs must be unique and contain at most {MaximumQueueItems} entries.");

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken);
        var items = await QueryItems().ToListAsync(cancellationToken);
        var requestedIds = itemIds.ToHashSet();
        if (items.Count != itemIds.Count || items.Any(item => !requestedIds.Contains(item.Id)))
            throw new ApiException(StatusCodes.Status409Conflict, "queue_changed",
                "The queue changed before the requested order could be saved. Reload the queue and try again.");

        var itemsById = items.ToDictionary(item => item.Id);
        var ordered = itemIds.Select(itemId => itemsById[itemId]).ToArray();
        SetSortOrder(ordered);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return await ListAsync(cancellationToken);
    }

    public async Task ClearAsync(CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken);
        var items = await db.PlaybackQueueItems.ToListAsync(cancellationToken);
        db.PlaybackQueueItems.RemoveRange(items);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    private async Task<IReadOnlyList<PlaybackQueueItemDto>> InsertAsync(
        Guid songId,
        bool playNext,
        CancellationToken cancellationToken)
    {
        if (songId == Guid.Empty)
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_song_id", "A valid song ID is required.");

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken);
        var song = await db.Songs.Include(item => item.AudioTracks)
            .SingleOrDefaultAsync(item => item.Id == songId, cancellationToken);
        if (song is null)
            throw new ApiException(StatusCodes.Status404NotFound, "song_not_found", "The requested song was not found.");

        var items = await QueryItems().ToListAsync(cancellationToken);
        if (items.Count >= MaximumQueueItems)
            throw new ApiException(StatusCodes.Status400BadRequest, "queue_full", $"The playback queue can contain at most {MaximumQueueItems} items.");
        var queueItem = new PlaybackQueueItem { SongId = songId, Song = song };
        items.Insert(playNext ? 0 : items.Count, queueItem);
        db.PlaybackQueueItems.Add(queueItem);
        SetSortOrder(items);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return await ListAsync(cancellationToken);
    }

    private IQueryable<PlaybackQueueItem> QueryItems() =>
        db.PlaybackQueueItems
            .Include(item => item.Song)
            .ThenInclude(song => song.AudioTracks)
            .OrderBy(item => item.SortOrder)
            .ThenBy(item => item.AddedAt)
            .ThenBy(item => item.Id);

    private static void SetSortOrder(IEnumerable<PlaybackQueueItem> items)
    {
        var position = 0;
        foreach (var item in items)
            item.SortOrder = position++;
    }
}
