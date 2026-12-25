using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Collections.Concurrent;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Karaoke.Api.Data;
using System.Text;

namespace Karaoke.Api.Tests;

public sealed class StudioApiTests
{
    [Fact]
    public async Task YouTube_search_reports_server_setup_when_no_api_key_is_configured()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();

        using var config = await client.GetAsync("/api/youtube/config");
        config.EnsureSuccessStatusCode();
        using var configJson = JsonDocument.Parse(await config.Content.ReadAsStringAsync());
        Assert.False(configJson.RootElement.GetProperty("data").GetProperty("searchConfigured").GetBoolean());

        using var response = await client.GetAsync("/api/youtube/search?q=music");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("youtube_search_not_configured",
            json.RootElement.GetProperty("error").GetProperty("code").GetString());
    }

    [Fact]
    public async Task YouTube_double_underscore_key_enables_search_without_appearing_in_responses_or_logs()
    {
        const string testApiKey = "fake-youtube-key-for-tests-only";
        await using var factory = new ApiFactory(testApiKey);
        using var client = factory.CreateClient();

        using var config = await client.GetAsync("/api/youtube/config");
        config.EnsureSuccessStatusCode();
        var configBody = await config.Content.ReadAsStringAsync();
        using var configJson = JsonDocument.Parse(configBody);
        Assert.True(configJson.RootElement.GetProperty("data").GetProperty("searchConfigured").GetBoolean());
        Assert.DoesNotContain(testApiKey, configBody);

        using var search = await client.GetAsync("/api/youtube/search?q=Perfect%20Karaoke");
        search.EnsureSuccessStatusCode();
        var searchBody = await search.Content.ReadAsStringAsync();
        Assert.DoesNotContain(testApiKey, searchBody);
        Assert.DoesNotContain(testApiKey, factory.Logs);
    }

    [Fact]
    public async Task YouTube_video_id_metadata_route_reuses_safe_metadata_lookup()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();

        using var response = await client.GetAsync("/api/youtube/videos/abcdefghijk");

        response.EnsureSuccessStatusCode();
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var metadata = json.RootElement.GetProperty("data");
        Assert.Equal("abcdefghijk", metadata.GetProperty("videoId").GetString());
        Assert.Equal("Test video", metadata.GetProperty("title").GetString());
    }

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
        var document = await openApi.Content.ReadAsStringAsync();
        Assert.Contains("/api/youtube/config", document);
        Assert.Contains("/api/youtube/videos/{videoId}", document);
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
    public async Task Deliberate_playbacks_increment_play_count_and_popular_sort_uses_persisted_count()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();
        var mostPlayed = await UploadWaveAsync(client, "Most played");
        var secondPlayed = await UploadWaveAsync(client, "Second played");
        var neverPlayed = await UploadWaveAsync(client, "Never played");
        var mostPlayedId = mostPlayed.GetProperty("id").GetString()!;
        var secondPlayedId = secondPlayed.GetProperty("id").GetString()!;
        var neverPlayedId = neverPlayed.GetProperty("id").GetString()!;

        foreach (var id in new[] { mostPlayedId, mostPlayedId, mostPlayedId, secondPlayedId })
        {
            using var played = await client.PostAsync($"/api/songs/{id}/play", content: null);
            Assert.Equal(HttpStatusCode.NoContent, played.StatusCode);
        }

        using var popular = await client.GetAsync("/api/songs?sort=popular&limit=100");
        popular.EnsureSuccessStatusCode();
        using var popularJson = JsonDocument.Parse(await popular.Content.ReadAsStringAsync());
        var popularSongs = popularJson.RootElement.GetProperty("data").GetProperty("items");
        Assert.Equal(mostPlayedId, popularSongs[0].GetProperty("id").GetString());
        Assert.Equal(3, popularSongs[0].GetProperty("playCount").GetInt32());
        Assert.Equal(secondPlayedId, popularSongs[1].GetProperty("id").GetString());
        Assert.Equal(1, popularSongs[1].GetProperty("playCount").GetInt32());
        Assert.Equal(neverPlayedId, popularSongs[2].GetProperty("id").GetString());
        Assert.Equal(0, popularSongs[2].GetProperty("playCount").GetInt32());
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
                    originalText = "Hello words",
                    correctedText = "Hello world",
                    confidenceScore = 0.61,
                    alternativeSuggestions = new[] { "Hello words" },
                    needsReview = true,
                    correctionReason = "ASR models disagree.",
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
        var savedLyric = fetched.RootElement.GetProperty("data")[0];
        Assert.Equal("world", savedLyric.GetProperty("words")[1].GetProperty("text").GetString());
        Assert.Equal("Hello words", savedLyric.GetProperty("originalText").GetString());
        Assert.Equal("Hello world", savedLyric.GetProperty("correctedText").GetString());
        Assert.Equal(0.61, savedLyric.GetProperty("confidenceScore").GetDouble());
        Assert.True(savedLyric.GetProperty("needsReview").GetBoolean());
        Assert.Equal("Hello words", savedLyric.GetProperty("alternativeSuggestions")[0].GetString());
    }

    [Fact]
    public async Task Reference_corrections_apply_as_verified_versions_and_restore_original_timestamps()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();
        var song = await UploadWaveAsync(client);
        var songId = song.GetProperty("id").GetString()!;

        using var putLyrics = await client.PutAsJsonAsync($"/api/songs/{songId}/lyrics", new
        {
            lyrics = new[]
            {
                new
                {
                    text = "Anh mãi bên nhâu",
                    originalText = "Anh mãi bên nhâu",
                    correctedText = "Anh mãi bên nhâu",
                    needsReview = true,
                    startTime = 1.0,
                    endTime = 3.0,
                    sequence = 0,
                    words = new[]
                    {
                        new { text = "Anh", startTime = 1.0, endTime = 1.3 },
                        new { text = "mãi", startTime = 1.4, endTime = 1.7 },
                        new { text = "bên", startTime = 1.8, endTime = 2.1 },
                        new { text = "nhâu", startTime = 2.2, endTime = 3.0 }
                    }
                }
            }
        });
        Assert.Equal(HttpStatusCode.OK, putLyrics.StatusCode);

        using var saveReference = await client.PostAsJsonAsync($"/api/songs/{songId}/lyrics/reference",
            new { content = "Anh mãi bên nhau", sourceName = "User supplied" });
        Assert.Equal(HttpStatusCode.OK, saveReference.StatusCode);
        using var referenceJson = JsonDocument.Parse(await saveReference.Content.ReadAsStringAsync());
        var referenceId = referenceJson.RootElement.GetProperty("data").GetProperty("id").GetString();

        using var compare = await client.PostAsJsonAsync($"/api/songs/{songId}/lyrics/compare",
            new { referenceLyricsId = referenceId });
        Assert.Equal(HttpStatusCode.OK, compare.StatusCode);
        using var compareJson = JsonDocument.Parse(await compare.Content.ReadAsStringAsync());
        var session = compareJson.RootElement.GetProperty("data");
        var sessionId = session.GetProperty("id").GetString();
        var suggestion = Assert.Single(session.GetProperty("suggestions").EnumerateArray().ToArray());
        var itemId = suggestion.GetProperty("id").GetString();
        Assert.Equal("nhâu", suggestion.GetProperty("originalText").GetString());
        Assert.Equal("nhau", suggestion.GetProperty("referenceText").GetString());
        Assert.Equal("Pending", suggestion.GetProperty("status").GetString());

        using var blockedApply = await client.PostAsJsonAsync(
            $"/api/songs/{songId}/lyrics/corrections/{sessionId}/apply", new { });
        Assert.Equal(HttpStatusCode.Conflict, blockedApply.StatusCode);

        using var decisions = await client.PutAsJsonAsync(
            $"/api/songs/{songId}/lyrics/corrections/{sessionId}/decisions",
            new { decisions = new[] { new { itemId, status = "Accepted", suggestedText = "nhau" } } });
        Assert.Equal(HttpStatusCode.OK, decisions.StatusCode);

        using var apply = await client.PostAsJsonAsync(
            $"/api/songs/{songId}/lyrics/corrections/{sessionId}/apply", new { });
        Assert.Equal(HttpStatusCode.OK, apply.StatusCode);
        using var appliedJson = JsonDocument.Parse(await apply.Content.ReadAsStringAsync());
        var applied = appliedJson.RootElement.GetProperty("data").GetProperty("lyrics")[0];
        Assert.Equal("Anh mãi bên nhau", applied.GetProperty("text").GetString());
        Assert.False(applied.GetProperty("needsReview").GetBoolean());
        Assert.False(applied.GetProperty("needsAlignment").GetBoolean());
        Assert.Equal(1.0, applied.GetProperty("startTime").GetDouble());
        Assert.Equal(3.0, applied.GetProperty("endTime").GetDouble());
        Assert.Equal(2.2, applied.GetProperty("words")[3].GetProperty("startTime").GetDouble());

        using var versions = await client.GetAsync($"/api/songs/{songId}/lyrics/versions");
        using var versionsJson = JsonDocument.Parse(await versions.Content.ReadAsStringAsync());
        var originalVersion = versionsJson.RootElement.GetProperty("data").EnumerateArray()
            .Single(version => version.GetProperty("versionType").GetString() == "BeforeCorrection");
        var originalVersionId = originalVersion.GetProperty("id").GetString();
        Assert.Contains(versionsJson.RootElement.GetProperty("data").EnumerateArray(),
            version => version.GetProperty("isVerified").GetBoolean());

        using var restore = await client.PostAsync(
            $"/api/songs/{songId}/lyrics/restore/{originalVersionId}", content: null);
        Assert.Equal(HttpStatusCode.OK, restore.StatusCode);
        using var restoredJson = JsonDocument.Parse(await restore.Content.ReadAsStringAsync());
        var restored = restoredJson.RootElement.GetProperty("data").GetProperty("lyrics")[0];
        Assert.Equal("Anh mãi bên nhâu", restored.GetProperty("text").GetString());
        Assert.True(restored.GetProperty("needsReview").GetBoolean());
        Assert.Equal(1.0, restored.GetProperty("startTime").GetDouble());
        Assert.Equal(2.2, restored.GetProperty("words")[3].GetProperty("startTime").GetDouble());
    }

    [Fact]
    public async Task Accepted_insertions_require_alignment_and_stale_comparisons_are_rejected()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();
        var song = await UploadWaveAsync(client);
        var songId = song.GetProperty("id").GetString()!;

        using var putLyrics = await client.PutAsJsonAsync($"/api/songs/{songId}/lyrics", new
        {
            lyrics = new[]
            {
                new
                {
                    text = "Anh mãi",
                    startTime = 1.0,
                    endTime = 2.0,
                    sequence = 0,
                    words = new[]
                    {
                        new { text = "Anh", startTime = 1.0, endTime = 1.4 },
                        new { text = "mãi", startTime = 1.5, endTime = 2.0 }
                    }
                }
            }
        });
        Assert.Equal(HttpStatusCode.OK, putLyrics.StatusCode);
        using var saveReference = await client.PostAsJsonAsync($"/api/songs/{songId}/lyrics/reference",
            new { content = "Anh luôn mãi" });
        using var referenceJson = JsonDocument.Parse(await saveReference.Content.ReadAsStringAsync());
        var referenceId = referenceJson.RootElement.GetProperty("data").GetProperty("id").GetString();
        using var compare = await client.PostAsJsonAsync($"/api/songs/{songId}/lyrics/compare",
            new { referenceLyricsId = referenceId });
        using var compareJson = JsonDocument.Parse(await compare.Content.ReadAsStringAsync());
        var session = compareJson.RootElement.GetProperty("data");
        var sessionId = session.GetProperty("id").GetString();
        var suggestion = Assert.Single(session.GetProperty("suggestions").EnumerateArray().ToArray());

        using var decisions = await client.PutAsJsonAsync(
            $"/api/songs/{songId}/lyrics/corrections/{sessionId}/decisions",
            new
            {
                decisions = new[]
                {
                    new { itemId = suggestion.GetProperty("id").GetString(), status = "Accepted", suggestedText = "luôn" }
                }
            });
        Assert.Equal(HttpStatusCode.OK, decisions.StatusCode);
        using var apply = await client.PostAsJsonAsync(
            $"/api/songs/{songId}/lyrics/corrections/{sessionId}/apply", new { });
        Assert.Equal(HttpStatusCode.OK, apply.StatusCode);
        using var appliedJson = JsonDocument.Parse(await apply.Content.ReadAsStringAsync());
        var applied = appliedJson.RootElement.GetProperty("data").GetProperty("lyrics")[0];
        Assert.Equal("Anh luôn mãi", applied.GetProperty("text").GetString());
        Assert.True(applied.GetProperty("needsAlignment").GetBoolean());
        Assert.Equal(1.0, applied.GetProperty("startTime").GetDouble());
        Assert.Empty(applied.GetProperty("words").EnumerateArray());

        using var compareAgain = await client.PostAsJsonAsync($"/api/songs/{songId}/lyrics/compare",
            new { referenceLyricsId = referenceId });
        using var staleSession = JsonDocument.Parse(await compareAgain.Content.ReadAsStringAsync());
        var staleSessionId = staleSession.RootElement.GetProperty("data").GetProperty("id").GetString();
        using var editAfterCompare = await client.PutAsJsonAsync($"/api/songs/{songId}/lyrics", new
        {
            lyrics = new[]
            {
                new { text = "Changed after compare", startTime = 1.0, endTime = 2.0, sequence = 0 }
            }
        });
        Assert.Equal(HttpStatusCode.OK, editAfterCompare.StatusCode);
        using var staleApply = await client.PostAsJsonAsync(
            $"/api/songs/{songId}/lyrics/corrections/{staleSessionId}/apply", new { });
        Assert.Equal(HttpStatusCode.Conflict, staleApply.StatusCode);
        using var staleError = JsonDocument.Parse(await staleApply.Content.ReadAsStringAsync());
        Assert.Equal("lyrics_changed_since_comparison", staleError.RootElement.GetProperty("error").GetProperty("code").GetString());
    }

    [Fact]
    public async Task Rejected_reference_suggestion_keeps_the_whisper_text_and_line_timestamps()
    {
        await using var factory = new ApiFactory();
        using var client = factory.CreateClient();
        var song = await UploadWaveAsync(client);
        var songId = song.GetProperty("id").GetString()!;

        using var putLyrics = await client.PutAsJsonAsync($"/api/songs/{songId}/lyrics", new
        {
            lyrics = new[]
            {
                new { text = "Anh mãi bên nhâu", startTime = 0.5, endTime = 2.5, sequence = 0 }
            }
        });
        Assert.Equal(HttpStatusCode.OK, putLyrics.StatusCode);
        using var saveReference = await client.PostAsJsonAsync($"/api/songs/{songId}/lyrics/reference",
            new { content = "Anh mãi bên nhau" });
        using var reference = JsonDocument.Parse(await saveReference.Content.ReadAsStringAsync());
        var referenceId = reference.RootElement.GetProperty("data").GetProperty("id").GetString();
        using var compare = await client.PostAsJsonAsync($"/api/songs/{songId}/lyrics/compare",
            new { referenceLyricsId = referenceId });
        using var comparison = JsonDocument.Parse(await compare.Content.ReadAsStringAsync());
        var session = comparison.RootElement.GetProperty("data");
        var sessionId = session.GetProperty("id").GetString();
        var suggestion = Assert.Single(session.GetProperty("suggestions").EnumerateArray().ToArray());

        using var decision = await client.PutAsJsonAsync(
            $"/api/songs/{songId}/lyrics/corrections/{sessionId}/decisions",
            new { decisions = new[] { new { itemId = suggestion.GetProperty("id").GetString(), status = "Rejected" } } });
        Assert.Equal(HttpStatusCode.OK, decision.StatusCode);
        using var apply = await client.PostAsJsonAsync(
            $"/api/songs/{songId}/lyrics/corrections/{sessionId}/apply", new { });
        Assert.Equal(HttpStatusCode.OK, apply.StatusCode);
        using var applied = JsonDocument.Parse(await apply.Content.ReadAsStringAsync());
        var lyric = applied.RootElement.GetProperty("data").GetProperty("lyrics")[0];
        Assert.Equal("Anh mãi bên nhâu", lyric.GetProperty("text").GetString());
        Assert.False(lyric.GetProperty("needsReview").GetBoolean());
        Assert.Equal(0.5, lyric.GetProperty("startTime").GetDouble());
        Assert.Equal(2.5, lyric.GetProperty("endTime").GetDouble());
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

    private static async Task<JsonElement> UploadWaveAsync(HttpClient client, string title = "Uploaded test audio")
    {
        using var content = new MultipartFormDataContent();
        var file = new ByteArrayContent(CreateWaveHeader());
        file.Headers.ContentType = new MediaTypeHeaderValue("audio/wav");
        content.Add(file, "file", "sample.wav");
        content.Add(new StringContent(title), "title");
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
        private readonly string? youtubeApiKey;
        private readonly TestLogProvider logProvider = new();

        public ApiFactory(string? youtubeApiKey = null)
        {
            this.youtubeApiKey = youtubeApiKey;
            connection = new SqliteConnection($"Data Source={databaseName};Mode=Memory;Cache=Shared");
            connection.Open();
            Directory.CreateDirectory(storagePath);
        }

        public string Logs => logProvider.Messages;

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseEnvironment("Testing");
            builder.ConfigureLogging(logging => logging.AddProvider(logProvider));
            builder.ConfigureAppConfiguration((_, configuration) =>
                configuration.AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["Storage:RootDirectory"] = Path.Combine(storagePath, "files"),
                    ["ConnectionStrings:Karaoke"] = $"Data Source={databaseName};Mode=Memory;Cache=Shared",
                    ["AIWorker:BaseUrl"] = "http://127.0.0.1:1/",
                    ["YouTube:ApiKey"] = "",
                    ["YouTube__ApiKey"] = youtubeApiKey,
                    ["Frontend:Origins:0"] = "http://localhost"
                }));
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<KaraokeDbContext>();
                services.RemoveAll<DbContextOptions<KaraokeDbContext>>();
                services.AddDbContext<KaraokeDbContext>(options => options.UseSqlite(connection));
                services.AddHttpClient("youtube")
                    .ConfigurePrimaryHttpMessageHandler(() => new YouTubeMetadataHandler());
                services.AddHttpClient("youtube-search")
                    .ConfigurePrimaryHttpMessageHandler(() => new YouTubeSearchHandler());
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

        private sealed class YouTubeSearchHandler : HttpMessageHandler
        {
            protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
                Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(
                        """{"items":[{"id":{"videoId":"abcdefghijk"},"snippet":{"title":"Test video","channelTitle":"Test channel"}}]}""",
                        Encoding.UTF8,
                        "application/json")
                });
        }

        private sealed class TestLogProvider : ILoggerProvider
        {
            private readonly ConcurrentQueue<string> messages = new();

            public string Messages => string.Join(Environment.NewLine, messages);

            public ILogger CreateLogger(string categoryName) => new TestLogger(categoryName, messages);

            public void Dispose() { }

            private sealed class TestLogger(string categoryName, ConcurrentQueue<string> messages) : ILogger
            {
                public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
                public bool IsEnabled(LogLevel logLevel) => true;

                public void Log<TState>(
                    LogLevel logLevel,
                    EventId eventId,
                    TState state,
                    Exception? exception,
                    Func<TState, Exception?, string> formatter)
                {
                    messages.Enqueue($"{categoryName} {formatter(state, exception)} {exception}");
                }
            }
        }
    }
}
