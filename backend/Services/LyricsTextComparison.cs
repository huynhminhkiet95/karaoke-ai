using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Karaoke.Api.Services;

public sealed record LyricsTextDifference(
    string OriginalText,
    string ReferenceText,
    string ErrorType,
    int StartPosition,
    int EndPosition,
    int StartToken,
    int OriginalTokenCount);

public sealed record LyricsTextComparisonResult(
    string OriginalText,
    string ReferenceText,
    IReadOnlyList<LyricsTextDifference> Differences);

public static partial class LyricsTextComparison
{
    private const int MaxTokens = 5_000;

    public static LyricsTextComparisonResult Compare(string originalText, string referenceText)
    {
        var original = Normalize(originalText);
        var reference = Normalize(referenceText);
        var originalTokens = Tokenize(original);
        var referenceTokens = Tokenize(reference);
        if (originalTokens.Count > MaxTokens || referenceTokens.Count > MaxTokens)
            throw new ArgumentException($"Lyrics comparison is limited to {MaxTokens} words per version.");

        var operations = Align(originalTokens, referenceTokens);
        var differences = new List<LyricsTextDifference>();
        var originalIndex = 0;
        var referenceIndex = 0;
        List<string>? changedOriginal = null;
        List<string>? changedReference = null;
        var differenceStartToken = 0;

        void FinishDifference()
        {
            if (changedOriginal is null || changedReference is null)
                return;

            var firstOriginalToken = differenceStartToken < originalTokens.Count
                ? originalTokens[differenceStartToken]
                : null;
            var lastOriginalToken = changedOriginal.Count > 0
                ? originalTokens[differenceStartToken + changedOriginal.Count - 1]
                : null;
            var startPosition = firstOriginalToken?.Start ?? original.Length;
            var endPosition = lastOriginalToken?.End ?? startPosition;
            var originalValue = string.Join(' ', changedOriginal);
            var referenceValue = string.Join(' ', changedReference);

            differences.Add(new LyricsTextDifference(
                originalValue,
                referenceValue,
                Classify(changedOriginal, changedReference),
                startPosition,
                endPosition,
                differenceStartToken,
                changedOriginal.Count));
            changedOriginal = null;
            changedReference = null;
        }

        foreach (var operation in operations)
        {
            if (operation == EditOperation.Equal)
            {
                FinishDifference();
                originalIndex++;
                referenceIndex++;
                continue;
            }

            if (changedOriginal is null)
            {
                changedOriginal = [];
                changedReference = [];
                differenceStartToken = originalIndex;
            }

            if (operation is EditOperation.Delete or EditOperation.Substitute)
                changedOriginal.Add(originalTokens[originalIndex++].Text);
            if (operation is EditOperation.Insert or EditOperation.Substitute)
                changedReference!.Add(referenceTokens[referenceIndex++].Text);
        }

        FinishDifference();
        return new LyricsTextComparisonResult(original, reference, differences);
    }

    private static string Normalize(string value) =>
        WhitespaceRegex().Replace(value.Normalize(NormalizationForm.FormC), " ").Trim();

    private static List<TextToken> Tokenize(string value) =>
        TokenRegex().Matches(value)
            .Select(match => new TextToken(match.Value, match.Index, match.Index + match.Length))
            .ToList();

    private static IReadOnlyList<EditOperation> Align(IReadOnlyList<TextToken> original, IReadOnlyList<TextToken> reference)
    {
        var rows = original.Count + 1;
        var columns = reference.Count + 1;
        var directions = new byte[rows, columns];
        var previous = new int[columns];
        var current = new int[columns];

        for (var column = 1; column < columns; column++)
        {
            previous[column] = column;
            directions[0, column] = (byte)EditOperation.Insert;
        }

        for (var row = 1; row < rows; row++)
        {
            current[0] = row;
            directions[row, 0] = (byte)EditOperation.Delete;
            for (var column = 1; column < columns; column++)
            {
                var equal = string.Equals(original[row - 1].Text, reference[column - 1].Text, StringComparison.OrdinalIgnoreCase);
                var diagonal = previous[column - 1] + (equal ? 0 : 1);
                var deletion = previous[column] + 1;
                var insertion = current[column - 1] + 1;
                var best = Math.Min(diagonal, Math.Min(deletion, insertion));
                current[column] = best;
                directions[row, column] = best == diagonal
                    ? (byte)(equal ? EditOperation.Equal : EditOperation.Substitute)
                    : best == deletion
                        ? (byte)EditOperation.Delete
                        : (byte)EditOperation.Insert;
            }

            (previous, current) = (current, previous);
        }

        var reversed = new List<EditOperation>(original.Count + reference.Count);
        var i = original.Count;
        var j = reference.Count;
        while (i > 0 || j > 0)
        {
            var operation = (EditOperation)directions[i, j];
            reversed.Add(operation);
            if (operation is EditOperation.Equal or EditOperation.Substitute)
            {
                i--;
                j--;
            }
            else if (operation == EditOperation.Delete)
            {
                i--;
            }
            else
            {
                j--;
            }
        }

        reversed.Reverse();
        return reversed;
    }

    private static string Classify(IReadOnlyList<string> original, IReadOnlyList<string> reference)
    {
        if (original.Count == 0)
            return "MissingWord";
        if (reference.Count == 0)
            return "ExtraWord";

        if (original.Count == reference.Count &&
            original.Zip(reference).All(pair =>
                string.Equals(RemoveVietnameseDiacritics(pair.First), RemoveVietnameseDiacritics(pair.Second), StringComparison.OrdinalIgnoreCase)))
            return "VietnameseDiacriticError";

        if (original.Count == 1 && reference.Count == 1 && LevenshteinDistance(original[0], reference[0]) <= 2)
            return "SpellingError";

        if (original.Count != reference.Count)
            return original.Count < reference.Count ? "MissingWord" : "ExtraWord";

        return "RecognitionError";
    }

    private static string RemoveVietnameseDiacritics(string value)
    {
        var decomposed = value.Normalize(NormalizationForm.FormD);
        var result = new StringBuilder(decomposed.Length);
        foreach (var character in decomposed)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(character) != UnicodeCategory.NonSpacingMark)
                result.Append(character is 'đ' or 'Đ' ? character == 'đ' ? 'd' : 'D' : character);
        }

        return result.ToString().Normalize(NormalizationForm.FormC);
    }

    private static int LevenshteinDistance(string left, string right)
    {
        var previous = Enumerable.Range(0, right.Length + 1).ToArray();
        var current = new int[right.Length + 1];
        for (var row = 1; row <= left.Length; row++)
        {
            current[0] = row;
            for (var column = 1; column <= right.Length; column++)
            {
                current[column] = Math.Min(
                    previous[column - 1] + (char.ToUpperInvariant(left[row - 1]) == char.ToUpperInvariant(right[column - 1]) ? 0 : 1),
                    Math.Min(previous[column] + 1, current[column - 1] + 1));
            }

            (previous, current) = (current, previous);
        }

        return previous[right.Length];
    }

    [GeneratedRegex(@"\s+", RegexOptions.CultureInvariant)]
    private static partial Regex WhitespaceRegex();

    [GeneratedRegex(@"\S+", RegexOptions.CultureInvariant)]
    private static partial Regex TokenRegex();

    private sealed record TextToken(string Text, int Start, int End);

    private enum EditOperation : byte
    {
        Equal,
        Substitute,
        Delete,
        Insert
    }
}
