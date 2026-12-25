using System.Text.Json;
using System.Text.RegularExpressions;
using Karaoke.Api.Contracts;
using Karaoke.Api.Infrastructure;
using Microsoft.AspNetCore.WebUtilities;

namespace Karaoke.Api.Services;

public sealed partial class YouTubeSearchService(IHttpClientFactory clients, IConfiguration configuration)
{
    private const string Endpoint = "https://www.googleapis.com/youtube/v3/search";

    [GeneratedRegex(@"^[\w-]{11}$", RegexOptions.CultureInvariant)]
    private static partial Regex VideoIdPattern();

    public bool IsSearchConfigured => ResolveApiKey() is not null;

    public async Task<IReadOnlyList<YouTubeSearchResultDto>> SearchAsync(
        string query,
        int maxResults,
        CancellationToken cancellationToken)
    {
        var searchTerm = query.Trim();
        if (searchTerm.Length is 0 or > 200)
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_youtube_search",
                "Enter a search term between 1 and 200 characters.");

        var apiKey = ResolveApiKey();
        if (apiKey is null)
            throw new ApiException(StatusCodes.Status503ServiceUnavailable, "youtube_search_not_configured",
                "YouTube search is unavailable. Configure the YouTube:ApiKey setting (YouTube__ApiKey environment variable) or YOUTUBE_API_KEY.");

        var parameters = new Dictionary<string, string?>
        {
            ["part"] = "snippet",
            ["type"] = "video",
            ["videoEmbeddable"] = "true",
            ["videoSyndicated"] = "true",
            ["maxResults"] = Math.Clamp(maxResults, 1, 25).ToString(System.Globalization.CultureInfo.InvariantCulture),
            ["q"] = searchTerm,
            ["key"] = apiKey
        };

        HttpResponseMessage response;
        try
        {
            response = await clients.CreateClient("youtube-search").GetAsync(
                QueryHelpers.AddQueryString(Endpoint, parameters), cancellationToken);
        }
        catch (HttpRequestException)
        {
            throw new ApiException(StatusCodes.Status502BadGateway, "youtube_search_failed",
                "YouTube search could not be completed. Check server network access.");
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new ApiException(StatusCodes.Status504GatewayTimeout, "youtube_search_timeout",
                "YouTube search timed out. Please try again.");
        }

        using (response)
        {
            if (!response.IsSuccessStatusCode)
                throw new ApiException(StatusCodes.Status502BadGateway, "youtube_search_failed",
                    "YouTube search could not be completed. Check the server API key, quota, and network access.");

            await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
            using var document = await JsonDocument.ParseAsync(stream, cancellationToken: cancellationToken);
            if (!document.RootElement.TryGetProperty("items", out var items) || items.ValueKind != JsonValueKind.Array)
                throw new ApiException(StatusCodes.Status502BadGateway, "youtube_search_invalid_response",
                    "YouTube returned an invalid search response.");

            var results = new List<YouTubeSearchResultDto>();
            foreach (var item in items.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object)
                    continue;
                if (!item.TryGetProperty("id", out var idElement) ||
                    idElement.ValueKind != JsonValueKind.Object ||
                    !idElement.TryGetProperty("videoId", out var videoIdElement))
                    continue;

                var videoId = videoIdElement.GetString();
                if (videoId is null || !VideoIdPattern().IsMatch(videoId) ||
                    !item.TryGetProperty("snippet", out var snippet) ||
                    snippet.ValueKind != JsonValueKind.Object)
                    continue;

                var title = GetString(snippet, "title");
                var artist = GetString(snippet, "channelTitle");
                var thumbnailUrl = GetThumbnailUrl(snippet, videoId);
                results.Add(new YouTubeSearchResultDto(
                    videoId,
                    title ?? "YouTube video",
                    artist ?? "YouTube",
                    thumbnailUrl));
            }

            return results;
        }
    }

    private string? ResolveApiKey()
    {
        var candidates = new[]
        {
            configuration["YouTube:ApiKey"],
            configuration["YouTube__ApiKey"],
            configuration["YOUTUBE_API_KEY"],
            Environment.GetEnvironmentVariable("YouTube__ApiKey"),
            Environment.GetEnvironmentVariable("YOUTUBE_API_KEY")
        };
        return candidates
            .Select(value => value?.Trim())
            .FirstOrDefault(value => !string.IsNullOrEmpty(value));
    }

    private static string? GetString(JsonElement parent, string property) =>
        parent.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    private static string GetThumbnailUrl(JsonElement snippet, string videoId)
    {
        if (snippet.TryGetProperty("thumbnails", out var thumbnails) && thumbnails.ValueKind == JsonValueKind.Object)
        {
            foreach (var size in new[] { "high", "medium", "default" })
            {
                var url = thumbnails.TryGetProperty(size, out var thumbnail) && thumbnail.ValueKind == JsonValueKind.Object
                    ? GetString(thumbnail, "url")
                    : null;
                if (Uri.TryCreate(url, UriKind.Absolute, out var uri) &&
                    uri.Scheme == Uri.UriSchemeHttps &&
                    uri.Host is "i.ytimg.com" or "yt3.ggpht.com")
                    return uri.ToString();
            }
        }

        return $"https://i.ytimg.com/vi/{videoId}/hqdefault.jpg";
    }
}
