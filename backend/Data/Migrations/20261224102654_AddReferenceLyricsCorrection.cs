using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Karaoke.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddReferenceLyricsCorrection : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "NeedsAlignment",
                table: "Lyrics",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.CreateTable(
                name: "LyricsVersions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    SongId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    VersionNumber = table.Column<int>(type: "int", nullable: false),
                    Content = table.Column<string>(type: "nvarchar(max)", nullable: false),
                    VersionType = table.Column<string>(type: "nvarchar(40)", maxLength: 40, nullable: false),
                    IsVerified = table.Column<bool>(type: "bit", nullable: false),
                    CreatedAt = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_LyricsVersions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_LyricsVersions_Songs_SongId",
                        column: x => x.SongId,
                        principalTable: "Songs",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "ReferenceLyrics",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    SongId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Content = table.Column<string>(type: "nvarchar(max)", maxLength: 100000, nullable: false),
                    SourceName = table.Column<string>(type: "nvarchar(200)", maxLength: 200, nullable: true),
                    CreatedAt = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ReferenceLyrics", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ReferenceLyrics_Songs_SongId",
                        column: x => x.SongId,
                        principalTable: "Songs",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "LyricsCorrectionSessions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    SongId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ReferenceLyricsId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    OriginalLyricsHash = table.Column<string>(type: "nvarchar(64)", maxLength: 64, nullable: false),
                    Status = table.Column<string>(type: "nvarchar(24)", maxLength: 24, nullable: false),
                    CreatedAt = table.Column<long>(type: "bigint", nullable: false),
                    CompletedAt = table.Column<long>(type: "bigint", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_LyricsCorrectionSessions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_LyricsCorrectionSessions_ReferenceLyrics_ReferenceLyricsId",
                        column: x => x.ReferenceLyricsId,
                        principalTable: "ReferenceLyrics",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_LyricsCorrectionSessions_Songs_SongId",
                        column: x => x.SongId,
                        principalTable: "Songs",
                        principalColumn: "Id");
                });

            migrationBuilder.CreateTable(
                name: "LyricsCorrectionItems",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    SessionId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Sequence = table.Column<int>(type: "int", nullable: false),
                    OriginalText = table.Column<string>(type: "nvarchar(max)", nullable: false),
                    ReferenceText = table.Column<string>(type: "nvarchar(max)", nullable: false),
                    SuggestedText = table.Column<string>(type: "nvarchar(max)", nullable: false),
                    ErrorType = table.Column<string>(type: "nvarchar(40)", maxLength: 40, nullable: false),
                    ConfidenceScore = table.Column<double>(type: "float", nullable: true),
                    Reason = table.Column<string>(type: "nvarchar(2000)", maxLength: 2000, nullable: false),
                    StartPosition = table.Column<int>(type: "int", nullable: false),
                    EndPosition = table.Column<int>(type: "int", nullable: false),
                    StartToken = table.Column<int>(type: "int", nullable: false),
                    OriginalTokenCount = table.Column<int>(type: "int", nullable: false),
                    Status = table.Column<string>(type: "nvarchar(24)", maxLength: 24, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_LyricsCorrectionItems", x => x.Id);
                    table.ForeignKey(
                        name: "FK_LyricsCorrectionItems_LyricsCorrectionSessions_SessionId",
                        column: x => x.SessionId,
                        principalTable: "LyricsCorrectionSessions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_LyricsCorrectionItems_SessionId_Sequence",
                table: "LyricsCorrectionItems",
                columns: new[] { "SessionId", "Sequence" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_LyricsCorrectionItems_SessionId_Status",
                table: "LyricsCorrectionItems",
                columns: new[] { "SessionId", "Status" });

            migrationBuilder.CreateIndex(
                name: "IX_LyricsCorrectionSessions_ReferenceLyricsId",
                table: "LyricsCorrectionSessions",
                column: "ReferenceLyricsId");

            migrationBuilder.CreateIndex(
                name: "IX_LyricsCorrectionSessions_SongId_CreatedAt",
                table: "LyricsCorrectionSessions",
                columns: new[] { "SongId", "CreatedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_LyricsVersions_SongId_VersionNumber",
                table: "LyricsVersions",
                columns: new[] { "SongId", "VersionNumber" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ReferenceLyrics_SongId_CreatedAt",
                table: "ReferenceLyrics",
                columns: new[] { "SongId", "CreatedAt" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "LyricsCorrectionItems");

            migrationBuilder.DropTable(
                name: "LyricsVersions");

            migrationBuilder.DropTable(
                name: "LyricsCorrectionSessions");

            migrationBuilder.DropTable(
                name: "ReferenceLyrics");

            migrationBuilder.DropColumn(
                name: "NeedsAlignment",
                table: "Lyrics");
        }
    }
}
