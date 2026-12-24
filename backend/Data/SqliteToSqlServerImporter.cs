using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

namespace Karaoke.Api.Data;

public static class SqliteToSqlServerImporter
{
    public static async Task ImportAsync(string sqlitePath, string sqlServerConnectionString)
    {
        var fullSqlitePath = Path.GetFullPath(sqlitePath);
        if (!File.Exists(fullSqlitePath))
            throw new FileNotFoundException("The existing SQLite database file was not found.", fullSqlitePath);

        var sqliteConnectionString = new SqliteConnectionStringBuilder
        {
            DataSource = fullSqlitePath,
            Mode = SqliteOpenMode.ReadOnly
        }.ToString();
        var sourceOptions = new DbContextOptionsBuilder<KaraokeDbContext>()
            .UseSqlite(sqliteConnectionString)
            .Options;
        var targetOptions = new DbContextOptionsBuilder<KaraokeDbContext>()
            .UseSqlServer(sqlServerConnectionString)
            .Options;

        await using var source = new KaraokeDbContext(sourceOptions);
        await using var target = new KaraokeDbContext(targetOptions);

        if (!await source.Database.CanConnectAsync())
            throw new InvalidOperationException("The existing SQLite database could not be opened.");

        await target.Database.MigrateAsync();
        if (await target.Songs.AnyAsync() ||
            await target.ProcessingJobs.AnyAsync() ||
            await target.AudioTracks.AnyAsync() ||
            await target.Lyrics.AnyAsync() ||
            await target.Playlists.AnyAsync() ||
            await target.PlaylistSongs.AnyAsync() ||
            await target.Set<RecentPlay>().AnyAsync())
            throw new InvalidOperationException("SQL Server already contains application data; import was stopped to avoid duplicates.");

        var songs = await source.Songs.AsNoTracking().ToListAsync();
        var jobs = await source.ProcessingJobs.AsNoTracking().ToListAsync();
        var tracks = await source.AudioTracks.AsNoTracking().ToListAsync();
        var lyrics = await source.Lyrics.AsNoTracking().ToListAsync();
        var playlists = await source.Playlists.AsNoTracking().ToListAsync();
        var playlistSongs = await source.PlaylistSongs.AsNoTracking().ToListAsync();
        var recentPlays = await source.Set<RecentPlay>().AsNoTracking().ToListAsync();

        await using var transaction = await target.Database.BeginTransactionAsync();
        target.Songs.AddRange(songs);
        target.ProcessingJobs.AddRange(jobs);
        target.AudioTracks.AddRange(tracks);
        target.Lyrics.AddRange(lyrics);
        target.Playlists.AddRange(playlists);
        target.PlaylistSongs.AddRange(playlistSongs);
        target.Set<RecentPlay>().AddRange(recentPlays);
        await target.SaveChangesAsync();
        await transaction.CommitAsync();

        Console.WriteLine(
            $"Imported {songs.Count} songs, {jobs.Count} jobs, {tracks.Count} tracks, {lyrics.Count} lyric segments, " +
            $"{playlists.Count} playlists, {playlistSongs.Count} playlist entries, and {recentPlays.Count} recent-play records.");
    }
}
