using System.Reflection;
using System.Security.Cryptography;

static void Check(bool condition)
{
    if (!condition) throw new Exception("Unity conformance check failed.");
}

static void Reject<T>(Action action) where T : Exception
{
    try { action(); }
    catch (T) { return; }
    throw new Exception("Expected " + typeof(T).Name);
}

const string csv = "\ufeffID;English;Other\r\nstart;\"Start {p}\";Autre\r\nback;Back;Retour\r\n";
var table = new TranslationTable(csv);
Check(table.Replace(table.English.ToDictionary(k => k.Key, k => k.Value.Value)) == csv);
const string target = "Início; \"ação\" {p}\nVoltar";
var changed = table.Replace(new Dictionary<string, string> { ["start"] = target });
Check(new TranslationTable(changed).English["start"].Value == target);
Check(changed.EndsWith(";Autre\r\nback;Back;Retour\r\n", StringComparison.Ordinal));
Reject<FormatException>(() => new TranslationTable("ID;Other\nstart;Begin"));
Reject<FormatException>(() => new TranslationTable("ID;English\nstart;A\nstart;B"));
Reject<KeyNotFoundException>(() => table.Replace(new Dictionary<string, string> { ["missing"] = "invalid" }));
Console.WriteLine("Unity localization CSV passed");

var temp = Directory.CreateTempSubdirectory("bf-managed-");
try
{
    // Read the synthetic catalog compiled into this test assembly. No game binaries are needed.
    var input = Assembly.GetExecutingAssembly().Location;
    var original = SHA256.HashData(File.ReadAllBytes(input));
    var output = Path.Combine(temp.FullName, "changed.dll");
    const string rel = "Fixture_Data/Managed/Fixture.Localization.dll";
    List<Entry> Extract(string path)
    {
        List<Entry> entries = [];
        Check(!ManagedCatalog.Process(path, rel, null, [], entries));
        return entries;
    }
    var before = Extract(input);
    Check(before.Count == 2 && before.SequenceEqual(Extract(input)));
    var first = before.Single(x => x.Key == "menu");
    var key = (rel, first.Asset, first.Key);
    var patch = new Change(rel, first.Asset, first.Key, first.Source, "Início {p}");
    Reject<InvalidDataException>(() => ManagedCatalog.Process(input, rel, output,
        new() { [key] = patch with { Source = "Outdated" } }, []));
    Check(!File.Exists(output));
    Check(ManagedCatalog.Process(input, rel, output, new() { [key] = patch }, []));
    Check(Extract(output).SequenceEqual(before.Select(e => e == first ? e with { Source = patch.Target } : e)));
    Check(original.SequenceEqual(SHA256.HashData(File.ReadAllBytes(input))));
    Reject<InvalidDataException>(() => Extract(typeof(TranslationTable).Assembly.Location));
    Console.WriteLine("Unity managed catalog passed");
}
finally { temp.Delete(recursive: true); }

internal static class LocCatalog
{
    private static string R(string en, string b, string c, string d, string e, string f, string g, string h, string i, string j, string k) => en;
    private static string Same(string s) => s;
    internal static void Add(Dictionary<string, string> rows)
    {
        rows["menu"] = R("Start {p}", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k");
        rows["back"] = R("Back", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k");
        rows["shared"] = Same("FPS");
    }
}
