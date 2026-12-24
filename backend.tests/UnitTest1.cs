using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Karaoke.Api.Data;
using System.Text;

namespace Karaoke.Api.Tests;

public sealed class StudioApiTests
{
    [Fact]
    public async Task Startup_connects_to_database_and_exposes_openapi()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();

        using var health = await client.GetAsync("/api/health");
        Assert.Equal(HttpStatusCode.OK, health.StatusCode);
        using var healthJson = JsonDocument.Parse(await health.Content.ReadAsStringAsync());
        Assert.Equal("connected", healthJson.RootElement.GetProperty("data").GetProperty("database").GetString());

        using var swagger = await client.GetAsync("/swagger/index.html");
        Assert.Equal(HttpStatusCode.OK, swagger.StatusCode);
        using var openApi = await client.GetAsync("/openapi/v1.json");
        Assert.Equal(HttpStatusCode.OK, openApi.StatusCode);
    }

    [Fact]
    public async Task Uploaded_audio_is_persisted_favorited_and_streamed_with_range_support()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();
        var song = await UploadWaveAsync(client);
        var songId = song.GetProperty("id").GetString()!;
        var trackId = song.GetProperty("tracks")[0].GetProperty("id").GetString()!;

        using var favoriteResponse = await client.PutAsJsonAsync($"/api/songs/{songId}/favorite", new { isFavorite = true });
        favoriteResponse.EnsureSuccessStatusCode();
        using var favoriteJson = JsonDocument.Parse(await favoriteResponse.Content.ReadAsStringAsync());
        Assert.True(favoriteJson.RootElement.GetProperty("data").GetProperty("isFavorite").GetBoolean());

        using var played = await client.PostAsync($"/api/songs/{songId}/play", content: null);
        Assert.Equal(HttpStatusCode.NoContent, played.StatusCode);

        using var recent = await client.GetAsync("/api/songs/recent");
        recent.EnsureSuccessStatusCode();
        using var recentJson = JsonDocument.Parse(await recent.Content.ReadAsStringAsync());
        Assert.Equal(songId, recentJson.RootElement.GetProperty("data")[0].GetProperty("id").GetString());

        using var streamRequest = new HttpRequestMessage(HttpMethod.Get, $"/api/audio/{trackId}/stream");
        streamRequest.Headers.Range = new RangeHeaderValue(0, 3);
        using var streamResponse = await client.SendAsync(streamRequest);
        Assert.Equal(HttpStatusCode.PartialContent, streamResponse.StatusCode);
        var bytes = await streamResponse.Content.ReadAsByteArrayAsync();
        Assert.Equal(4, bytes.Length);
        Assert.Equal("RIFF", System.Text.Encoding.ASCII.GetString(bytes));
    }

    [Fact]
    public async Task Rejects_invalid_audio_and_non_youtube_hosts()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();
        using var content = new MultipartFormDataContent();
        content.Add(new ByteArrayContent("not audio"u8.ToArray()), "file", "not-audio.wav");

        using var upload = await client.PostAsync("/api/songs", content);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, upload.StatusCode);

        using var metadata = await client.PostAsJsonAsync("/api/youtube/metadata", new
        {
            url = "https://youtube.example/watch?v=abcdefghijk"
        });
        Assert.Equal(HttpStatusCode.BadRequest, metadata.StatusCode);
        using var error = JsonDocument.Parse(await metadata.Content.ReadAsStringAsync());
        Assert.Equal("invalid_youtube_url", error.RootElement.GetProperty("error").GetProperty("code").GetString());
    }

    [Fact]
    public async Task YouTube_link_can_be_processed_after_authorized_audio_is_uploaded()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();
        using var youtubeLink = await client.PostAsJsonAsync("/api/songs/youtube", new
        {
            url = "https://www.youtube.com/watch?v=abcdefghijk"
        });
        Assert.Equal(HttpStatusCode.Created, youtubeLink.StatusCode);
        using var youtubeLinkJson = JsonDocument.Parse(await youtubeLink.Content.ReadAsStringAsync());
        var youtubeSongId = youtubeLinkJson.RootElement.GetProperty("data").GetProperty("id").GetString();

        using var content = new MultipartFormDataContent();
        var file = new ByteArrayContent(CreateWaveHeader());
        file.Headers.ContentType = new MediaTypeHeaderValue("audio/wav");
        content.Add(file, "file", "authorized-audio.wav");
        content.Add(new StringContent("https://www.youtube.com/watch?v=abcdefghijk"), "youtubeUrl");

        using var upload = await client.PostAsync("/api/songs", content);
        Assert.Equal(HttpStatusCode.OK, upload.StatusCode);
        using var uploadedJson = JsonDocument.Parse(await upload.Content.ReadAsStringAsync());
        var uploadedSong = uploadedJson.RootElement.GetProperty("data");
        var songId = uploadedSong.GetProperty("id").GetString()!;
        Assert.Equal(youtubeSongId, songId);
        Assert.Equal("YouTube", uploadedSong.GetProperty("sourceType").GetString());
        Assert.Equal("https://www.youtube.com/watch?v=abcdefghijk", uploadedSong.GetProperty("sourceUrl").GetString());
        Assert.Equal("Test video", uploadedSong.GetProperty("title").GetString());
        Assert.Equal("Original", uploadedSong.GetProperty("tracks")[0].GetProperty("trackType").GetString());

        using var linkOnly = await client.PostAsJsonAsync("/api/songs/youtube", new
        {
            url = "https://www.youtube.com/watch?v=lmnopqrstuv"
        });
        Assert.Equal(HttpStatusCode.Created, linkOnly.StatusCode);
        using var linkOnlyJson = JsonDocument.Parse(await linkOnly.Content.ReadAsStringAsync());
        var linkOnlyId = linkOnlyJson.RootElement.GetProperty("data").GetProperty("id").GetString();
        using var rejected = await client.PostAsJsonAsync($"/api/songs/{linkOnlyId}/process", new { jobType = "SeparateAndTranscribe" });
        Assert.True(
            rejected.StatusCode == HttpStatusCode.BadRequest,
            $"Expected BadRequest, got {(int)rejected.StatusCode}: {await rejected.Content.ReadAsStringAsync()}");
        using var error = JsonDocument.Parse(await rejected.Content.ReadAsStringAsync());
        Assert.Equal("audio_upload_required", error.RootElement.GetProperty("error").GetProperty("code").GetString());

        using var start = await client.PostAsJsonAsync($"/api/songs/{songId}/process", new { jobType = "SeparateAndTranscribe" });
        Assert.Equal(HttpStatusCode.Accepted, start.StatusCode);
    }

    [Fact]
    public async Task Lyrics_preserve_word_level_timestamps()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();
        var song = await UploadWaveAsync(client);
        var songId = song.GetProperty("id").GetString()!;

        using var replace = await client.PutAsJsonAsync($"/api/songs/{songId}/lyrics", new
        {
            lyrics = new[]
            {
                new
                {
                    text = "Hello world",
                    startTime = 0.5,
                    endTime = 1.5,
                    sequence = 0,
                    words = new[]
                    {
                        new { text = "Hello", startTime = 0.5, endTime = 0.9 },
                        new { text = "world", startTime = 1.0, endTime = 1.5 }
                    }
                }
            }
        });
        Assert.Equal(HttpStatusCode.OK, replace.StatusCode);
        using var json = JsonDocument.Parse(await replace.Content.ReadAsStringAsync());
        var words = json.RootElement.GetProperty("data")[0].GetProperty("words");
        Assert.Equal(2, words.GetArrayLength());
        Assert.Equal(1.0, words[1].GetProperty("startTime").GetDouble());

        using var get = await client.GetAsync($"/api/songs/{songId}/lyrics");
        using var fetched = JsonDocument.Parse(await get.Content.ReadAsStringAsync());
        Assert.Equal("world", fetched.RootElement.GetProperty("data")[0].GetProperty("words")[1].GetProperty("text").GetString());
    }

    [Fact]
    public async Task Worker_unavailability_is_saved_as_a_failed_job_not_a_fake_success()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();
        var song = await UploadWaveAsync(client);
        var songId = song.GetProperty("id").GetString()!;

        using var start = await client.PostAsJsonAsync($"/api/songs/{songId}/process", new { jobType = "SeparateAndTranscribe" });
        Assert.Equal(HttpStatusCode.Accepted, start.StatusCode);
        using var startedJson = JsonDocument.Parse(await start.Content.ReadAsStringAsync());
        var jobId = startedJson.RootElement.GetProperty("data").GetProperty("id").GetString()!;

        for (var attempt = 0; attempt < 50; attempt++)
        {
            await Task.Delay(100);
            using var status = await client.GetAsync($"/api/jobs/{jobId}");
            Assert.True(status.IsSuccessStatusCode, await status.Content.ReadAsStringAsync());
            using var statusJson = JsonDocument.Parse(await status.Content.ReadAsStringAsync());
            var state = statusJson.RootElement.GetProperty("data").GetProperty("status").GetString();
            if (state == "Failed")
            {
                Assert.Equal("Failed", state);
                Assert.Contains("worker", statusJson.RootElement.GetProperty("data").GetProperty("errorMessage").GetString(), StringComparison.OrdinalIgnoreCase);
                return;
            }
        }

        Assert.Fail("The job did not enter a failed state while the AI worker was unavailable.");
    }

    private static async Task<JsonElement> UploadWaveAsync(HttpClient client)
    {
        using var content = new MultipartFormDataContent();
        var file = new ByteArrayContent(CreateWaveHeader());
        file.Headers.ContentType = new MediaTypeHeaderValue("audio/wav");
        content.Add(file, "file", "sample.wav");
        content.Add(new StringContent("Uploaded test audio"), "title");
        content.Add(new StringContent("Test artist"), "artist");

        using var response = await client.PostAsync("/api/songs", content);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return json.RootElement.GetProperty("data").Clone();
    }

    private static byte[] CreateWaveHeader()
    {
        var header = new byte[44];
        "RIFF"u8.CopyTo(header);
        BitConverter.GetBytes(36).CopyTo(header, 4);
        "WAVE"u8.CopyTo(header.AsSpan(8));
        "fmt "u8.CopyTo(header.AsSpan(12));
        BitConverter.GetBytes(16).CopyTo(header, 16);
        BitConverter.GetBytes((short)1).CopyTo(header, 20);
        BitConverter.GetBytes((short)1).CopyTo(header, 22);
        BitConverter.GetBytes(44100).CopyTo(header, 24);
        BitConverter.GetBytes(88200).CopyTo(header, 28);
        BitConverter.GetBytes((short)2).CopyTo(header, 32);
        BitConverter.GetBytes((short)16).CopyTo(header, 34);
        "data"u8.CopyTo(header.AsSpan(36));
        BitConverter.GetBytes(0).CopyTo(header, 40);
        return header;
    }

    private sealed class ApiFactory : WebApplicationFactory<Program>
    {
        private readonly string storagePath = Path.Combine(Path.GetTempPath(), $"karaoke-api-tests-{Guid.NewGuid():N}");
        private readonly string databaseName = $"karaoke-api-tests-{Guid.NewGuid():N}";
        private readonly SqliteConnection connection;

        public ApiFactory()
        {
            connection = new SqliteConnection($"Data Source={databaseName};Mode=Memory;Cache=Shared");
            connection.Open();
            Directory.CreateDirectory(storagePath);
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseEnvironment("Testing");
            builder.ConfigureAppConfiguration((_, configuration) =>
                configuration.AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["Storage:RootDirectory"] = Path.Combine(storagePath, "files"),
                    ["ConnectionStrings:Karaoke"] = $"Data Source={databaseName};Mode=Memory;Cache=Shared",
                    ["AIWorker:BaseUrl"] = "http://127.0.0.1:1/",
                    ["Frontend:Origins:0"] = "http://localhost"
                }));
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<KaraokeDbContext>();
                services.RemoveAll<DbContextOptions<KaraokeDbContext>>();
                services.AddDbContext<KaraokeDbContext>(options => options.UseSqlite(connection));
                services.AddHttpClient("youtube")
                    .ConfigurePrimaryHttpMessageHandler(() => new YouTubeMetadataHandler());
            });
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            if (!disposing)
                return;
            connection.Dispose();
            if (Directory.Exists(storagePath))
                Directory.Delete(storagePath, recursive: true);
        }

        private sealed class YouTubeMetadataHandler : HttpMessageHandler
        {
            protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
                Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(
                        """{"title":"Test video","author_name":"Test channel"}""",
                        Encoding.UTF8,
                        "application/json")
                });
        }
    }
}
