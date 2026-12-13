using Mono.Cecil;
using Mono.Cecil.Cil;

internal static class ManagedCatalog
{
    public const string FileName = "DinoMuseum.Localization.dll";
    private const string CatalogId = "LocCatalog";

    public static bool DetectI2(string input)
    {
        try
        {
            using var assembly = AssemblyDefinition.ReadAssembly(input);
            return assembly.MainModule.Types.Any(type => type.FullName is "I2.Loc.LanguageSource" or "I2.Loc.LanguageSourceAsset")
                && assembly.MainModule.Types.Any(type => type.FullName == "I2.Loc.TermData");
        }
        catch (BadImageFormatException)
        {
            return false;
        }
    }

    public static bool Process(
        string input, string relative, string? output,
        Dictionary<(string, string, string), Change> changes, List<Entry> entries)
    {
        using var assembly = AssemblyDefinition.ReadAssembly(input, new ReaderParameters { InMemory = true });
        if (assembly.Name.HasPublicKey || assembly.MainModule.Attributes.HasFlag(ModuleAttributes.StrongNameSigned))
            throw new InvalidDataException("Signed localization assemblies are unsupported.");

        var catalog = assembly.MainModule.Types.SingleOrDefault(type => type.Name == CatalogId)
            ?? throw new InvalidDataException("Unsupported Unity managed localization catalog.");
        var methods = catalog.Methods.Where(method => method.HasBody && method.Name.StartsWith("Add", StringComparison.Ordinal));
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var changed = false;
        foreach (var method in methods)
        foreach (var instruction in method.Body.Instructions)
        {
            if (instruction.OpCode != OpCodes.Call || instruction.Operand is not MethodReference call ||
                call.DeclaringType.FullName != catalog.FullName || call.Name is not ("R" or "Same")) continue;

            var expected = call.Name == "R" ? 11 : 1;
            if (call.HasThis || call.Parameters.Count != expected ||
                call.Parameters.Any(p => p.ParameterType.MetadataType != MetadataType.String) ||
                call.Parameters[0].Name != (call.Name == "R" ? "en" : "s"))
                throw new InvalidDataException("Unsupported Unity catalog language order.");

            var arguments = new Instruction[expected + 1];
            var current = instruction.Previous;
            for (var i = arguments.Length - 1; i >= 0; i--)
            {
                if (current?.OpCode != OpCodes.Ldstr || current.Operand is not string)
                    throw new InvalidDataException("Unsupported Unity catalog expression.");
                arguments[i] = current;
                current = current.Previous;
            }
            if (current?.OpCode != OpCodes.Ldarg_0 || instruction.Next?.OpCode != OpCodes.Callvirt ||
                instruction.Next.Operand is not MethodReference setter || setter.Name != "set_Item")
                throw new InvalidDataException("Unsupported Unity catalog assignment.");

            var key = (string)arguments[0].Operand;
            if (!seen.Add(key)) throw new InvalidDataException("Duplicate Unity catalog key.");
            // Same() is intentionally shared by all languages. Only the English slot of R() is edited.
            if (call.Name == "Same") continue;
            var english = arguments[1];
            var source = (string)english.Operand;
            if (!source.Any(char.IsLetter)) continue;
            entries.Add(new(relative, CatalogId, key, source));
            if (!changes.Remove((relative, CatalogId, key), out var change)) continue;
            if (change.Source != source) throw new InvalidDataException("Unity source string changed.");
            english.Operand = change.Target;
            changed = true;
        }

        if (seen.Count == 0) throw new InvalidDataException("Empty Unity managed localization catalog.");
        if (!changed) return false;
        using var stream = new FileStream(output!, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        assembly.Write(stream);
        return true;
    }
}
