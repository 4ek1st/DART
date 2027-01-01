using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows.Forms;
using ArtCatalog;

// The window opens while the library is still being read. Nothing may see an empty
// or partial library meanwhile, and a damaged one must still stop DART untouched.
internal static class StartupLibraryFixtureTests
{
    private static void Expect(bool value, string message) { if (!value) throw new Exception("Startup library: " + message); }

    internal static void Run()
    {
        var root = Path.Combine(Path.GetTempPath(), "DART-startup-" + Guid.NewGuid().ToString("N"));
        try
        {
            EarlyRequests(Path.Combine(root, "early"));
            DamagedLibrary(Path.Combine(root, "damaged"));
            Migration(Path.Combine(root, "migration"));
            SameAnswer(Path.Combine(root, "answer"));
            WindowWithoutLibrary(Path.Combine(root, "window"));
            Console.WriteLine("Startup library: early requests, damaged library, migration, identical answers and the window PASS");
        }
        finally { if (Directory.Exists(root)) Directory.Delete(root, true); }
    }

    private static JsonObject Work(int id, string source = "danbooru") => new()
    {
        ["source"] = source, ["id"] = id.ToString(), ["key"] = source + ":" + id, ["title"] = "Этюд «" + id + "» & <study>",
        ["tags"] = new JsonArray("forest", "topic_" + id % 7), ["futureMetadata"] = new JsonObject { ["likes"] = new JsonArray(id) }
    };
    private static string Library(string directory, IEnumerable<JsonObject> likes, IEnumerable<JsonObject> bookmarks)
    {
        Directory.CreateDirectory(directory);
        var file = Path.Combine(directory, "saved-works-v1.json");
        File.WriteAllText(file, new JsonObject { ["future"] = new JsonObject { ["bookmarks"] = new JsonArray(1, 2) }, ["schemaVersion"] = 1,
            ["likes"] = new JsonArray([.. likes]), ["bookmarks"] = new JsonArray([.. bookmarks]) }.ToJsonString());
        return file;
    }
    private static List<string> Files(string directory) => Directory.GetFiles(directory).Where(path => !path.EndsWith(".lock")).Order()
        .Select(path => Path.GetFileName(path) + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(path)))).ToList();
    private static bool Refused(Action action)
    {
        try { action(); return false; }
        catch (InvalidDataException) { return true; }
    }

    private static void EarlyRequests(string directory)
    {
        Library(directory, Enumerable.Range(0, 3000).Select(id => Work(id)), [Work(1)]);
        var store = new LocalStore(directory, deferLibrary: true);
        // Requests race with the background load in every order, including before it.
        var counts = Enumerable.Range(0, 12).Select(index => Task.Run(() => index == 4 ? OpenAndCount() : store.GetLikes().Count)).ToArray();
        Task.WaitAll(counts);
        Expect(counts.All(count => count.Result == 3000), "a request during the start saw an incomplete library");
        var revision = store.GetSavedWorksSnapshot("likes").Revision;
        store.OpenLibrary();
        Expect(store.GetSavedWorksSnapshot("likes").Revision == revision, "opening twice replaced the library");
        int OpenAndCount() { store.OpenLibrary(); return store.GetLikes().Count; }
    }

    private static void DamagedLibrary(string directory)
    {
        // One unusable record in the middle of a large list is found by every reader.
        var likes = Enumerable.Range(0, 2000).Select(id => Work(id)).ToArray(); likes[1111]["tags"] = "not a list";
        var file = Library(directory, likes, []);
        File.WriteAllText(file + ".bak", "{\"schemaVersion\":1,\"likes\":[]");
        var before = Files(directory);
        var store = StartupProblem.Open(directory, message => throw new Exception(message), deferLibrary: true)!;
        Expect(store.GetPrivacyPreferences() is not null, "the window needs its preferences before the library");
        var reports = new List<string>();
        Expect(!StartupProblem.LibraryAvailable(Task.Run(store.OpenLibrary), directory, reports.Add).GetAwaiter().GetResult() &&
            reports.Single().Contains("saved-works-v1.json.bak"), "a damaged library was not explained");
        var work = new CatalogItem { Source = "danbooru", Id = "1", Key = "danbooru:1" };
        Expect(Refused(() => store.GetLikes()) && Refused(() => store.GetSavedWorksJsonSnapshot("likes")) && Refused(() => store.EnsureLike(work)) &&
            Refused(() => store.ToggleBookmark(work)), "a damaged library was answered or replaced");
        Expect(Files(directory).SequenceEqual(before), "a damaged library must stay untouched");

        Library(Path.Combine(directory, "backup"), [Work(5)], []);
        File.Move(Path.Combine(directory, "backup", "saved-works-v1.json"), file + ".bak", overwrite: true);
        store = new LocalStore(directory, deferLibrary: true);
        Expect(StartupProblem.LibraryAvailable(Task.Run(store.OpenLibrary), directory, reports.Add).GetAwaiter().GetResult() && reports.Count == 1 &&
            store.GetLikes().Single().Id == "5", "a readable backup must start normally");
        Expect(Directory.GetFiles(directory, "saved-works-v1.json.corrupt-*").Length == 1, "the damaged file was not kept beside the restored one");
    }

    // Never visible to the person at this computer: off-screen, transparent, without focus or a taskbar button.
    private sealed class QuietForm : Form
    {
        internal QuietForm()
        {
            ShowInTaskbar = false; Opacity = 0; StartPosition = FormStartPosition.Manual; Location = new(-20000, -20000); Size = new(200, 100);
            // Like DART's own window, which first asks the page to save its session.
            FormClosing += (_, e) => e.Cancel = e.CloseReason == CloseReason.UserClosing && !AllowClose;
        }
        internal bool AllowClose;
        protected override bool ShowWithoutActivation => true;
        protected override CreateParams CreateParams { get { var parameters = base.CreateParams; parameters.ExStyle |= 0x08000080; return parameters; } }
    }

    private static void WindowWithoutLibrary(string directory)
    {
        var file = Library(directory, [Work(1)], []);
        foreach (var damaged in new[] { false, true })
        {
            if (damaged) File.WriteAllText(file, "{");
            var store = new LocalStore(directory, deferLibrary: true);
            var reports = new List<string>(); bool? visible = null, ended = false; Exception? failure = null;
            var thread = new Thread(() =>
            {
                try
                {
                    using var window = new QuietForm();
                    StartupProblem.StopWithoutLibrary(window, Task.Run(() => { Thread.Sleep(80); store.OpenLibrary(); }), directory,
                        message => { visible = window.Visible; reports.Add(message); });
                    using var timer = new System.Windows.Forms.Timer { Interval = 600 };
                    timer.Tick += (_, _) => { ended = true; window.AllowClose = true; window.Close(); };
                    window.Shown += (_, _) => timer.Start();
                    Application.Run(window);
                }
                catch (Exception error) { failure = error; }
            });
            thread.SetApartmentState(ApartmentState.STA); thread.Start();
            Expect(thread.Join(TimeSpan.FromSeconds(20)), "the window never ended");
            if (failure is not null) throw failure;
            Expect(damaged ? ended == false && reports.Count == 1 && visible == false : ended == true && reports.Count == 0,
                damaged ? "a window without its library stayed open" : "a window with its library was closed");
        }
    }

    private static void Migration(string directory)
    {
        Directory.CreateDirectory(directory);
        File.WriteAllText(Path.Combine(directory, "bookmarks.json"), new JsonArray(Work(7), Work(8)).ToJsonString());
        var store = new LocalStore(directory, deferLibrary: true);
        Expect(!File.Exists(Path.Combine(directory, "saved-works-v1.json")), "the library was opened before it was asked for");
        Expect(store.GetLikes().Select(item => item.Id).SequenceEqual(["7", "8"]), "an early request skipped the migration");
        store.OpenLibrary();
        Expect(store.GetLikes().Count == 2 && Directory.GetFiles(Path.Combine(directory, "migration-backups")).Length == 1, "the migration ran twice");
        var fresh = new LocalStore(Path.Combine(directory, "fresh"), deferLibrary: true);
        fresh.OpenLibrary();
        Expect(fresh.GetLikes().Count == 0, "a new profile must start empty");
    }

    private static void SameAnswer(string directory)
    {
        var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        // Whole runs of records from a removed source leave no gaps in the list.
        foreach (var likes in new[] { [], [Work(1)], [Work(1, "removed-source")],
            Enumerable.Range(0, 2600).Select(id => Work(id, id is >= 300 and < 1400 || id == 2599 ? "removed-source" : "danbooru")).ToArray() })
        {
            Library(directory, likes, [Work(2)]);
            var store = new LocalStore(directory);
            foreach (var collection in new[] { "likes", "bookmarks" })
            {
                var actual = Encoding.UTF8.GetString(store.GetSavedWorksJsonSnapshot(collection).Json.Span);
                var expected = JsonSerializer.Serialize(store.GetSavedWorksSnapshot(collection).Items, json);
                Expect(actual == expected, $"the answer with {likes.Length} saved works changed");
            }
            var added = new CatalogItem { Source = "danbooru", Id = "9999", Key = "danbooru:9999", Title = "New" };
            store.EnsureLike(added);
            Expect(JsonSerializer.Deserialize<List<CatalogItem>>(store.GetSavedWorksJsonSnapshot("likes").Json.Span, json)![0].Key == added.Key &&
                new LocalStore(directory).GetLikes().Count == store.GetLikes().Count, "a like after the start was not stored");
            Expect(JsonNode.Parse(File.ReadAllText(Path.Combine(directory, "saved-works-v1.json")))!["likes"]!.AsArray()
                .Skip(1).Zip(likes).All(pair => JsonNode.DeepEquals(pair.First, pair.Second)), "stored records lost their unknown fields");
        }
    }
}
