using Karaoke.Api.Contracts;
using Karaoke.Api.Services;

namespace Karaoke.Api.Endpoints;

public static class YouTubeEndpoints
{
    public static RouteGroupBuilder MapYouTubeEndpoints(this RouteGroupBuilder api)
    {
        api.MapPost("/youtube/metadata", GetMetadataAsync)
            .WithSummary("Validate a YouTube video URL and retrieve metadata without downloading audio.");
        api.MapGet("/youtube/videos/{videoId}", GetVideoAsync)
            .WithSummary("Retrieve safe metadata for a YouTube video ID without downloading audio.");
        api.MapGet("/youtube/config", GetConfigAsync)
            .WithSummary("Report whether server-side YouTube search is configured without exposing its API key.");
        api.MapGet("/youtube/search", SearchAsync)
            .WithSummary("Search embeddable YouTube videos using the server-configured YouTube Data API key.");
        return api;
    }

    private static async Task<IResult> SearchAsync(
        string? q,
        YouTubeSearchService search,
        int maxResults = 12,
        CancellationToken cancellationToken = default) =>
        Results.Ok(new ApiResponse<IReadOnlyList<YouTubeSearchResultDto>>(
            await search.SearchAsync(q ?? string.Empty, maxResults, cancellationToken)));

    private static async Task<IResult> GetMetadataAsync(
        YouTubeMetadataRequest input,
        YouTubeMetadataService metadata,
        CancellationToken cancellationToken) =>
        Results.Ok(new ApiResponse<YouTubeMetadataDto>(await metadata.GetMetadataAsync(input.Url, cancellationToken)));

    private static async Task<IResult> GetVideoAsync(
        string videoId,
        YouTubeMetadataService metadata,
        CancellationToken cancellationToken)
    {
        var url = $"https://www.youtube.com/watch?v={Uri.EscapeDataString(videoId)}";
        return Results.Ok(new ApiResponse<YouTubeMetadataDto>(await metadata.GetMetadataAsync(url, cancellationToken)));
    }

    private static IResult GetConfigAsync(YouTubeSearchService search) =>
        Results.Ok(new ApiResponse<YouTubeConfigDto>(new YouTubeConfigDto(search.IsSearchConfigured)));
}
