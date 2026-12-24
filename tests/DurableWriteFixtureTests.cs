using System.Runtime.InteropServices;
using System.Text;
using ArtCatalog;
using Microsoft.Win32.SafeHandles;

// A power cut soon after a like must not be able to damage both copies: the new
// file is flushed first, and the backup is the previous file itself, not a copy.
internal static class DurableWriteFixtureTests
{
    [StructLayout(LayoutKind.Sequential)]
    private struct FileInformation
    {
        public uint Attributes; public long Created, Accessed, Written;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation information);

    private static void Expect(bool value, string message) { if (!value) throw new Exception("Durable writes: " + message); }
    private static (uint, uint) Identity(string path)
    {
        using var file = File.OpenHandle(path);
        Expect(GetFileInformationByHandle(file, out var information), "the file identity is unavailable");
        return (information.IndexHigh, information.IndexLow);
    }
    private static CatalogItem Work(int id) => new()
    {
        Key = "danbooru:" + id, Source = "danbooru", Id = id.ToString(), Title = "Neutral study",
        Thumbnail = "https://cdn.donmai.us/preview/study.jpg", Images = ["https://cdn.donmai.us/study.jpg"], Rating = "g"
    };

    internal static void Run()
    {
        var root = Path.Combine(Path.GetTempPath(), "DART-durable-" + Guid.NewGuid().ToString("N"));
        try
        {
            Rotation(Path.Combine(root, "rotation"));
            RefusedReplacement(Path.Combine(root, "refused"));
            InterruptedReplacement(Path.Combine(root, "interrupted"));
            UnreadableLibrary(Path.Combine(root, "unreadable"));
            Console.WriteLine("Durable writes: rotated backups, refused and interrupted replacement, explained unreadable library PASS");
        }
        finally { if (Directory.Exists(root)) Directory.Delete(root, true); }
    }

    private static void Rotation(string directory)
    {
        var store = new LocalStore(directory);
        var id = 1;
        foreach (var (name, change) in new (string, Action)[]
        {
            ("saved-works-v1.json", () => store.ToggleLike(Work(id++))),
            ("viewed-identities.json", () => store.AddViewedTokens(["key:danbooru:" + id++])),
            ("favorite-tags.json", () => store.SetFavoriteTag("neutral_" + id++, true))
        })
        {
            var path = Path.Combine(directory, name);
            change();
            var previous = (Identity(path), File.ReadAllText(path));
            change();
            Expect((Identity(path + ".bak"), File.ReadAllText(path + ".bak")) == previous,
                name + " must keep the previous durable file as its backup instead of writing a second copy");
            Expect(Identity(path) != previous.Item1 && !Directory.EnumerateFiles(directory, name + ".*tmp*").Any(),
                name + " must publish the new file and leave no staging files");
        }
    }

    private static void RefusedReplacement(string directory)
    {
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, "neutral.json"); var temporary = path + ".new";
        foreach (var gone in new[] { false, true })
        {
            File.WriteAllText(path, "previous"); File.WriteAllText(path + ".bak", "oldest"); File.WriteAllText(temporary, "next");
            DurableFile.Replace(temporary, path, (_, _, backup) =>
            {
                // Windows can stop between its two renames, or refuse the call on synced folders.
                if (gone) File.Move(path, backup, overwrite: true);
                throw new IOException("refused");
            });
            Expect(File.ReadAllText(path) == "next" && File.ReadAllText(path + ".bak") == "previous" &&
                Directory.GetFiles(directory).Length == 2, "a refused replacement must still save both versions");
        }
        File.WriteAllText(temporary, "failed");
        using (new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            try { DurableFile.Replace(temporary, path); Expect(false, "a locked file accepted a replacement"); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        Expect(File.ReadAllText(path) == "next", "a failed replacement must keep the current file");
    }

    private static void UnreadableLibrary(string directory)
    {
        var library = Path.Combine(directory, "saved-works-v1.json");
        var store = new LocalStore(directory);
        store.ToggleLike(Work(1)); store.ToggleLike(Work(2)); store.SetFavoriteTag("neutral", true);
        var reports = new List<string>();
        File.WriteAllBytes(library, new byte[File.ReadAllBytes(library).Length]);
        Expect(StartupProblem.Open(directory, reports.Add)?.GetLikes().Count == 1 && reports.Count == 0, "a readable backup must start normally");

        File.WriteAllBytes(library, new byte[500]); File.WriteAllBytes(library + ".bak", new byte[400]);
        var before = Snapshot();
        foreach (var (language, phrase) in new[] { ("en", "did not start"), ("ru", "не запущена"), ("de", "nicht gestartet") })
        {
            File.WriteAllText(Path.Combine(directory, "content-preferences.json"), $"{{\"language\":\"{language}\"}}");
            Expect(StartupProblem.Open(directory, reports.Add) is null, "DART must not continue without the library");
            Expect(reports[^1].Contains(phrase) && reports[^1].Contains(directory) && reports[^1].Contains("saved-works-v1.json.bak"),
                "the explanation must name the damaged files in " + language);
        }
        Expect(reports.Count == 3 && Snapshot().SequenceEqual(before), "a refused start must leave every library file untouched");

        // A profile that cannot be opened at all is explained too.
        var blocked = Path.Combine(directory, "blocked"); File.WriteAllText(blocked, "a file, not a folder");
        Expect(StartupProblem.Open(blocked, reports.Add) is null && reports[^1].Contains(blocked), "an unavailable profile was not explained");

        List<string> Snapshot() => Directory.GetFiles(directory).Where(path => !path.EndsWith("content-preferences.json") && !path.EndsWith(".lock"))
            .Order().Select(path => Path.GetFileName(path) + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(path)))).ToList();
    }

    private static void InterruptedReplacement(string directory)
    {
        var store = new LocalStore(directory);
        store.ToggleFollow(new() { Source = "danbooru", ArtistId = "neutral_artist", Name = "Neutral Artist" });
        store.AddViewedTokens(["key:danbooru:1"]); store.SetFavoriteTag("neutral", true); store.UpdateClientStateJson("{\"future\":1}");
        store.ToggleFollow(new() { Source = "danbooru", ArtistId = "second_artist", Name = "Second Artist" });
        store.AddViewedTokens(["key:danbooru:2"]); store.SetFavoriteTag("second", true); store.UpdateClientStateJson("{\"future\":2}");
        foreach (var name in new[] { "follows.json", "viewed-identities.json", "favorite-tags.json", "client-state-v4.json" })
        {
            // DART was killed after the old file became the backup and before the new one took its name.
            var path = Path.Combine(directory, name);
            File.Move(path, path + "." + Guid.NewGuid().ToString("N") + ".tmp");
        }
        var reopened = new LocalStore(directory);
        Expect(reopened.GetFollows().Single().ArtistId == "neutral_artist" && reopened.GetViewedTokens().SequenceEqual(["key:danbooru:1"]) &&
            reopened.GetFavoriteTags().SequenceEqual(["neutral"]) && reopened.GetClientStateJson() == "{\"future\":1}",
            "an interrupted replacement must reopen the previous version instead of an empty list");
        // Without an interrupted write a missing file is the user's own reset.
        File.Delete(Path.Combine(directory, "favorite-tags.json"));
        foreach (var temporary in Directory.GetFiles(directory, "favorite-tags.json.*.tmp")) File.Delete(temporary);
        Expect(new LocalStore(directory).GetFavoriteTags().Count == 0, "a deliberately removed file came back");
    }
}
