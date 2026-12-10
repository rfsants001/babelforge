using System.Buffers.Binary;
using System.Text;
using AssetsTools.NET;

internal sealed class TextAsset
{
    private const int MaxSize = 16 * 1024 * 1024;
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private readonly byte[] prefix;

    private TextAsset(byte[] prefix, string content)
    {
        this.prefix = prefix;
        Content = content;
    }

    public string Content { get; }

    // TextAsset is a built-in Unity type. Handle the exact two-field layout used
    // by the supported Unity 6 table and fail closed if additional data exists.
    public static TextAsset? ReadTable(AssetsFile file, AssetFileInfo asset)
    {
        var reader = file.Reader;
        reader.Position = asset.GetAbsoluteByteOffset(file);
        if (asset.ByteSize < 4) throw new InvalidDataException("Truncated Unity TextAsset.");
        var nameLength = reader.ReadInt32();
        var nameStart = reader.Position;
        if (nameLength < 0 || nameLength > asset.ByteSize - 4) throw new InvalidDataException("Invalid Unity TextAsset name.");
        if (nameLength != 9 || Utf8.GetString(reader.ReadBytes(nameLength)) != "Translate") return null;
        if (file.Header.Endianness || asset.ByteSize > MaxSize || !file.Metadata.UnityVersion.StartsWith("6000.", StringComparison.Ordinal))
            throw new InvalidDataException("Unsupported Unity Translate TextAsset layout.");
        var contentOffset = 4 + (int)Align(nameLength);
        var start = nameStart - 4;
        reader.Position = start;
        var prefix = reader.ReadBytes(contentOffset);
        var length = reader.ReadInt32();
        if (length < 0 || contentOffset + 4L + Align(length) != asset.ByteSize)
            throw new InvalidDataException("Unexpected Unity TextAsset payload size.");
        var bytes = reader.ReadBytes(length);
        if (bytes.Length != length) throw new InvalidDataException("Truncated Unity TextAsset payload.");
        return new(prefix, Utf8.GetString(bytes));
    }

    public byte[] Encode(string text)
    {
        var bytes = Utf8.GetBytes(text);
        if (bytes.Length > MaxSize - prefix.Length - 7) throw new InvalidDataException("Unity localization payload exceeds supported size.");
        var result = new byte[prefix.Length + 4 + (int)Align(bytes.Length)];
        prefix.CopyTo(result, 0);
        BinaryPrimitives.WriteInt32LittleEndian(result.AsSpan(prefix.Length, 4), bytes.Length);
        bytes.CopyTo(result, prefix.Length + 4);
        return result;
    }

    private static long Align(long length) => (length + 3) & ~3L;
}
