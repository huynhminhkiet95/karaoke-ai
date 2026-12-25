using System.Net;
using System.Text;
using Karaoke.Api.Infrastructure;
using Karaoke.Api.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;

namespace Karaoke.Api.Tests;

public sealed class YouTubeSearchServiceTests
{
    [Fact]
    public async Task Search_returns_service_unavailable_when_the_server_key_is_missing()
    {
        var service = CreateService(new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.OK)), []);

        var error = await Assert.ThrowsAsync<ApiException>(() =>
            service.SearchAsync("jazz", 12, CancellationToken.None));

        Assert.Equal(StatusCodes.Status503ServiceUnavailable, error.StatusCode);
        Assert.Equal("youtube_search_not_configured", error.Code);
        Assert.Contains("YOUTUBE_API_KEY", error.Message);
    }

    [Fact]
    public async Task Search_uses_the_server_key_and_returns_only_embeddable_video_results()
    {
        HttpRequestMessage? request = null;
        var handler = new RecordingHandler(message =>
        {
            request = message;
            return JsonResponse("""
                {
                  "items": [
                    {
                      "id": { "videoId": "abcdefghijk" },
                      "snippet": {
                        "title": "A song",
                        "channelTitle": "An artist",
                        "thumbnails": { "medium": { "url": "https://i.ytimg.com/vi/abcdefghijk/mqdefault.jpg" } }
                      }
                    },
                    { "id": { "channelId": "not-a-video" }, "snippet": { "title": "Channel" } }
                  ]
                }
                """);
        });
        var service = CreateService(handler, [new KeyValuePair<string, string?>("YouTube:ApiKey", "test-server-key")]);

        var results = await service.SearchAsync("  live music & more  ", 100, CancellationToken.None);

        var result = Assert.Single(results);
        Assert.Equal("abcdefghijk", result.VideoId);
        Assert.Equal("A song", result.Title);
        Assert.Equal("An artist", result.Artist);
        Assert.Equal("https://i.ytimg.com/vi/abcdefghijk/mqdefault.jpg", result.ThumbnailUrl);
        Assert.NotNull(request?.RequestUri);
        Assert.Contains("key=test-server-key", request!.RequestUri!.Query);
        Assert.Contains("videoEmbeddable=true", request.RequestUri.Query);
        Assert.Contains("videoSyndicated=true", request.RequestUri.Query);
        Assert.Contains("maxResults=25", request.RequestUri.Query);
    }

    [Fact]
    public async Task Search_does_not_return_provider_error_details()
    {
        var service = CreateService(new RecordingHandler(_ =>
            new HttpResponseMessage(HttpStatusCode.Forbidden)
            {
                Content = new StringContent("private provider response")
            }), [new KeyValuePair<string, string?>("YouTube:ApiKey", "test-server-key")]);

        var error = await Assert.ThrowsAsync<ApiException>(() =>
            service.SearchAsync("jazz", 12, CancellationToken.None));

        Assert.Equal(StatusCodes.Status502BadGateway, error.StatusCode);
        Assert.DoesNotContain("private provider response", error.Message);
        Assert.DoesNotContain("test-server-key", error.Message);
    }

    [Fact]
    [Trait("Category", "LiveSmoke")]
    public async Task Live_search_uses_environment_key_when_explicitly_enabled()
    {
        if (Environment.GetEnvironmentVariable("YOUTUBE_SEARCH_SMOKE") != "1")
            return;

        var configuration = new ConfigurationBuilder().AddEnvironmentVariables().Build();
        var service = new YouTubeSearchService(new DefaultHttpClientFactory(), configuration);
        var results = await service.SearchAsync("popular music", 3, CancellationToken.None);

        Assert.NotEmpty(results);
        Assert.All(results, result => Assert.Matches("^[\\w-]{11}$", result.VideoId));
    }

    private static YouTubeSearchService CreateService(
        HttpMessageHandler handler,
        IEnumerable<KeyValuePair<string, string?>> settings) =>
        new(new TestHttpClientFactory(handler), new ConfigurationBuilder().AddInMemoryCollection(settings).Build());

    private static HttpResponseMessage JsonResponse(string body) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(body, Encoding.UTF8, "application/json")
    };

    private sealed class TestHttpClientFactory(HttpMessageHandler handler) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
    }

    private sealed class DefaultHttpClientFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new() { Timeout = TimeSpan.FromSeconds(15) };
    }

    private sealed class RecordingHandler(Func<HttpRequestMessage, HttpResponseMessage> response)
        : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken) =>
            Task.FromResult(response(request));
    }
}
