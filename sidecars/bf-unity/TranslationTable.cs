using System.Text;

internal sealed record TableCell(int Start, int End, string Value);

internal sealed class TranslationTable
{
    private readonly string source;
    private readonly Dictionary<string, TableCell> english = new(StringComparer.Ordinal);
    public IReadOnlyDictionary<string, TableCell> English => english;

    public TranslationTable(string source)
    {
        this.source = source;
        using var rows = Parse(source).GetEnumerator();
        if (!rows.MoveNext()) throw new FormatException("Empty Unity table.");
        var header = rows.Current;
        if (header.Count < 2 || header[0].Value.TrimStart('\ufeff') != "ID" || header[1].Value != "English")
            throw new FormatException("Unsupported Unity localization table header.");
        while (rows.MoveNext())
        {
            var row = rows.Current;
            if (row.Count == 1 && row[0].Value.Length == 0) continue;
            if (row.Count != header.Count || string.IsNullOrWhiteSpace(row[0].Value) || !english.TryAdd(row[0].Value, row[1]))
                throw new FormatException("Invalid or duplicate Unity localization table row.");
        }
    }

    public string Replace(IReadOnlyDictionary<string, string> targets)
    {
        var output = new StringBuilder(source);
        foreach (var change in targets.Select(e => (Cell: english[e.Key], Target: e.Value)).OrderByDescending(e => e.Cell.Start))
        {
            output.Remove(change.Cell.Start, change.Cell.End - change.Cell.Start);
            var target = change.Target;
            if (target.IndexOfAny([';', '"', '\r', '\n']) >= 0 || source[change.Cell.Start] == '"')
                target = "\"" + target.Replace("\"", "\"\"") + "\"";
            output.Insert(change.Cell.Start, target);
        }
        return output.ToString();
    }

    private static IEnumerable<List<TableCell>> Parse(string text)
    {
        var position = 0;
        var row = new List<TableCell>();
        while (position < text.Length)
        {
            var start = position;
            string field;
            if (text[position] == '"')
            {
                position++;
                var value = new StringBuilder();
                var ended = false;
                while (position < text.Length)
                {
                    var c = text[position++];
                    if (c != '"') value.Append(c);
                    else if (position < text.Length && text[position] == '"')
                    {
                        value.Append('"');
                        position++;
                    }
                    else
                    {
                        ended = true;
                        break;
                    }
                }
                if (!ended || (position < text.Length && text[position] is not (';' or '\r' or '\n')))
                    throw new FormatException("Malformed quoted field in Unity localization table.");
                field = value.ToString();
            }
            else
            {
                while (position < text.Length && text[position] is not (';' or '\r' or '\n')) position++;
                field = text[start..position];
            }
            row.Add(new(start, position, field));
            if (position == text.Length) break;
            if (text[position++] == ';')
            {
                if (position == text.Length) row.Add(new(position, position, ""));
                continue;
            }
            if (text[position - 1] == '\r' && position < text.Length && text[position] == '\n') position++;
            yield return row;
            row = [];
        }
        if (row.Count > 0) yield return row;
    }
}
