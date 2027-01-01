using System.Text.Json;
using System.Text.Json.Nodes;

namespace ArtCatalog;

// Explained natively: without a readable profile there is no page to show it.
// DART never continues with an empty library, which could replace the damaged one.
internal static class StartupProblem
{
    internal static LocalStore? Open(string? dataDirectory, Action<string> report, bool deferLibrary = false)
    {
        try { return new LocalStore(dataDirectory, deferLibrary); }
        catch (Exception error) when (IsProfileProblem(error))
        {
            report(Describe(error, dataDirectory));
            return null;
        }
    }

    // The window is open while a deferred library is read. False when DART must stop.
    internal static async Task<bool> LibraryAvailable(Task opening, string? dataDirectory, Action<string> report)
    {
        try { await opening; return true; }
        catch (Exception error) when (IsProfileProblem(error))
        {
            report(Describe(error, dataDirectory));
            return false;
        }
    }

    internal static void StopWithoutLibrary(Form window, Task opening, string? dataDirectory, Action<string> report) =>
        window.Shown += async (_, _) =>
        {
            // Hidden first: without the library this window has nothing true to show.
            if (!await LibraryAvailable(opening, dataDirectory, message => { window.Hide(); report(message); })) Application.Exit();
        };

    private static bool IsProfileProblem(Exception error) => error is IOException or InvalidDataException or UnauthorizedAccessException or
        InvalidOperationException or JsonException;

    // Null when DART must not start: another window has the profile, or the profile is unavailable.
    internal static SingleInstance? Acquire(string? dataDirectory, Action<string> report, TimeSpan? limit = null)
    {
        try { return SingleInstance.Acquire(LocalStore.ResolveDirectory(dataDirectory), limit ?? TimeSpan.FromSeconds(20)); }
        catch (TimeoutException)
        {
            report(Language(dataDirectory) switch
            {
                "ru" => "DART уже запущена с этим профилем, но не отвечает. Подождите немного или завершите DART в диспетчере задач, затем запустите её снова.",
                "de" => "DART läuft bereits mit diesem Profil, antwortet aber nicht. Warte kurz oder beende DART im Task-Manager und starte es dann erneut.",
                _ => "DART is already running with this profile but does not respond. Wait a moment or end DART in Task Manager, then start it again."
            });
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException)
        { report(Describe(error, dataDirectory)); }
        return null;
    }

    internal static string Language(string? dataDirectory)
    {
        try
        {
            var preferences = JsonNode.Parse(File.ReadAllText(Path.Combine(LocalStore.ResolveDirectory(dataDirectory), "content-preferences.json")));
            return preferences?["language"]?.GetValue<string>() is "ru" or "de" ? preferences["language"]!.GetValue<string>() : "en";
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException or JsonException or FormatException)
        { return "en"; }
    }

    private static string Describe(Exception error, string? dataDirectory)
    {
        var language = Language(dataDirectory);
        if (error is not InvalidDataException)
            return language switch
            {
                "ru" => "DART не удалось открыть ваш профиль, поэтому программа не запущена. Файлы профиля не изменены.",
                "de" => "DART konnte dein Profil nicht öffnen und wurde nicht gestartet. Die Profildateien wurden nicht verändert.",
                _ => "DART could not open your profile, so it did not start. Your profile files were not changed."
            } + "\n\n" + (dataDirectory is null ? "" : dataDirectory + "\n") + error.Message;
        var directory = LocalStore.ResolveDirectory(dataDirectory);
        var name = new[] { "saved-works-v1.json", "bookmarks-v4.json", "bookmarks.json" }.First(value => value == "bookmarks.json" ||
            File.Exists(Path.Combine(directory, value)) || File.Exists(Path.Combine(directory, value + ".bak")));
        var files = $"\n\n{directory}\n{name}\n{name}.bak\n\n";
        return language switch
        {
            "ru" => "DART не удалось прочитать ваши лайки и закладки, поэтому программа не запущена. Ничего не изменено и не удалено.\n\nПовреждены файл библиотеки и его резервная копия:" + files +
                $"Сохраните оба файла. Если есть более старая копия, например в папке transfer-backups там же, положите её под именем {name} и снова запустите DART.",
            "de" => "DART konnte deine Likes und Lesezeichen nicht lesen und wurde nicht gestartet. Es wurde nichts verändert oder gelöscht.\n\nDie Bibliotheksdatei und ihre Sicherungskopie sind beschädigt:" + files +
                $"Bewahre beide Dateien auf. Wenn es eine ältere Kopie gibt, zum Beispiel dort im Ordner transfer-backups, lege sie unter dem Namen {name} ab und starte DART erneut.",
            _ => "DART could not read your likes and bookmarks, so it did not start. Nothing was changed or deleted.\n\nThe library file and its backup are damaged:" + files +
                $"Keep both files. If you have an older copy, for example in the transfer-backups folder there, save it as {name} and start DART again."
        };
    }
}
