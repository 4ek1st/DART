using System.Text;
using ArtCatalog;

// Windows stops decrypting these files after a reinstall, a move to another
// account or a damaged write. The library next to them must stay reachable.
internal static class UnreadableCredentialsFixtureTests
{
    private static void Expect(bool value, string message) { if (!value) throw new Exception("Unreadable credentials: " + message); }
    private static readonly byte[][] Damaged = [[], new byte[64], Encoding.UTF8.GetBytes("neutral bytes, not a DPAPI record")];

    internal static void Run()
    {
        var root = Path.Combine(Path.GetTempPath(), "DART-unreadable-" + Guid.NewGuid().ToString("N"));
        try
        {
            for (var i = 0; i < Damaged.Length; i++)
            {
                Keys(Path.Combine(root, "keys-" + i), Damaged[i]);
                Session(Path.Combine(root, "session-" + i), Damaged[i]);
            }
            Console.WriteLine("Unreadable keys and sign-in: startup, backup recovery, untouched originals and re-entry PASS");
        }
        finally { if (Directory.Exists(root)) Directory.Delete(root, true); }
    }

    private static void Keys(string directory, byte[] damaged)
    {
        var file = Path.Combine(directory, "settings.bin");
        var store = new LocalStore(directory);
        store.UpdateSettings(new() { UserId = "1", ApiKey = "neutral-key" });
        store.UpdateSettings(new() { UserId = "1", ApiKey = "neutral-key", Rule34UserId = "2", Rule34ApiKey = "neutral-other" });
        File.WriteAllBytes(file, damaged);
        var recovered = new LocalStore(directory);
        Expect(recovered.GetGelbooruCredentials() == ("1", "neutral-key"), "a readable backup was ignored");
        Expect(!recovered.GetPublicSettings().KeysUnreadable, "recovered keys were reported as lost");

        File.WriteAllBytes(file + ".bak", damaged);
        var empty = new LocalStore(directory);
        Expect(empty.GetGelbooruCredentials() == ("", "") && empty.GetPublicSettings().KeysUnreadable, "lost keys were not reported");
        // Another Windows account may still open this file.
        Expect(File.ReadAllBytes(file).SequenceEqual(damaged), "reading replaced the original file");
        empty.UpdateSettings(new() { UserId = "3", ApiKey = "neutral-new" });
        Expect(!empty.GetPublicSettings().KeysUnreadable, "the warning stayed after the keys were entered again");
        Expect(new LocalStore(directory).GetGelbooruCredentials() == ("3", "neutral-new"), "new keys did not survive a restart");
    }

    private static void Session(string directory, byte[] damaged)
    {
        var file = Path.Combine(directory, "sankaku-session.bin");
        var store = new LocalStore(directory);
        store.SetSankakuSession(new("neutral-access", "neutral-refresh", "account"));
        File.WriteAllBytes(file, damaged);
        var settings = store.GetPublicSettings();
        Expect(!settings.HasSankakuSession && settings.SankakuUnreadable, "an unreadable sign-in was not reported");
        Expect(!store.SetSankakuSession(new("late"), "neutral-access"), "a late refresh replaced an unreadable sign-in");
        Expect(File.ReadAllBytes(file).SequenceEqual(damaged), "reading replaced the original sign-in");
        store.SetSankakuSession(new("neutral-second", "neutral-refresh", "account"));
        Expect(store.GetPublicSettings() is { HasSankakuSession: true, SankakuUnreadable: false }, "signing in again did not work");
        store.SetSankakuSession(new("neutral-third", "neutral-refresh", "account"));
        File.WriteAllBytes(file, damaged);
        Expect(store.GetSankakuSession().AccessToken == "neutral-second", "a readable sign-in backup was ignored");
    }
}
