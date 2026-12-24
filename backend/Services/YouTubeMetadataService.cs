using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using Karaoke.Api.Contracts;
using Karaoke.Api.Infrastructure;

namespace Karaoke.Api.Services;

public sealed partial class YouTubeMetadataService(IHttpClientFactory clients)
{
    [GeneratedRegex(@"^[\w-]{11}$", RegexOptions.CultureInvariant)]
    private static partial Regex VideoIdPattern();

    public async Task<YouTubeMetadataDto> GetMetadataAsync(string input, CancellationToken cancellationToken)
    {
        if (!Uri.TryCreate(input, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_youtube_url", "Enter a valid YouTube video URL.");

        var host = uri.Host.ToLowerInvariant();
        var segments = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
        var id = host == "youtu.be"
            ? segments.FirstOrDefault()
            : IsYouTubeHost(host)
                ? uri.AbsolutePath == "/watch"
                    ? GetQueryParameter(uri.Query, "v")
                    : segments.Length > 1 && segments[0] is "shorts" or "embed" or "live"
                        ? segments[1]
                        : null
                : null;

        if (id is null || !VideoIdPattern().IsMatch(id))
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_youtube_url", "Enter a valid YouTube video URL, not a channel or playlist URL.");

        var canonicalUrl = $"https://www.youtube.com/watch?v={Uri.EscapeDataString(id)}";
        var endpoint = $"https://www.youtube.com/oembed?url={Uri.EscapeDataString(canonicalUrl)}&format=json";
        using var response = await clients.CreateClient("youtube").GetAsync(endpoint, cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound || response.StatusCode == HttpStatusCode.BadRequest)
            throw new ApiException(StatusCodes.Status404NotFound, "youtube_video_not_found", "The YouTube video is unavailable.");
        response.EnsureSuccessStatusCode();

        await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
        using var json = await JsonDocument.ParseAsync(stream, cancellationToken: cancellationToken);
        var root = json.RootElement;
        var title = root.TryGetProperty("title", out var titleElement) ? titleElement.GetString() : null;
        var artist = root.TryGetProperty("author_name", out var artistElement) ? artistElement.GetString() : null;
        return new YouTubeMetadataDto(
            id,
            string.IsNullOrWhiteSpace(title) ? "YouTube video" : title,
            string.IsNullOrWhiteSpace(artist) ? "YouTube" : artist,
            $"https://i.ytimg.com/vi/{id}/hqdefault.jpg");
    }

    private static bool IsYouTubeHost(string host) =>
        host is "youtube.com" or "www.youtube.com" or "m.youtube.com" or "music.youtube.com";

    private static string? GetQueryParameter(string query, string key) =>
        Microsoft.AspNetCore.WebUtilities.QueryHelpers.ParseQuery(query).TryGetValue(key, out var value)
            ? value.FirstOrDefault()
            : null;
}
