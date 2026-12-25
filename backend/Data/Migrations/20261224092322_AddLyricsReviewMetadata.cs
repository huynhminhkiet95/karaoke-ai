using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Karaoke.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddLyricsReviewMetadata : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "AlternativeSuggestions",
                table: "Lyrics",
                type: "nvarchar(max)",
                nullable: true);

            migrationBuilder.AddColumn<double>(
                name: "ConfidenceScore",
                table: "Lyrics",
                type: "float",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "CorrectedText",
                table: "Lyrics",
                type: "nvarchar(2000)",
                maxLength: 2000,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "CorrectionReason",
                table: "Lyrics",
                type: "nvarchar(1000)",
                maxLength: 1000,
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "NeedsReview",
                table: "Lyrics",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<string>(
                name: "OriginalText",
                table: "Lyrics",
                type: "nvarchar(2000)",
                maxLength: 2000,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "AlternativeSuggestions",
                table: "Lyrics");

            migrationBuilder.DropColumn(
                name: "ConfidenceScore",
                table: "Lyrics");

            migrationBuilder.DropColumn(
                name: "CorrectedText",
                table: "Lyrics");

            migrationBuilder.DropColumn(
                name: "CorrectionReason",
                table: "Lyrics");

            migrationBuilder.DropColumn(
                name: "NeedsReview",
                table: "Lyrics");

            migrationBuilder.DropColumn(
                name: "OriginalText",
                table: "Lyrics");
        }
    }
}
