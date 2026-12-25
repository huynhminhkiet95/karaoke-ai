using System.Text.Json.Serialization;
using Karaoke.Api.Data;
using Karaoke.Api.Endpoints;
using Karaoke.Api.Hubs;
using Karaoke.Api.Infrastructure;
using Karaoke.Api.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.AspNetCore.Http.Features;

if (args.Length == 2 && args[0] == "--import-sqlite")
{
    var migrationConnectionString = Environment.GetEnvironmentVariable("ConnectionStrings__Karaoke")
        ?? "Server=localhost;Database=Karaoke;Integrated Security=True;Encrypt=True;TrustServerCertificate=True";
    await SqliteToSqlServerImporter.ImportAsync(args[1], migrationConnectionString);
    return;
}

var builder = WebApplication.CreateBuilder(args);
const long maxAudioFileBytes = 512L * 1024 * 1024;
const long maxRequestBodyBytes = maxAudioFileBytes + 1L * 1024 * 1024;
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = maxRequestBodyBytes);
builder.Services.Configure<FormOptions>(options => options.MultipartBodyLengthLimit = maxAudioFileBytes);

builder.Services
    .AddControllers()
    .AddJsonOptions(options => options.JsonSerializerOptions.Converters.Add(new JsonStringEnumConverter()));
builder.Services.ConfigureHttpJsonOptions(options =>
    options.SerializerOptions.Converters.Add(new JsonStringEnumConverter()));
builder.Services.AddOpenApi();
builder.Services.AddSwaggerGen();
builder.Services.AddSignalR();
builder.Services.AddCors(options =>
{
    var origins = builder.Configuration.GetSection("Frontend:Origins").Get<string[]>() ??
        ["http://localhost:5173", "http://localhost:8443"];
    options.AddPolicy("frontend", policy =>
        policy.WithOrigins(origins).AllowAnyHeader().AllowAnyMethod().AllowCredentials());
});

var connectionString = builder.Configuration.GetConnectionString("Karaoke")
    ?? throw new InvalidOperationException("ConnectionStrings:Karaoke must be configured.");
builder.Services.AddDbContext<KaraokeDbContext>(options =>
{
    if (builder.Environment.IsEnvironment("Testing"))
        options.UseSqlite(connectionString);
    else
        options.UseSqlServer(connectionString);
});
builder.Services.AddSingleton<LocalStorage>();
builder.Services.AddSingleton<ProcessingQueue>();
builder.Services.AddHttpClient<WorkerClient>(client =>
{
    var workerUrl = builder.Configuration["AIWorker:BaseUrl"] ?? "http://localhost:8001/";
    client.BaseAddress = new Uri(workerUrl.EndsWith('/') ? workerUrl : $"{workerUrl}/");
    client.Timeout = TimeSpan.FromMinutes(15);
});
builder.Services.AddHttpClient("youtube", client =>
{
    client.Timeout = TimeSpan.FromSeconds(10);
    client.DefaultRequestHeaders.UserAgent.ParseAdd("AI-Karaoke-Studio/1.0");
});
builder.Logging.AddFilter("System.Net.Http.HttpClient.youtube-search", LogLevel.None);
builder.Services.AddHttpClient("youtube-search", client =>
{
    client.Timeout = TimeSpan.FromSeconds(10);
    client.DefaultRequestHeaders.UserAgent.ParseAdd("AI-Karaoke-Studio/1.0");
});
builder.Services.AddSingleton<YouTubeMetadataService>();
builder.Services.AddSingleton<YouTubeSearchService>();
builder.Services.AddScoped<LyricsCorrectionService>();
builder.Services.AddHttpClient<LyricsCorrectionAnalyzer>();
builder.Services.AddSingleton<ProcessingJobService>();
builder.Services.AddScoped<PlaybackQueueService>();
builder.Services.AddHostedService(serviceProvider => serviceProvider.GetRequiredService<ProcessingJobService>());

var app = builder.Build();
Directory.CreateDirectory(Path.Combine(app.Environment.ContentRootPath, "App_Data"));
await using (var scope = app.Services.CreateAsyncScope())
{
    var db = scope.ServiceProvider.GetRequiredService<KaraokeDbContext>();
    if (app.Environment.IsEnvironment("Testing"))
        await db.Database.EnsureCreatedAsync();
    else
        await db.Database.MigrateAsync();
}

app.UseMiddleware<ExceptionHandlingMiddleware>();
app.UseCors("frontend");
app.MapOpenApi();
app.UseSwagger();
app.UseSwaggerUI(options => options.SwaggerEndpoint("/openapi/v1.json", "AI Karaoke API v1"));
app.MapHub<ProcessingHub>("/hubs/processing");
app.MapGet("/api/health", async (KaraokeDbContext db, CancellationToken cancellationToken) =>
{
    var connected = await db.Database.CanConnectAsync(cancellationToken);
    return connected
        ? Results.Ok(new { data = new { status = "healthy", database = "connected" } })
        : Results.Problem(statusCode: StatusCodes.Status503ServiceUnavailable, title: "Database unavailable");
}).WithSummary("Check API and database health.");

var api = app.MapGroup("/api");
api.MapSongEndpoints();
api.MapLyricsEndpoints();
api.MapPlaylistEndpoints();
api.MapPlaybackQueueEndpoints();
api.MapJobEndpoints();
api.MapYouTubeEndpoints();

app.Run();

public partial class Program;
