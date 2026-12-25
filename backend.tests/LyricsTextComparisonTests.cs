using Karaoke.Api.Services;

namespace Karaoke.Api.Tests;

public sealed class LyricsTextComparisonTests
{
    [Fact]
    public void Compare_normalizes_unicode_composition_and_whitespace_without_changing_words()
    {
        var result = LyricsTextComparison.Compare("A\u0306nh   mãi\nbên nhau", "Ănh mãi bên nhau");

        Assert.Equal("Ănh mãi bên nhau", result.OriginalText);
        Assert.Empty(result.Differences);
    }

    [Fact]
    public void Compare_keeps_accents_and_classifies_tone_mark_changes()
    {
        var result = LyricsTextComparison.Compare("Anh mãi bên nhâu", "Anh mãi bên nhau");

        var difference = Assert.Single(result.Differences);
        Assert.Equal("nhâu", difference.OriginalText);
        Assert.Equal("nhau", difference.ReferenceText);
        Assert.Equal("VietnameseDiacriticError", difference.ErrorType);
        Assert.Equal(12, difference.StartPosition);
    }

    [Fact]
    public void Compare_detects_missing_and_extra_words()
    {
        var missing = Assert.Single(LyricsTextComparison.Compare("Anh mãi bên", "Anh mãi bên nhau").Differences);
        var extra = Assert.Single(LyricsTextComparison.Compare("Anh mãi bên nhau", "Anh mãi bên").Differences);

        Assert.Equal("MissingWord", missing.ErrorType);
        Assert.Equal("nhau", missing.ReferenceText);
        Assert.Equal("ExtraWord", extra.ErrorType);
        Assert.Equal("nhau", extra.OriginalText);
    }

    [Fact]
    public void Compare_preserves_punctuation_and_reports_reordered_words_as_differences()
    {
        var punctuation = Assert.Single(LyricsTextComparison.Compare("Anh đi!", "Anh đi.").Differences);
        var reordered = LyricsTextComparison.Compare("mãi bên nhau", "bên mãi nhau");

        Assert.Equal("đi!", punctuation.OriginalText);
        Assert.Equal("đi.", punctuation.ReferenceText);
        Assert.NotEmpty(reordered.Differences);
    }

    [Fact]
    public void Compare_rejects_unreasonably_large_inputs()
    {
        var input = string.Join(' ', Enumerable.Repeat("lời", 5_001));

        Assert.Throws<ArgumentException>(() => LyricsTextComparison.Compare(input, "lời"));
    }
}
