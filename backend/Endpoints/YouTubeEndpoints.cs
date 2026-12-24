using Karaoke.Api.Contracts;
using Karaoke.Api.Services;

namespace Karaoke.Api.Endpoints;

public static class YouTubeEndpoints
{
    public static RouteGroupBuilder MapYouTubeEndpoints(this RouteGroupBuilder api)
    {
        api.MapPost("/youtube/metadata", GetMetadataAsync)
            .WithSummary("Validate a YouTube video URL and retrieve metadata without downloading audio.");
        return api;
    }

    private static async Task<IResult> GetMetadataAsync(
        YouTubeMetadataRequest input,
        YouTubeMetadataService metadata,
        CancellationToken cancellationToken) =>
        Results.Ok(new ApiResponse<YouTubeMetadataDto>(await metadata.GetMetadataAsync(input.Url, cancellationToken)));
}
