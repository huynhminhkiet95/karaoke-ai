using Karaoke.Api.Contracts;
using Karaoke.Api.Data;
using Karaoke.Api.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace Karaoke.Api.Endpoints;

public static class PlaylistEndpoints
{
    public static RouteGroupBuilder MapPlaylistEndpoints(this RouteGroupBuilder api)
    {
        api.MapGet("/playlists", ListAsync).WithSummary("List playlists and ordered song IDs.");
        api.MapPost("/playlists", CreateAsync).WithSummary("Create a playlist.");
        api.MapPut("/playlists/{id:guid}", UpdateAsync).WithSummary("Update playlist details and optionally replace its songs.");
        api.MapDelete("/playlists/{id:guid}", DeleteAsync).WithSummary("Delete a playlist.");
        api.MapPost("/playlists/{id:guid}/songs", AddSongsAsync).WithSummary("Add songs to a playlist.");
        api.MapDelete("/playlists/{id:guid}/songs/{songId:guid}", RemoveSongAsync).WithSummary("Remove a song from a playlist.");
        return api;
    }

    private static async Task<IResult> ListAsync(KaraokeDbContext db, CancellationToken cancellationToken)
    {
        var playlists = await db.Playlists.Include(playlist => playlist.Songs)
            .AsNoTracking()
            .OrderBy(playlist => playlist.Name)
            .ToListAsync(cancellationToken);
        return Results.Ok(new ApiResponse<IReadOnlyList<PlaylistDto>>(playlists.Select(playlist => playlist.ToDto()).ToArray()));
    }

    private static async Task<IResult> CreateAsync(PlaylistRequest input, KaraokeDbContext db, CancellationToken cancellationToken)
    {
        var name = ValidateName(input.Name);
        var playlist = new Playlist
        {
            Name = name,
            Description = TrimTo(input.Description, 1000),
            CoverImage = TrimTo(input.CoverImage, 2048)
        };
        if (input.SongIds is not null)
            await ReplaceSongsAsync(playlist, input.SongIds, db, cancellationToken);

        db.Playlists.Add(playlist);
        await db.SaveChangesAsync(cancellationToken);
        return Results.Created($"/api/playlists/{playlist.Id}", new ApiResponse<PlaylistDto>(playlist.ToDto()));
    }

    private static async Task<IResult> UpdateAsync(
        Guid id,
        PlaylistRequest input,
        KaraokeDbContext db,
        CancellationToken cancellationToken)
    {
        var playlist = await db.Playlists.Include(item => item.Songs)
            .SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
        if (playlist is null)
            throw new ApiException(StatusCodes.Status404NotFound, "playlist_not_found", "The requested playlist was not found.");

        playlist.Name = ValidateName(input.Name);
        playlist.Description = TrimTo(input.Description, 1000);
        playlist.CoverImage = TrimTo(input.CoverImage, 2048);
        if (input.SongIds is not null)
            await ReplaceSongsAsync(playlist, input.SongIds, db, cancellationToken);

        await db.SaveChangesAsync(cancellationToken);
        return Results.Ok(new ApiResponse<PlaylistDto>(playlist.ToDto()));
    }

    private static async Task<IResult> DeleteAsync(Guid id, KaraokeDbContext db, CancellationToken cancellationToken)
    {
        var playlist = await db.Playlists.SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
        if (playlist is null)
            throw new ApiException(StatusCodes.Status404NotFound, "playlist_not_found", "The requested playlist was not found.");
        db.Playlists.Remove(playlist);
        await db.SaveChangesAsync(cancellationToken);
        return Results.NoContent();
    }

    private static async Task<IResult> AddSongsAsync(
        Guid id,
        AddPlaylistSongsRequest input,
        KaraokeDbContext db,
        CancellationToken cancellationToken)
    {
        var playlist = await db.Playlists.Include(item => item.Songs)
            .SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
        if (playlist is null)
            throw new ApiException(StatusCodes.Status404NotFound, "playlist_not_found", "The requested playlist was not found.");

        await EnsureSongsExistAsync(input.SongIds, db, cancellationToken);
        var order = playlist.Songs.Count == 0 ? 0 : playlist.Songs.Max(item => item.SortOrder) + 1;
        foreach (var songId in input.SongIds.Distinct())
        {
            if (playlist.Songs.Any(item => item.SongId == songId))
                continue;
            playlist.Songs.Add(new PlaylistSong { PlaylistId = id, SongId = songId, SortOrder = order++ });
        }
        await db.SaveChangesAsync(cancellationToken);
        return Results.Ok(new ApiResponse<PlaylistDto>(playlist.ToDto()));
    }

    private static async Task<IResult> RemoveSongAsync(
        Guid id,
        Guid songId,
        KaraokeDbContext db,
        CancellationToken cancellationToken)
    {
        var item = await db.PlaylistSongs.SingleOrDefaultAsync(
            song => song.PlaylistId == id && song.SongId == songId,
            cancellationToken);
        if (item is null)
            throw new ApiException(StatusCodes.Status404NotFound, "playlist_song_not_found", "The requested song is not in this playlist.");
        db.PlaylistSongs.Remove(item);
        await db.SaveChangesAsync(cancellationToken);
        return Results.NoContent();
    }

    private static async Task ReplaceSongsAsync(
        Playlist playlist,
        IReadOnlyList<Guid> songIds,
        KaraokeDbContext db,
        CancellationToken cancellationToken)
    {
        await EnsureSongsExistAsync(songIds, db, cancellationToken);
        playlist.Songs.Clear();
        foreach (var (songId, index) in songIds.Distinct().Select((songId, index) => (songId, index)))
            playlist.Songs.Add(new PlaylistSong { PlaylistId = playlist.Id, SongId = songId, SortOrder = index });
    }

    private static async Task EnsureSongsExistAsync(IReadOnlyList<Guid> songIds, KaraokeDbContext db, CancellationToken cancellationToken)
    {
        if (songIds.Count > 1000)
            throw new ApiException(StatusCodes.Status400BadRequest, "too_many_songs", "A playlist can contain at most 1,000 songs.");
        var distinctIds = songIds.Distinct().ToArray();
        var found = await db.Songs.CountAsync(song => distinctIds.Contains(song.Id), cancellationToken);
        if (found != distinctIds.Length)
            throw new ApiException(StatusCodes.Status400BadRequest, "song_not_found", "One or more selected songs do not exist.");
    }

    private static string ValidateName(string value)
    {
        var name = value?.Trim();
        if (string.IsNullOrWhiteSpace(name) || name.Length > 120)
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_playlist_name", "Playlist name is required and must be at most 120 characters.");
        return name;
    }

    private static string? TrimTo(string? value, int length)
    {
        var trimmed = value?.Trim();
        return string.IsNullOrEmpty(trimmed) ? null : trimmed[..Math.Min(trimmed.Length, length)];
    }
}
