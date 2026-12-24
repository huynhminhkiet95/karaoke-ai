using Karaoke.Api.Infrastructure;

namespace Karaoke.Api.Services;

public sealed class LocalStorage(IConfiguration configuration)
{
    private const long MaxUploadBytes = 512L * 1024 * 1024;
    private readonly string root = Path.GetFullPath(
        configuration["Storage:RootDirectory"] ?? Path.Combine(AppContext.BaseDirectory, "App_Data"));

    public async Task<string> SaveAsync(string relativePath, Stream source, CancellationToken cancellationToken)
    {
        var path = Resolve(relativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        await using var destination = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true);
        var buffer = new byte[81920];
        long total = 0;
        while (true)
        {
            var read = await source.ReadAsync(buffer, cancellationToken);
            if (read == 0)
                break;
            total += read;
            if (total > MaxUploadBytes)
                throw new ApiException(StatusCodes.Status413PayloadTooLarge, "file_too_large", "Audio uploads are limited to 512 MiB.");
            await destination.WriteAsync(buffer.AsMemory(0, read), cancellationToken);
        }

        if (total == 0)
            throw new ApiException(StatusCodes.Status400BadRequest, "empty_file", "The uploaded audio file is empty.");

        return NormalizeKey(relativePath);
    }

    public string Resolve(string relativePath)
    {
        var key = NormalizeKey(relativePath);
        var fullPath = Path.GetFullPath(Path.Combine(root, key.Replace('/', Path.DirectorySeparatorChar)));
        var rootPrefix = root.EndsWith(Path.DirectorySeparatorChar) ? root : root + Path.DirectorySeparatorChar;
        if (!fullPath.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_file_path", "The requested file is not available.");
        return fullPath;
    }

    public void DeleteSongFiles(Guid songId)
    {
        DeleteDirectory($"songs/{songId:N}");
        DeleteDirectory($"uploads/{songId:N}");
    }

    private void DeleteDirectory(string key)
    {
        var directory = Resolve($"{key}/placeholder");
        directory = Path.GetDirectoryName(directory)!;
        if (Directory.Exists(directory))
            Directory.Delete(directory, recursive: true);
    }

    private static string NormalizeKey(string relativePath)
    {
        var key = relativePath.Replace('\\', '/').TrimStart('/');
        if (string.IsNullOrWhiteSpace(key) || Path.IsPathRooted(relativePath) ||
            key.Split('/').Any(segment => segment is "" or "." or ".."))
            throw new ApiException(StatusCodes.Status400BadRequest, "invalid_file_path", "The requested file is not available.");
        return key;
    }
}
