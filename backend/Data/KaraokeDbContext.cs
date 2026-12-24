using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;

namespace Karaoke.Api.Data;

public sealed class KaraokeDbContext(DbContextOptions<KaraokeDbContext> options) : DbContext(options)
{
    public DbSet<Song> Songs => Set<Song>();
    public DbSet<ProcessingJob> ProcessingJobs => Set<ProcessingJob>();
    public DbSet<AudioTrack> AudioTracks => Set<AudioTrack>();
    public DbSet<Lyric> Lyrics => Set<Lyric>();
    public DbSet<Playlist> Playlists => Set<Playlist>();
    public DbSet<PlaylistSong> PlaylistSongs => Set<PlaylistSong>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<Song>(entity =>
        {
            entity.HasKey(song => song.Id);
            entity.Property(song => song.Title).HasMaxLength(300).IsRequired();
            entity.Property(song => song.Artist).HasMaxLength(300).IsRequired();
            entity.Property(song => song.SourceType).HasMaxLength(40).IsRequired();
            entity.Property(song => song.SourceUrl).HasMaxLength(2048);
            entity.Property(song => song.CreatedAt).HasConversion<UnixMillisecondsConverter>();
            entity.Property(song => song.UpdatedAt).HasConversion<UnixMillisecondsConverter>();
            entity.HasIndex(song => song.CreatedAt);
            entity.HasIndex(song => new { song.Status, song.UpdatedAt });
            entity.HasIndex(song => song.IsFavorite);
            entity.HasMany(song => song.AudioTracks).WithOne(track => track.Song).HasForeignKey(track => track.SongId).OnDelete(DeleteBehavior.Cascade);
            entity.HasMany(song => song.ProcessingJobs).WithOne(job => job.Song).HasForeignKey(job => job.SongId).OnDelete(DeleteBehavior.Cascade);
            entity.HasMany(song => song.Lyrics).WithOne(lyric => lyric.Song).HasForeignKey(lyric => lyric.SongId).OnDelete(DeleteBehavior.Cascade);
            entity.HasOne(song => song.RecentPlay).WithOne(play => play.Song).HasForeignKey<RecentPlay>(play => play.SongId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<RecentPlay>(entity =>
        {
            entity.HasKey(play => play.SongId);
            entity.Property(play => play.PlayedAt).HasConversion<UnixMillisecondsConverter>();
            entity.HasIndex(play => play.PlayedAt);
        });

        modelBuilder.Entity<ProcessingJob>(entity =>
        {
            entity.HasKey(job => job.Id);
            entity.Property(job => job.JobType).HasMaxLength(80).IsRequired();
            entity.Property(job => job.CurrentStep).HasMaxLength(120).IsRequired();
            entity.Property(job => job.ErrorMessage).HasMaxLength(2000);
            entity.Property(job => job.CreatedAt).HasConversion<UnixMillisecondsConverter>();
            entity.Property(job => job.StartedAt).HasConversion<UnixMillisecondsConverter>();
            entity.Property(job => job.CompletedAt).HasConversion<UnixMillisecondsConverter>();
            entity.HasIndex(job => new { job.Status, job.CreatedAt });
        });

        modelBuilder.Entity<AudioTrack>(entity =>
        {
            entity.HasKey(track => track.Id);
            entity.Property(track => track.FilePath).HasMaxLength(500).IsRequired();
            entity.Property(track => track.CreatedAt).HasConversion<UnixMillisecondsConverter>();
            entity.HasIndex(track => new { track.SongId, track.TrackType }).IsUnique();
        });

        modelBuilder.Entity<Lyric>(entity =>
        {
            entity.HasKey(lyric => lyric.Id);
            entity.Property(lyric => lyric.Text).HasMaxLength(2000).IsRequired();
            entity.Property(lyric => lyric.CreatedAt).HasConversion<UnixMillisecondsConverter>();
            entity.HasIndex(lyric => new { lyric.SongId, lyric.Sequence }).IsUnique();
        });

        modelBuilder.Entity<Playlist>(entity =>
        {
            entity.HasKey(playlist => playlist.Id);
            entity.Property(playlist => playlist.Name).HasMaxLength(120).IsRequired();
            entity.Property(playlist => playlist.Description).HasMaxLength(1000);
            entity.Property(playlist => playlist.CoverImage).HasMaxLength(2048);
            entity.Property(playlist => playlist.CreatedAt).HasConversion<UnixMillisecondsConverter>();
            entity.HasIndex(playlist => playlist.Name);
        });

        modelBuilder.Entity<PlaylistSong>(entity =>
        {
            entity.HasKey(item => item.Id);
            entity.HasIndex(item => new { item.PlaylistId, item.SongId }).IsUnique();
            entity.HasIndex(item => new { item.PlaylistId, item.SortOrder });
            entity.HasOne(item => item.Playlist).WithMany(playlist => playlist.Songs).HasForeignKey(item => item.PlaylistId).OnDelete(DeleteBehavior.Cascade);
            entity.HasOne(item => item.Song).WithMany(song => song.PlaylistSongs).HasForeignKey(item => item.SongId).OnDelete(DeleteBehavior.Cascade);
        });
    }
}

public sealed class UnixMillisecondsConverter() : ValueConverter<DateTimeOffset, long>(
    value => value.ToUnixTimeMilliseconds(),
    value => DateTimeOffset.FromUnixTimeMilliseconds(value));
