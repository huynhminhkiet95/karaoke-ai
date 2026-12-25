using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Globalization;
using System.Text.Json.Serialization;

namespace Karaoke.Api.Services;

public sealed class WorkerClient(HttpClient httpClient)
{
    public async Task<WorkerJobDto> StartAsync(
        Stream audio,
        string fileName,
        Guid songId,
        Guid jobId,
        CancellationToken cancellationToken)
    {
        using var form = new MultipartFormDataContent();
        var fileContent = new StreamContent(audio);
        fileContent.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        form.Add(fileContent, "file", Path.GetFileName(fileName));
        form.Add(new StringContent(songId.ToString()), "song_id");
        form.Add(new StringContent(jobId.ToString()), "job_id");

        using var response = await httpClient.PostAsync("worker/process", form, cancellationToken);
        await EnsureSuccessAsync(response, cancellationToken);
        return await response.Content.ReadFromJsonAsync<WorkerJobDto>(cancellationToken)
            ?? throw new HttpRequestException("The AI worker returned an empty job response.");
    }

    public async Task<WorkerJobDto> GetAsync(string workerJobId, CancellationToken cancellationToken)
    {
        using var response = await httpClient.GetAsync($"worker/jobs/{Uri.EscapeDataString(workerJobId)}", cancellationToken);
        await EnsureSuccessAsync(response, cancellationToken);
        return await response.Content.ReadFromJsonAsync<WorkerJobDto>(cancellationToken)
            ?? throw new HttpRequestException("The AI worker returned an empty job response.");
    }

    public async Task CancelAsync(string workerJobId, CancellationToken cancellationToken)
    {
        using var response = await httpClient.PostAsync(
            $"worker/jobs/{Uri.EscapeDataString(workerJobId)}/cancel",
            content: null,
            cancellationToken);
        if (!response.IsSuccessStatusCode && response.StatusCode != System.Net.HttpStatusCode.Conflict)
            await EnsureSuccessAsync(response, cancellationToken);
    }

    public async Task<WorkerRecognitionResponse> RecognizeLyricsAsync(
        Stream audio,
        string fileName,
        double startTime,
        double endTime,
        CancellationToken cancellationToken)
    {
        using var form = new MultipartFormDataContent();
        var fileContent = new StreamContent(audio);
        fileContent.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        form.Add(fileContent, "file", Path.GetFileName(fileName));
        form.Add(new StringContent(startTime.ToString(CultureInfo.InvariantCulture)), "start_time");
        form.Add(new StringContent(endTime.ToString(CultureInfo.InvariantCulture)), "end_time");

        using var response = await httpClient.PostAsync("worker/lyrics/recognize", form, cancellationToken);
        await EnsureSuccessAsync(response, cancellationToken);
        return await response.Content.ReadFromJsonAsync<WorkerRecognitionResponse>(cancellationToken)
            ?? throw new HttpRequestException("The AI worker returned an empty lyric recognition response.");
    }

    public async Task<WorkerTrack> GetTrackAsync(string workerJobId, string trackType, CancellationToken cancellationToken)
    {
        var response = await httpClient.GetAsync(
            $"worker/jobs/{Uri.EscapeDataString(workerJobId)}/tracks/{Uri.EscapeDataString(trackType)}",
            HttpCompletionOption.ResponseHeadersRead,
            cancellationToken);
        try
        {
            await EnsureSuccessAsync(response, cancellationToken);
            return new WorkerTrack(response, await response.Content.ReadAsStreamAsync(cancellationToken));
        }
        catch
        {
            response.Dispose();
            throw;
        }
    }

    public sealed class WorkerTrack(HttpResponseMessage response, Stream stream) : IAsyncDisposable
    {
        public Stream Stream { get; } = stream;

        public async ValueTask DisposeAsync()
        {
            await Stream.DisposeAsync();
            response.Dispose();
        }
    }

    private static async Task EnsureSuccessAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        if (response.IsSuccessStatusCode)
            return;

        var detail = await response.Content.ReadAsStringAsync(cancellationToken);
        throw new HttpRequestException(
            $"AI worker request failed with HTTP {(int)response.StatusCode}: {detail}",
            inner: null,
            response.StatusCode);
    }
}

public sealed class WorkerRecognitionResponse
{
    [JsonPropertyName("recognized_text")]
    public string RecognizedText { get; init; } = "";
    public string Model { get; init; } = "";
    public string Language { get; init; } = "";
}

public sealed class WorkerJobDto
{
    public string Id { get; init; } = "";
    public string Status { get; init; } = "";
    public int Progress { get; init; }
    [JsonPropertyName("current_step")]
    public string CurrentStep { get; init; } = "";
    [JsonPropertyName("error_message")]
    public string? ErrorMessage { get; init; }
    public WorkerOutputDto? Output { get; init; }
}

public sealed class WorkerOutputDto
{
    public double Duration { get; init; }
    public string Language { get; init; } = "";
    [JsonPropertyName("transcription_model")]
    public string TranscriptionModel { get; init; } = "";
    public List<WorkerLyricDto> Lyrics { get; init; } = [];
}

public sealed class WorkerLyricDto
{
    public string Text { get; init; } = "";
    [JsonPropertyName("original_text")]
    public string OriginalText { get; init; } = "";
    [JsonPropertyName("corrected_text")]
    public string CorrectedText { get; init; } = "";
    [JsonPropertyName("confidence_score")]
    public double? ConfidenceScore { get; init; }
    [JsonPropertyName("alternative_suggestions")]
    public List<string> AlternativeSuggestions { get; init; } = [];
    [JsonPropertyName("needs_review")]
    public bool NeedsReview { get; init; }
    [JsonPropertyName("correction_reason")]
    public string? CorrectionReason { get; init; }
    [JsonPropertyName("start_time")]
    public double StartTime { get; init; }
    [JsonPropertyName("end_time")]
    public double EndTime { get; init; }
    public List<WorkerLyricWordDto> Words { get; init; } = [];
}

public sealed class WorkerLyricWordDto
{
    public string Text { get; init; } = "";
    [JsonPropertyName("start_time")]
    public double StartTime { get; init; }
    [JsonPropertyName("end_time")]
    public double EndTime { get; init; }
}
