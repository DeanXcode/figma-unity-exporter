using System.Net;
using System.Text.Json;

namespace FigmaUnityBridge;

internal static partial class Program
{
    private const string ProjectHeader = "X-Unity-Project";

    // Keep a plugin's project scoped to its request. Two Figma windows may export concurrently.
    private static bool IsLocalPlugin(HttpListenerRequest request)
    {
        if (!request.IsLocal || request.Url?.IsLoopback != true) return false;
        string? origin = request.Headers["Origin"];
        return origin is null or "null" || (Uri.TryCreate(origin, UriKind.Absolute, out var uri)
            && uri.Scheme == "https" && (uri.Host == "figma.com" || uri.Host.EndsWith(".figma.com", StringComparison.OrdinalIgnoreCase)));
    }

    private static string ValidateProject(string? path)
    {
        path = path?.Trim().Trim('"').Replace('/', '\\');
        if (string.IsNullOrEmpty(path) || !Path.IsPathFullyQualified(path) || path.StartsWith(@"\\"))
            return string.Empty;

        try
        {
            string root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
            if (Directory.Exists(Path.Combine(root, "Assets")) &&
                (File.Exists(Path.Combine(root, "ProjectSettings", "ProjectVersion.txt")) ||
                 File.Exists(Path.Combine(root, "Packages", "manifest.json"))))
                return root;
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or NotSupportedException) { }
        return string.Empty;
    }

    private static List<string> DetectProjects()
    {
        List<string> projects = [];
        void Add(string? candidate)
        {
            string root = ValidateProject(candidate);
            if (root.Length > 0 && !projects.Contains(root, StringComparer.OrdinalIgnoreCase))
                projects.Add(root);
        }

        // Editor.log also covers projects launched outside Unity Hub.
        string editor = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Unity", "Editor");
        foreach (string name in new[] { "Editor.log", "Editor-prev.log" })
        {
            try
            {
                using var reader = new StreamReader(OpenShared(Path.Combine(editor, name)));
                for (int i = 0; i < 200 && reader.ReadLine() is string line; i++)
                {
                    if (line.Trim().Equals("-projectPath", StringComparison.OrdinalIgnoreCase))
                    {
                        Add(reader.ReadLine());
                        break;
                    }
                    const string marker = "Successfully changed project path to:";
                    if (line.StartsWith(marker, StringComparison.Ordinal))
                    {
                        Add(line[marker.Length..]);
                        break;
                    }
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        }

        string hub = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "UnityHub", "projects-v1.json");
        try
        {
            using var file = OpenShared(hub);
            using var json = JsonDocument.Parse(file);
            if (json.RootElement.ValueKind == JsonValueKind.Object &&
                json.RootElement.TryGetProperty("data", out var data) && data.ValueKind == JsonValueKind.Object)
            {
                foreach (var entry in data.EnumerateObject())
                {
                    if (entry.Value.ValueKind == JsonValueKind.Object &&
                        entry.Value.TryGetProperty("path", out var path) && path.ValueKind == JsonValueKind.String)
                        Add(path.GetString());
                    else
                        Add(entry.Name);
                }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException) { }

        Add(Directory.GetCurrentDirectory());
        return projects;
    }

    private static FileStream OpenShared(string path) =>
        new(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
}
