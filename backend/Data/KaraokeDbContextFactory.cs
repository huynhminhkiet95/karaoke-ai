using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Karaoke.Api.Data;

public sealed class KaraokeDbContextFactory : IDesignTimeDbContextFactory<KaraokeDbContext>
{
    public KaraokeDbContext CreateDbContext(string[] args)
    {
        var connectionString = Environment.GetEnvironmentVariable("ConnectionStrings__Karaoke")
            ?? "Server=localhost;Database=Karaoke;Integrated Security=True;Encrypt=True;TrustServerCertificate=True";
        var options = new DbContextOptionsBuilder<KaraokeDbContext>()
            .UseSqlServer(connectionString)
            .Options;
        return new KaraokeDbContext(options);
    }
}
