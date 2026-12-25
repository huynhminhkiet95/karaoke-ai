using Karaoke.Api.Contracts;
using Karaoke.Api.Services;

namespace Karaoke.Api.Endpoints;

public static class PlaybackQueueEndpoints
{
    public static RouteGroupBuilder MapPlaybackQueueEndpoints(this RouteGroupBuilder api)
    {
        api.MapGet("/queue", ListAsync).WithSummary("Get the persisted playback queue.");
        api.MapPost("/queue", AddAsync).WithSummary("Add a song to the end of the playback queue.");
        api.MapPost("/queue/play-next", PlayNextAsync).WithSummary("Add a song to the front of the playback queue.");
        api.MapPut("/queue/reorder", ReorderAsync).WithSummary("Persist a complete playback queue order.");
        api.MapDelete("/queue/{itemId:guid}", RemoveAsync).WithSummary("Remove an item from the playback queue.");
        api.MapDelete("/queue", ClearAsync).WithSummary("Clear the playback queue.");
        return api;
    }

    private static async Task<IResult> ListAsync(PlaybackQueueService service, CancellationToken cancellationToken) =>
        Results.Ok(new ApiResponse<IReadOnlyList<PlaybackQueueItemDto>>(await service.ListAsync(cancellationToken)));

    private static async Task<IResult> AddAsync(
        AddPlaybackQueueItemRequest request,
        PlaybackQueueService service,
        CancellationToken cancellationToken) =>
        Results.Ok(new ApiResponse<IReadOnlyList<PlaybackQueueItemDto>>(
            await service.AddAsync(request.SongId, cancellationToken)));

    private static async Task<IResult> PlayNextAsync(
        AddPlaybackQueueItemRequest request,
        PlaybackQueueService service,
        CancellationToken cancellationToken) =>
        Results.Ok(new ApiResponse<IReadOnlyList<PlaybackQueueItemDto>>(
            await service.PlayNextAsync(request.SongId, cancellationToken)));

    private static async Task<IResult> ReorderAsync(
        ReorderPlaybackQueueRequest request,
        PlaybackQueueService service,
        CancellationToken cancellationToken) =>
        Results.Ok(new ApiResponse<IReadOnlyList<PlaybackQueueItemDto>>(
            await service.ReorderAsync(request.ItemIds, cancellationToken)));

    private static async Task<IResult> RemoveAsync(
        Guid itemId,
        PlaybackQueueService service,
        CancellationToken cancellationToken) =>
        Results.Ok(new ApiResponse<IReadOnlyList<PlaybackQueueItemDto>>(
            await service.RemoveAsync(itemId, cancellationToken)));

    private static async Task<IResult> ClearAsync(
        PlaybackQueueService service,
        CancellationToken cancellationToken)
    {
        await service.ClearAsync(cancellationToken);
        return Results.NoContent();
    }
}
