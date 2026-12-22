using System.Security.Cryptography;
using System.Text;

namespace FigmaUnityBridge;

internal static partial class Program
{
    private static Dictionary<string, string> WriteSprites(List<PrefabNode> nodes, string folder, out int uniqueCount)
    {
        // Scope reuse to this prefab. Another prefab owns its own .meta files.
        Dictionary<string, (string File, string Guid)> existing = new(StringComparer.Ordinal);
        int previousCount = 0;
        if (Directory.Exists(folder))
        {
            foreach (string file in Directory.EnumerateFiles(folder, "*.png").Order(StringComparer.Ordinal))
            {
                previousCount++;
                string? guid = ReadMetaGuid(file + ".meta");
                if (guid == null || !IsUnityGuid(guid)) continue;
                using var stream = File.OpenRead(file);
                existing.TryAdd(Convert.ToHexString(SHA256.HashData(stream)), (file, guid));
            }
        }

        Dictionary<string, string> byNode = new(StringComparer.Ordinal);
        Dictionary<string, string> byContent = new(StringComparer.Ordinal);
        List<(string Name, byte[] Bytes, string Guid, string? Previous)> sprites = [];
        bool changed = false;
        foreach (PrefabNode node in nodes)
        {
            if (!string.IsNullOrEmpty(node.SpriteSourceId))
            {
                if (!byNode.TryGetValue(node.SpriteSourceId, out string? source) || !string.IsNullOrEmpty(node.DataBase64))
                    throw new InvalidOperationException($"Invalid sprite reference on {node.Name} ({node.Id}).");
                byNode.Add(node.Id, source);
                continue;
            }

            if (string.IsNullOrWhiteSpace(node.DataBase64)) continue;
            byte[] bytes = Convert.FromBase64String(node.DataBase64);
            if (bytes.Length == 0) throw new InvalidOperationException($"Empty sprite on {node.Name} ({node.Id}).");
            string hash = Convert.ToHexString(SHA256.HashData(bytes));
            if (!byContent.TryGetValue(hash, out string? guid))
            {
                string name = (sprites.Count + 1).ToString("000") + "_" + SanitizeName(node.Name) + ".png";
                bool found = existing.TryGetValue(hash, out var prior);
                string? previous = found ? prior.File : null;
                guid = found ? prior.Guid : NewUnityGuid();
                byContent.Add(hash, guid);
                sprites.Add((name, bytes, guid, previous));
                changed |= previous == null || Path.GetFileName(previous) != name;
            }
            byNode.Add(node.Id, guid);
        }

        uniqueCount = sprites.Count;
        if (!changed && previousCount == uniqueCount && Directory.Exists(folder)) return byNode;

        // A trailing tilde keeps the temporary folder out of Unity imports.
        string staging = folder + "_tmp_" + NewUnityGuid() + "~";
        Directory.CreateDirectory(staging);
        try
        {
            foreach (var sprite in sprites)
            {
                string path = Path.Combine(staging, sprite.Name);
                File.WriteAllBytes(path, sprite.Bytes);
                if (sprite.Previous != null)
                    File.Copy(sprite.Previous + ".meta", path + ".meta");
                else
                    File.WriteAllText(path + ".meta", CreateSpriteMeta(sprite.Guid), Encoding.UTF8);
            }
            ReplaceDirectoryRecoverable(folder, staging);
        }
        finally
        {
            if (Directory.Exists(staging)) Directory.Delete(staging, recursive: true);
        }
        return byNode;
    }
}
