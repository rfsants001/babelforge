using System.Text.Json;
using AssetsTools.NET;
using AssetsTools.NET.Extra;

var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);
try
{
    if (args is ["--version"])
    {
        Console.WriteLine("0.1.0");
        return 0;
    }
    var request = JsonSerializer.Deserialize<Request>(Console.OpenStandardInput(), json)
        ?? throw new InvalidDataException("Missing request.");
    if (request.Method is not ("extract" or "apply")) throw new InvalidDataException("Unsupported operation.");

    var root = Path.GetFullPath(request.Root);
    var output = request.Method == "apply" ? Path.GetFullPath(request.Output ?? throw new InvalidDataException("Missing output.")) : null;
    if (output is not null)
    {
        var fromGame = Path.GetRelativePath(root, output);
        if (fromGame == ".." || !fromGame.StartsWith(".." + Path.DirectorySeparatorChar) && !Path.IsPathRooted(fromGame))
            throw new InvalidDataException("Output must be outside the game directory.");
        SafeDirectory(output);
    }
    SafeDirectory(root);
    var originals = request.Originals is null ? null : new Dictionary<string, string?>(request.Originals, StringComparer.OrdinalIgnoreCase);
    var requested = (request.Changes ?? []).ToDictionary(c => (c.File, c.Asset, c.Key));
    var results = new List<Entry>();
    var changedFiles = new List<string>();
    var detectedFormats = new SortedSet<string>(StringComparer.Ordinal);
    foreach (var directory in new DirectoryInfo(root).EnumerateDirectories("*", SafeOptions()).OrderBy(d => d.Name, StringComparer.Ordinal))
    {
        if (!directory.Name.EndsWith("_Data", StringComparison.OrdinalIgnoreCase)) continue;
        var managed = directory.EnumerateDirectories("Managed", SafeOptions()).SingleOrDefault();
        if (request.Method == "extract" && managed?.EnumerateFiles("Assembly-CSharp.dll", SafeOptions()).SingleOrDefault() is { } core
            && ManagedCatalog.DetectI2(core.FullName))
            detectedFormats.Add("unity-i2");
        var catalog = managed?.EnumerateFiles(ManagedCatalog.FileName, SafeOptions()).SingleOrDefault();
        if (catalog is not null)
        {
            var relative = directory.Name + "/" + managed!.Name + "/" + catalog.Name;
            var target = output is null ? null : PrepareFile(output, directory.Name, managed!.Name, catalog.Name);
            var original = OriginalInput(originals, root, relative, catalog.FullName);
            if (original is not null && ManagedCatalog.Process(original, relative, target, requested, results)) changedFiles.Add(relative);
            // This game stores its language catalog in a managed assembly; do not rewrite unrelated TextAssets.
            continue;
        }
        foreach (var input in directory.EnumerateFiles("*.assets", SafeOptions()).OrderBy(f => f.Name, StringComparer.Ordinal))
        {
            var relative = directory.Name + "/" + input.Name;
            var original = OriginalInput(originals, root, relative, input.FullName);
            if (original is null || new FileInfo(original).Length > int.MaxValue) continue;
            var manager = new AssetsManager();
            try
            {
                var instance = manager.LoadAssetsFile(original, false);
                var assets = instance.file.GetAssetsOfType(AssetClassID.TextAsset);
                if (assets.Count == 0) continue;
                var changed = false;
                foreach (var asset in assets)
                {
                    var textAsset = TextAsset.ReadTable(instance.file, asset);
                    if (textAsset is null) continue;
                    var table = new TranslationTable(textAsset.Content);
                    var targets = new Dictionary<string, string>(StringComparer.Ordinal);
                    var id = asset.PathId.ToString(System.Globalization.CultureInfo.InvariantCulture);
                    foreach (var (key, cell) in table.English)
                    {
                        if (!cell.Value.Any(char.IsLetter)) continue;
                        results.Add(new(relative, id, key, cell.Value));
                        if (requested.Remove((relative, id, key), out var change))
                        {
                            if (!string.Equals(change.Source, cell.Value, StringComparison.Ordinal))
                                throw new InvalidDataException("Unity source string changed.");
                            targets.Add(key, change.Target);
                        }
                    }
                    if (targets.Count == 0) continue;
                    asset.SetNewData(textAsset.Encode(table.Replace(targets)));
                    changed = true;
                }
                if (!changed) continue;
                var target = PrepareFile(output!, directory.Name, input.Name);
                using var stream = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                using var writer = new AssetsFileWriter(stream);
                instance.file.Write(writer);
                changedFiles.Add(relative);
            }
            finally
            {
                manager.UnloadAll();
            }
        }
    }
    if (requested.Count != 0) throw new InvalidDataException("Requested Unity localization entries were not found.");
    Console.WriteLine(JsonSerializer.Serialize(new { entries = results, files = changedFiles, detectedFormats }, json));
    return 0;
}
catch (Exception e)
{
    Console.Error.WriteLine(e.Message);
    return 1;
}

static string? OriginalInput(Dictionary<string, string?>? originals, string root, string relative, string current)
{
    if (originals is null || !originals.TryGetValue(relative, out var path)) return current;
    if (path is null) return null; // this file was added by the installed patch
    var full = Path.GetFullPath(path);
    var backups = Path.Combine(root, ".babelforge", "backup");
    var parts = Path.GetRelativePath(backups, full).Split(Path.DirectorySeparatorChar);
    if (parts.Length != 3 || !System.Text.RegularExpressions.Regex.IsMatch(parts[0], "^[0-9A-HJKMNP-TV-Z]{26}$")
        || parts[1] != "files" || !System.Text.RegularExpressions.Regex.IsMatch(parts[2], "^[0-9]+$"))
        throw new InvalidDataException("Unity original input is not a Babelforge backup.");
    SafeDirectory(Path.GetDirectoryName(full)!);
    var attributes = File.GetAttributes(full);
    if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
        throw new InvalidDataException("Unity original input is not a regular file.");
    return full;
}

static EnumerationOptions SafeOptions() => new() { AttributesToSkip = FileAttributes.ReparsePoint, IgnoreInaccessible = false };

static string PrepareFile(string output, params string[] components)
{
    var target = Path.Combine(output, Path.Combine(components));
    var parent = Path.GetDirectoryName(target)!;
    SafeDirectory(parent);
    Directory.CreateDirectory(parent);
    SafeDirectory(parent);
    return target;
}

static void SafeDirectory(string path)
{
    for (DirectoryInfo? dir = new(path); dir is not null; dir = dir.Parent)
        if (dir.Exists && (dir.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Symbolic links are unsupported in Unity asset paths.");
}

internal sealed record Request(string Method, string Root, string? Output, Change[]? Changes, Dictionary<string, string?>? Originals);
internal sealed record Change(string File, string Asset, string Key, string Source, string Target);
internal sealed record Entry(string File, string Asset, string Key, string Source);
