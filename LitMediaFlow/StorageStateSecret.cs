using System.IO.Compression;

namespace LitMediaFlow;

/// <summary>
/// Encodes a Playwright storage state as a GitHub Actions secret value.
/// GitHub caps a secret at 48 KB, and a raw state (cookies + LitMedia
/// localStorage) plus base64 overhead can exceed that, so the JSON is gzipped
/// before base64 encoding. The workflow scripts decode both gzip+base64 and
/// the legacy plain-base64 format.
/// </summary>
internal static class StorageStateSecret
{
    /// <summary>GitHub's hard limit for one Actions secret (encrypted value).</summary>
    public const int MaxSecretBytes = 48 * 1024;

    public static string Encode(byte[] raw)
    {
        using var output = new MemoryStream();
        using (var gzip = new GZipStream(output, CompressionLevel.SmallestSize, leaveOpen: true))
            gzip.Write(raw, 0, raw.Length);
        return Convert.ToBase64String(output.GetBuffer(), 0, (int)output.Length);
    }

    public static bool IsTooLarge(string value) =>
        System.Text.Encoding.UTF8.GetByteCount(value) > MaxSecretBytes;
}
