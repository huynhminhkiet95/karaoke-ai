using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Karaoke.Api.Infrastructure;
using Karaoke.Api.Services;

namespace Karaoke.Api.Tests;

public sealed class LyricsCorrectionAnalyzerTests
{
    [Fact]
    public async Task Analyze_sends_only_changed_spans_and_accepts_evidence_based_json()
    {
        string? requestBody = null;
        var handler = new StubHandler(async (request, cancellationToken) =>
        {
            requestBody = await request.Content!.ReadAsStringAsync(cancellationToken);
            var content = """{"suggestions":[{"sequence":0,"suggestedText":"nhau","errorType":"VietnameseDiacriticError","confidenceScore":0.83,"reason":"The reference provides a competing spelling; verify by listening."}]}""";
            return ChatResponse(content);
        });
        var analyzer = CreateAnalyzer(handler);

        var result = await analyzer.AnalyzeAsync(
            [new LyricsCorrectionCandidate(0, "nhâu", "nhau", "VietnameseDiacriticError")],
            CancellationToken.None);

        var suggestion = Assert.Single(result);
        Assert.Equal("nhau", suggestion.SuggestedText);
        Assert.Equal("VietnameseDiacriticError", suggestion.ErrorType);
        Assert.Equal(0.75, suggestion.ConfidenceScore);
        using var payload = JsonDocument.Parse(requestBody!);
        var prompt = payload.RootElement.GetProperty("messages")[1].GetProperty("content").GetString();
        Assert.Contains("nhâu", prompt);
        Assert.Contains("nhau", prompt);
        Assert.DoesNotContain("Anh mãi", prompt);
        Assert.EndsWith("/api/chat", handler.RequestUri!.AbsoluteUri);
    }

    [Fact]
    public async Task Analyze_rejects_model_text_not_present_in_either_evidence_span()
    {
        var content = """{"suggestions":[{"sequence":0,"suggestedText":"lời mới","errorType":"RecognitionError","confidenceScore":0.9,"reason":"A made-up continuation."}]}""";
        var analyzer = CreateAnalyzer(new StubHandler((_, _) => Task.FromResult(ChatResponse(content))));

        var error = await Assert.ThrowsAsync<ApiException>(() => analyzer.AnalyzeAsync(
            [new LyricsCorrectionCandidate(0, "nhâu", "nhau", "RecognitionError")],
            CancellationToken.None));

        Assert.Equal("lyrics_ai_invalid_response", error.Code);
    }

    [Fact]
    public async Task Analyze_surfaces_an_unavailable_local_endpoint()
    {
        var analyzer = CreateAnalyzer(new StubHandler((_, _) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable))));

        var error = await Assert.ThrowsAsync<ApiException>(() => analyzer.AnalyzeAsync(
            [new LyricsCorrectionCandidate(0, "nhâu", "nhau", "RecognitionError")],
            CancellationToken.None));

        Assert.Equal("lyrics_ai_unavailable", error.Code);
    }

    private static LyricsCorrectionAnalyzer CreateAnalyzer(HttpMessageHandler handler)
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["LyricsCorrection:BaseUrl"] = "http://local-ai:11434/",
            ["LyricsCorrection:Model"] = "test-model"
        }).Build();
        return new LyricsCorrectionAnalyzer(new HttpClient(handler), configuration,
            NullLogger<LyricsCorrectionAnalyzer>.Instance);
    }

    private static HttpResponseMessage ChatResponse(string content)
    {
        var response = JsonSerializer.Serialize(new { message = new { content } });
        return new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(response, Encoding.UTF8, "application/json")
        };
    }

    private sealed class StubHandler(
        Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> send) : HttpMessageHandler
    {
        public Uri? RequestUri { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            RequestUri = request.RequestUri;
            return send(request, cancellationToken);
        }
    }
}
