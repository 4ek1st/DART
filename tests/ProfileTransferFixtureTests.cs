using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using ArtCatalog;

internal static class ProfileTransferFixtureTests
{
    private static readonly Type Store = typeof(CatalogItem).Assembly.GetType("ArtCatalog.LocalStore")!;
    private static readonly Type Codec = typeof(CatalogItem).Assembly.GetType("ArtCatalog.ProfileTransfer")!;
    private static JsonObject Parse(string raw) => (JsonObject)Codec.GetMethod("Parse", BindingFlags.NonPublic | BindingFlags.Static)!.Invoke(null, [raw])!;
    private static object Open(string directory) => Activator.CreateInstance(Store, [directory])!;
    private static JsonObject Import(object store, JsonObject document, bool settings = false) => (JsonObject)Store.GetMethod("ImportProfileTransfer")!.Invoke(store, [document, settings])!;
    private static JsonObject Export(object store) => (JsonObject)Store.GetMethod("ExportProfileTransfer")!.Invoke(store, null)!;
    private static void Expect(bool condition, string message) { if (!condition) throw new Exception(message); }
    private static JsonObject Work(string source, string id, string? hash = null) => new()
    { ["key"] = source + ":" + id, ["source"] = source, ["id"] = id, ["title"] = "Neutral study",
      ["thumbnail"] = "https://cdn.donmai.us/preview/study.jpg", ["images"] = new JsonArray("https://cdn.donmai.us/study.jpg"),
      ["contentHash"] = hash ?? "", ["tags"] = new JsonArray("landscape"), ["rating"] = "g" };
    private static JsonObject Document() => new() { ["format"] = "dart-profile", ["version"] = 1,
        ["likes"] = new JsonArray(Work("danbooru", "100", new string('a', 32))),
        ["bookmarks"] = new JsonArray(Work("rule34", "200")), ["history"] = new JsonArray(Work("gelbooru", "300")),
        ["viewedIdentities"] = new JsonArray("key:gelbooru:300"),
        ["follows"] = new JsonArray(new JsonObject { ["role"] = "artist", ["source"] = "artist", ["artistId"] = "sample_artist", ["name"] = "Sample Artist" },
            new JsonObject { ["role"] = "uploader", ["source"] = "rule34", ["artistId"] = "123", ["name"] = "Uploader" }),
        ["favoriteTags"] = new JsonArray("landscape"), ["recommendationTags"] = new JsonObject { ["landscape"] = "priority" },
        ["preferences"] = new JsonObject { ["hideFurry"] = true, ["excludedTags"] = new JsonArray("sample_blocked"),
            ["curation"] = new JsonObject { ["enabled"] = true } },
        ["recommendationExposureGroups"] = new JsonArray(new JsonArray("danbooru:100", "sankaku:sample100")) };

    private static void DeviantArt(string directory)
    {
        const string token = "original:deviantart-art:900001", link = "https://www.deviantart.com/neutral-artist/art/Study-900001";
        var document = Document();
        foreach (var collection in new[] { "likes", "history" })
        {
            var work = document[collection]![0]!.AsObject(); work["originalUrl"] = link; work["identityKeys"] = new JsonArray(token);
            var member = Work("rule34", "900"); member["identityKeys"] = new JsonArray(token); work["groupMembers"] = new JsonArray(member);
        }
        document["viewedIdentities"]!.AsArray().Add(token);
        Directory.CreateDirectory(directory);
        var store = Open(directory); Import(store, document);
        Expect(((List<string>)Store.GetMethod("GetViewedTokens")!.Invoke(store, null)!).Contains(token), "A DeviantArt publication must stay viewed");
        // Released Android versions refuse the whole file over one unknown identity.
        var exported = Export(store);
        Expect(!exported.ToJsonString().Contains("deviantart-art", StringComparison.Ordinal), "Exports must stay readable by released Android versions");
        Expect(exported["likes"]![0]!["originalUrl"]!.GetValue<string>() == link && exported["likes"]![0]!["groupMembers"]!.AsArray().Count == 1,
            "The original link restores the identity after an import");
    }

    internal static void Run()
    {
        var root = Path.Combine(Path.GetTempPath(), "DART-transfer-fixture-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var store = Open(root); var first = Import(store, Document());
            Expect(first["added"]!["likes"]!.GetValue<int>() == 1 && first["added"]!["bookmarks"]!.GetValue<int>() == 1 &&
                first["added"]!["follows"]!.GetValue<int>() == 2 && first["backupCreated"]!.GetValue<bool>(), "Both collections, subscriptions and backup must be created");
            var exported = Export(store);
            Expect(exported["likes"]!.AsArray().Count == 1 && exported["bookmarks"]!.AsArray().Count == 1, "Likes and bookmarks stay separate");
            Expect(exported["follows"]![0]!["role"]!.GetValue<string>() == "artist" && exported["follows"]![1]!["role"]!.GetValue<string>() == "uploader", "Artist and uploader roles survive roundtrip");
            Expect(exported["viewedIdentities"]!.AsArray().Any(value => value!.GetValue<string>() == "key:gelbooru:300"), "Imported history remains permanently viewed");
            Expect(!exported["preferences"]!.AsObject().ContainsKey("hideFurry"), "Content settings are not applied by default");
            var snapshot = Snapshot(root);
            var repeat = Import(store, Document());
            Expect(!repeat["changed"]!.GetValue<bool>() && repeat["added"]!.AsObject().All(entry => entry.Value!.GetValue<int>() == 0), "Repeated import must be an exact no-op");
            Expect(Same(snapshot, Snapshot(root)), "Repeated imports must not rewrite profile files");
            DeviantArt(Path.Combine(root, "deviantart"));
            UnportableRecords(Path.Combine(root, "unportable"));
            MergedLimits(Path.Combine(root, "limits"));
            ActivityDuringImport(Path.Combine(root, "activity"));
            var alias = Document(); alias["likes"] = new JsonArray(Work("sankaku", "mirror100", new string('a', 32)));
            var duplicate = Import(store, alias);
            Expect(duplicate["added"]!["likes"]!.GetValue<int>() == 0 && Export(store)["likes"]!.AsArray().Count == 1 &&
                Export(store)["likes"]![0]!["memberKeys"]!.AsArray().Any(value => value!.GetValue<string>() == "sankaku:mirror100"), "Exact file copies merge new aliases without duplicating saved works");
            Expect(Export(store)["likes"]![0]!["images"]!.AsArray().Count == 1, "An exact mirrored image must not appear twice in the imported gallery");
            var variant = Document(); variant["likes"]![0]!["images"]!.AsArray().Add("https://cdn.donmai.us/study-variant.jpg");
            variant["likes"]![0]!["imageRecords"] = new JsonArray(new JsonObject { ["url"] = "https://cdn.donmai.us/study.jpg", ["hash"] = new string('a',32) },
                new JsonObject { ["url"] = "https://cdn.donmai.us/study-variant.jpg", ["hash"] = new string('b',32) });
            variant["likes"]![0]!["participants"] = new JsonArray(new JsonObject { ["tag"] = "sample_artist", ["name"] = "Sample Artist", ["role"] = "artist" });
            variant["likes"]![0]!["visualSamples"] = new JsonArray(new JsonObject { ["hash"] = "aaaaaaaaaaaaaaaa", ["perceptualHash"] = "bbbbbbbbbbbbbbbb", ["creator"] = "sample_artist", ["aspectRatio"] = 1.5 });
            variant["likes"]![0]!["groupingVersion"] = 2;
            Import(store, variant);
            Expect(Export(store)["likes"]![0]!["images"]!.AsArray().Count == 2 && !Import(store, variant)["changed"]!.GetValue<bool>(),
                "A genuine new variant merges into an already-liked group exactly once");
            Expect(Export(store)["likes"]![0]!["participants"]!.AsArray().Count == 1 && Export(store)["likes"]![0]!["visualSamples"]![0]!["perceptualHash"]!.GetValue<string>() == "bbbbbbbbbbbbbbbb" &&
                Export(store)["likes"]![0]!["groupingVersion"]!.GetValue<int>() == 2, "Attribution and current grouping evidence are retained when enriching a matching saved work");
            snapshot = Snapshot(root); var broken = Document(); broken["viewedIdentities"] = new JsonArray("key:retired:12");
            ExpectFailure(() => Import(store, broken)); Expect(Same(snapshot, Snapshot(root)), "Invalid input must not mutate any collection");
            broken = Document(); broken["version"] = 999; ExpectFailure(() => Parse(broken.ToJsonString()));
            broken = Document(); broken["likes"]![0]!["key"] = "rule34:100"; ExpectFailure(() => Parse(broken.ToJsonString()));
            var secret = Document(); var item = secret["likes"]![0]!.AsObject(); item["apiKey"] = "private-fixture-secret";
            item["images"] = new JsonArray("https://cdn.donmai.us/study.jpg?api_key=private-fixture-secret", "https://s.sankakucomplex.com/study.jpg?e=4102444800&m=private-fixture-secret");
            item["thumbnail"] = "https://cdn.donmai.us/study.jpg?token=private-fixture-secret";
            secret["settings"] = new JsonObject { ["apiKey"] = "private-fixture-secret" };
            secret["preferences"]!["language"] = "de"; secret["preferences"]!["secureCapture"] = true;
            var sanitized = Parse(secret.ToJsonString());
            Expect(!sanitized.ToJsonString().Contains("private-fixture-secret") && !sanitized["preferences"]!.AsObject().ContainsKey("language"), "Secrets, signed media URLs and device settings never enter the portable document");
            var preferencesPath = Path.Combine(root, "content-preferences.json");
            File.WriteAllText(preferencesPath, "{\"language\":\"de\",\"futureSetting\":true,\"excludedTags\":[\"local_filter\"]}");
            Import(store, Document(), true); var applied = JsonNode.Parse(File.ReadAllText(preferencesPath))!;
            Expect(applied["language"]!.GetValue<string>() == "de" && applied["futureSetting"]!.GetValue<bool>() && applied["hideFurry"]!.GetValue<bool>() && applied["excludedTags"]!.AsArray().Count == 2,
                "Opted-in settings apply while preserving device choices, unknown fields and existing filters");
            var failedRoot = Path.Combine(root, "failed"); Directory.CreateDirectory(failedRoot); var failed = Open(failedRoot);
            File.WriteAllText(Path.Combine(failedRoot, "content-preferences.json"), "{\"hideFurry\":false}");
            Directory.CreateDirectory(Path.Combine(failedRoot, "content-preferences.json.bak"));
            var failedBefore = Snapshot(failedRoot); ExpectFailure(() => Import(failed, Document(), true));
            Expect(Same(failedBefore, Snapshot(failedRoot)), "A later file-write failure must roll back earlier writes and preserve the library");
            var mobile = new JsonObject { ["format"] = "artcatalog-mobile", ["version"] = 2, ["likes"] = new JsonArray(Work("gelbooru", "456")), ["bookmarks"] = new JsonArray(),
                ["follows"] = new JsonArray(new JsonObject { ["key"] = "artist:sample_artist", ["tag"] = "sample_artist", ["name"] = "Sample" }) };
            Expect(Parse(mobile.ToJsonString())["follows"]![0]!["role"]!.GetValue<string>() == "artist", "Legacy Android artist follows import with the correct role");
            Expect(Parse(new JsonArray(Work("danbooru", "999")).ToJsonString())["bookmarks"]!.AsArray().Count == 1, "Legacy bookmark arrays remain importable");
            var manyRoot = Path.Combine(root, "many"); var manyStore = Open(manyRoot); var many = Document();
            many["history"] = new JsonArray(Enumerable.Range(1000, 75).Select(id => (JsonNode)Work("danbooru", id.ToString())).ToArray());
            Import(manyStore, many); var manyExport = Export(manyStore);
            Expect(manyExport["history"]!.AsArray().Count == 40 && manyExport["viewedIdentities"]!.AsArray().Any(value => value!.GetValue<string>() == "key:danbooru:1074"),
                "History beyond the display limit must remain permanently viewed");
            Expect(!Import(manyStore, many)["changed"]!.GetValue<bool>(), "Reimporting history beyond the display limit must not rewrite or resurrect records");
            var emptyRoot = Path.Combine(root, "empty"); var emptyStore = Open(emptyRoot);
            var empty = new JsonObject { ["format"] = "dart-profile", ["version"] = 1 };
            Expect(!Import(emptyStore, empty)["changed"]!.GetValue<bool>(), "An empty valid profile must not rewrite current state");
            var punctuation = Document(); punctuation["recommendationTags"]!["sample/series:tag"] = "priority";
            Expect(Parse(punctuation.ToJsonString())["recommendationTags"]!.AsObject().ContainsKey("sample/series tag"), "Legitimate tag punctuation and the shared recommendation normalization survive transfer");
            var bridgeRoot = Path.Combine(root, "bridge"); Directory.CreateDirectory(bridgeRoot);
            var left = Work("danbooru", "1", new string('a',32)); left["images"] = new JsonArray("https://cdn.donmai.us/1.jpg");
            var right = Work("gelbooru", "2", new string('b',32)); right["images"] = new JsonArray("https://cdn.donmai.us/2.jpg"); right["futureMetadata"] = "keep";
            File.WriteAllText(Path.Combine(bridgeRoot,"saved-works-v1.json"),new JsonObject { ["schemaVersion"] = 1, ["likes"] = new JsonArray(left,right,Work("rule34","3")), ["bookmarks"] = new JsonArray() }.ToJsonString());
            var bridgeStore = Open(bridgeRoot); var bridge = new JsonObject { ["format"]="dart-profile", ["version"]=1, ["likes"]=new JsonArray(Work("danbooru","1",new string('a',32))) };
            bridge["likes"]![0]!["memberKeys"] = new JsonArray("danbooru:1","gelbooru:2"); bridge["likes"]![0]!["images"] = new JsonArray("https://cdn.donmai.us/1.jpg");
            Import(bridgeStore,bridge); var bridged=Export(bridgeStore);
            Expect(bridged["likes"]!.AsArray().Count==2 && bridged["likes"]![0]!["images"]!.AsArray().Count==2 && bridged["likes"]![1]!["key"]!.GetValue<string>()=="rule34:3",
                "An imported alias bridge must combine every matching local group, preserve distinct media and leave unrelated order intact");
            var storedBridge=JsonNode.Parse(File.ReadAllText(Path.Combine(bridgeRoot,"saved-works-v1.json")))!;
            Expect(storedBridge["likes"]![0]!["groupMembers"]!.AsArray().OfType<JsonObject>().Any(member=>member["futureMetadata"]?.GetValue<string>()=="keep"),"Metadata from a bridged local member must survive");
            Expect(!Import(bridgeStore,bridge)["changed"]!.GetValue<bool>(),"Reimporting a transitive alias bridge must be a no-op");
            LargeExportFixtures(Path.Combine(root,"large-export"));
            PublicationBoundaryFixture(Path.Combine(root,"publication-boundary"));
            Console.WriteLine("Profile transfer validation, independent collections, roles, aliases, opt-in settings, idempotence, verified backups and rollback: PASS");
        }
        finally { Directory.Delete(root, true); }
    }
    // The format is shared with released Android versions, up to 0.1.16. They refuse
    // the whole file over one value they do not know, so the check repeats their rules.
    private static void ExpectReadableByAndroid(JsonObject document)
    {
        bool Artist(JsonNode? id) => System.Text.RegularExpressions.Regex.IsMatch(id!.GetValue<string>(), @"^[\p{L}\p{Nd}_\-.() ]{1,100}$");
        bool Identity(JsonNode? value) => System.Text.RegularExpressions.Regex.IsMatch(value!.GetValue<string>(),
            "^(?:key:(?:danbooru|gelbooru|rule34|sankaku):[a-zA-Z0-9]{1,100}|hash:[a-fA-F0-9]{32}|group:(?:media:[a-fA-F0-9]{64}|pixiv:[0-9]{5,12}|(?:danbooru|gelbooru|rule34|sankaku):[a-zA-Z0-9:_-]{1,180})|original:(?:x-status:[0-9]{5,25}|discord-attachment:[0-9]{5,25}:[0-9]{5,25}))$");
        foreach (var author in document["follows"]!.AsArray().Concat(document["preferences"]!["hiddenAuthors"]?.AsArray() ?? []))
            Expect(Artist(author!["artistId"]) && author["name"]!.GetValue<string>().Length <= 160, "Android refuses this artist: " + author.ToJsonString());
        var works = new[] { "likes", "bookmarks", "history" }.SelectMany(name => document[name]!.AsArray()).ToArray();
        foreach (var token in document["viewedIdentities"]!.AsArray().Concat(works.SelectMany(work => work!["identityKeys"]!.AsArray())))
            Expect(Identity(token), "Android refuses this identity: " + token);
        Expect(document["viewedIdentities"]!.AsArray().Count <= 200_000 && document["follows"]!.AsArray().Count <= 2000, "Android refuses longer lists");
        Expect(JsonNode.DeepEquals(Parse(document.ToJsonString())["likes"], document["likes"]), "The exported file must pass the strict import check");
    }

    private static void MergedLimits(string root)
    {
        static JsonArray Names(string prefix, int count) => new(Enumerable.Range(0, count).Select(index => (JsonNode)JsonValue.Create(prefix + index)!).ToArray());
        var store = (LocalStore)Open(root);
        foreach (var name in Names("local_", 60)) store.SetFavoriteTag(name!.GetValue<string>(), true);
        var phone = Document(); phone["favoriteTags"] = Names("phone_", 60);
        phone["favoriteTags"]!.AsArray().Add("local_5");
        var result = Import(store, phone);
        Expect(result["added"]!["likes"]!.GetValue<int>() == 1 && result["added"]!["favoriteTags"]!.GetValue<int>() == 40 &&
            result["limited"]!["favoriteTags"]!.GetValue<int>() == 20, "Too many favorite tags must not refuse the works; the rest must be reported: " + result.ToJsonString());
        Expect(store.GetFavoriteTags().Count == 100 && store.GetFavoriteTags().Contains("local_59") && store.GetFavoriteTags().Contains("phone_39"),
            "The existing favorite tags and the first imported ones must be kept");
        Expect(Import(store, Document())["limited"]!["favoriteTags"]!.GetValue<int>() == 1 && Import(Open(root + "-empty"), Document())["limited"]!.AsObject().Count == 0,
            "Only a real shortage must be reported");
    }

    private static void ActivityDuringImport(string root)
    {
        var store = (LocalStore)Open(root);
        store.UpdateClientStateJson("{\"clientWriter\":\"neutral\",\"clientRevision\":1}");
        var large = Document();
        large["likes"] = new JsonArray(Enumerable.Range(1, 1500).Select(id => (JsonNode)Work("danbooru", id.ToString(), id.ToString("x32"))).ToArray());
        // A large import outlasts the short wait for a file held by another program. Shorten
        // that wait instead of importing for seconds; everything here is one process.
        var attempts = Store.GetField("fileLockAttempts", BindingFlags.NonPublic | BindingFlags.Static)!;
        var importing = Task.Factory.StartNew(() => Import(store, large), TaskCreationOptions.LongRunning);
        var written = new List<string>(); var overlapped = 0;
        bool Held()
        {
            try { using var free = new FileStream(Path.Combine(root, "viewed-identities.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); return false; }
            catch (IOException) { return true; }
        }
        while (!importing.IsCompleted && !Held()) Thread.Sleep(5);
        attempts.SetValue(null, 1);
        try
        {
            for (var id = 1; !importing.IsCompleted || written.Count == 0; id++)
            {
                var held = !importing.IsCompleted;
                store.AddViewedTokens(["key:rule34:" + id]); written.Add("key:rule34:" + id);
                store.UpdateClientStateJson("{\"clientWriter\":\"neutral\",\"clientRevision\":" + (id + 1) + "}");
                _ = store.GetViewedTokens(); _ = store.GetClientStateJson();
                if (held && importing.IsCompleted) overlapped++;
            }
        }
        finally { attempts.SetValue(null, 50); }
        Expect(importing.GetAwaiter().GetResult()["added"]!["likes"]!.GetValue<int>() == 1500 && overlapped > 0, "The import and the activity must overlap");
        var viewed = store.GetViewedTokens().ToHashSet();
        Expect(written.All(viewed.Contains) && viewed.Contains("key:gelbooru:300"), "Works opened during an import must stay viewed next to the imported ones");
    }

    private static void UnportableRecords(string root)
    {
        (JsonObject Document, string Report) Skipping(object store)
        {
            var report = new ProfileExportReport();
            var document = ((LocalStore)store).ExportProfileTransfer(report);
            ExpectReadableByAndroid(document);
            return (document, JsonSerializer.Serialize(report, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        }
        var store = (LocalStore)Open(root); Import(store, Document());
        Expect(Skipping(store).Report == "{\"unreadable\":{},\"overLimit\":{}}", "A portable profile must not report anything");
        foreach (var name in new[] { "neutral!_artist", "o'neutral", "neutral+co", "plain_artist" })
            store.SetHiddenAuthor(new() { Source = "artist", ArtistId = name, Name = name == "plain_artist" ? new string('n', 180) : name }, true);
        store.ToggleFollow(new() { Source = "danbooru", ArtistId = "neutral+co", Name = "Neutral Co" });
        store.SetFavoriteTag("neutral_favorite", true);
        store.AddViewedTokens(["group:pixiv:9876", "group:unknown", "key:danbooru:77"]);
        var old = JsonSerializer.Deserialize<CatalogItem>(Work("danbooru", "500").ToJsonString(), new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
        old.PixivGroupKey = "pixiv:9876"; old.MemberKeys = ["danbooru:500", "retired:12"];
        store.ToggleLike(old);
        var state = JsonNode.Parse(File.ReadAllText(Path.Combine(root, "client-state-v4.json")))!.AsObject();
        state["recent"]!.AsArray().Add(new JsonObject { ["source"] = "danbooru", ["id"] = "not a number" });
        File.WriteAllText(Path.Combine(root, "client-state-v4.json"), state.ToJsonString());

        var (exported, report) = Skipping(store);
        Expect(report == "{\"unreadable\":{\"follows\":1,\"hiddenAuthors\":3,\"history\":1,\"viewedIdentities\":2},\"overLimit\":{}}", "Every left-out record must be counted: " + report);
        Expect(exported["preferences"]!["hiddenAuthors"]!.AsArray().Single()!["name"]!.GetValue<string>().Length == 160, "A long display name must not cost the hidden author");
        Expect(exported["likes"]!.AsArray().Any(work => work!["key"]!.GetValue<string>() == "danbooru:500" && work["memberKeys"]!.AsArray().Count == 1),
            "A work must still move without the alias of a retired source");
        Expect(exported["viewedIdentities"]!.AsArray().Any(value => value!.GetValue<string>() == "key:danbooru:77") && exported["favoriteTags"]!.AsArray().Count == 2,
            "Portable records around the skipped ones must stay");

        // The oldest viewed marks give way to the shared limit; the profile itself keeps them all.
        store.AddViewedTokens(Enumerable.Range(0, 200_000).Select(id => "key:rule34:" + id).ToList());
        (exported, report) = Skipping(store);
        var viewed = exported["viewedIdentities"]!.AsArray();
        Expect(viewed.Count == 200_000 && viewed[^1]!.GetValue<string>() == "key:rule34:199999" && !viewed.Any(value => value!.GetValue<string>() == "key:danbooru:77"),
            "The newest viewed marks must fit the limit");
        Expect(System.Text.RegularExpressions.Regex.IsMatch(report, "\"overLimit\":\\{\"viewedIdentities\":[1-9][0-9]*\\}"), "Marks over the limit must be counted: " + report);
        Expect(store.GetViewedTokens().Contains("key:danbooru:77"), "Exporting must not change the profile");

        // An imported file is not the user's own profile: it stays all or nothing.
        var foreign = Document(); foreign["viewedIdentities"] = new JsonArray("group:pixiv:9876"); ExpectFailure(() => Parse(foreign.ToJsonString()));
    }

    private static Dictionary<string, byte[]> Snapshot(string root) => Directory.EnumerateFiles(root, "*", SearchOption.TopDirectoryOnly)
        .Where(path => !path.EndsWith(".lock")).ToDictionary(path => Path.GetFileName(path)!, File.ReadAllBytes);
    private static bool Same(Dictionary<string, byte[]> before, Dictionary<string, byte[]> after) => before.Count == after.Count && before.All(entry => after.TryGetValue(entry.Key, out var bytes) && bytes.SequenceEqual(entry.Value));
    private static void ExpectFailure(Action action)
    { try { action(); } catch (Exception error) when (error is TargetInvocationException or InvalidDataException or IOException) { return; } throw new Exception("Expected rejection"); }

    private static void LargeExportFixtures(string root)
    {
        const int limit = 20 * 1024 * 1024;
        var sample = Work("danbooru", "100000");
        sample["tags"] = new JsonArray(Enumerable.Range(0, 500).Select(i => (JsonNode)JsonValue.Create("neutral_tag_" + i.ToString("D3"))!).ToArray());
        var template = Parse(new JsonObject { ["format"] = "dart-profile", ["version"] = 1, ["likes"] = new JsonArray(sample) }.ToJsonString())["likes"]![0]!.AsObject();
        var count = (limit - 1024 * 1024) / (Encoding.UTF8.GetByteCount(template.ToJsonString()) + 1);
        var works = new JsonArray();
        for (var i = 0; i < count; i++)
        {
            var item = template.DeepClone().AsObject(); item["id"] = (100000 + i).ToString(); item["key"] = "danbooru:" + (100000 + i); works.Add(item);
        }
        var large = Parse(new JsonObject { ["format"] = "dart-profile", ["version"] = 1, ["likes"] = works }.ToJsonString());
        var pretty = JsonSerializer.SerializeToUtf8Bytes(large, new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true });
        Expect(pretty.Length > limit, "The regression profile must exceed the wire limit only when indented");
        var portableOptions = (JsonSerializerOptions)Codec.GetField("Json", BindingFlags.Static | BindingFlags.NonPublic)!.GetValue(null)!;
        var download = JsonSerializer.SerializeToUtf8Bytes(large, portableOptions);
        Expect(download.Length <= limit && Parse(Encoding.UTF8.GetString(download))["likes"]!.AsArray().Count == count,
            "Portable export must use compact bytes and retain every work when indentation alone would exceed 20 MB");

        // Local provider/cache fields can be large, but never belong in a portable document.
        // The import boundary must still reject these same oversized untrusted bytes.
        Directory.CreateDirectory(root);
        var local = Work("danbooru", "42"); local["internalProviderCache"] = new string('x', limit);
        var oversizedInput = new JsonObject { ["format"] = "dart-profile", ["version"] = 1, ["likes"] = new JsonArray(local.DeepClone()) }.ToJsonString();
        try { Parse(oversizedInput); throw new Exception("The untrusted 20 MB import cap must remain enforced"); }
        catch (TargetInvocationException error) when (error.InnerException is InvalidDataException invalid && invalid.Message == "Profile file exceeds 20 MB.") { }
        var path = Path.Combine(root, "saved-works-v1.json");
        File.WriteAllText(path, new JsonObject { ["schemaVersion"] = 1, ["likes"] = new JsonArray(local), ["bookmarks"] = new JsonArray(Work("rule34", "43")) }.ToJsonString());
        var before = File.ReadAllBytes(path); var exported = Export(Open(root));
        Expect(exported["likes"]!.AsArray().Count == 1 && exported["bookmarks"]!.AsArray().Count == 1 && !exported["likes"]![0]!.AsObject().ContainsKey("internalProviderCache"),
            "Trusted export must validate and strip internal metadata before applying the portable byte limit");
        Expect(File.ReadAllBytes(path).SequenceEqual(before), "Export must not rewrite or truncate the existing library");
    }

    private static void PublicationBoundaryFixture(string root)
    {
        JsonObject Published(string source,string id,string publication,string hash,bool parent=true)
        {
            var work=Work(source,id,hash);work["pixivGroupKey"]="pixiv:"+publication;
            work["images"]=new JsonArray("https://cdn.donmai.us/"+id+".jpg");
            if(parent)work["identityKeys"]=new JsonArray("group:danbooru:parent:77");
            return work;
        }
        JsonObject Bundle(params JsonObject[] works)=>new(){["format"]="dart-profile",["version"]=1,["likes"]=new JsonArray(works.Select(work=>(JsonNode)work).ToArray())};
        var first=Published("danbooru","10","123456",new string('a',32));
        var second=Published("gelbooru","20","654321",new string('b',32));
        var store=Open(root);var document=Bundle(first,second);Import(store,document);
        Expect(Export(store)["likes"]!.AsArray().Count==2,"Different confirmed publications must not merge through a shared legacy parent identity");
        Expect(!Import(store,document)["changed"]!.GetValue<bool>(),"Separate confirmed publications must remain stable on repeated import");
        var samePublicationStore=Open(root+"-same");
        Import(samePublicationStore,Bundle(Published("danbooru","11","123456",new string('c',32),false),Published("rule34","21","123456",new string('d',32),false)));
        Expect(Export(samePublicationStore)["likes"]!.AsArray().Count==1,"Confirmed same-publication variants still merge without relying on parent metadata");
        var exactStore=Open(root+"-exact");
        Import(exactStore,Bundle(Published("danbooru","12","123456",new string('e',32)),Published("rule34","22","654321",new string('e',32))));
        Expect(Export(exactStore)["likes"]!.AsArray().Count==1,"An exact matching file remains stronger evidence than distinct repost publication IDs");
        var urlStore=Open(root+"-urls");var urlA=Published("danbooru","13","123456",new string('a',32));var urlB=Published("rule34","23","654321",new string('b',32));
        urlA.Remove("pixivGroupKey");urlB.Remove("pixivGroupKey");urlA["originalUrl"]="https://www.pixiv.net/en/artworks/123456";urlB["originalUrl"]="https://pixiv.net/artworks/654321";
        Import(urlStore,Bundle(urlA,urlB));Expect(Export(urlStore)["likes"]!.AsArray().Count==2,"Confirmed original publication URLs protect distinct works without a cached publication key");
        var mirrorStore=Open(root+"-mirrors");var mirrorA=Work("sankaku","mirrorA",new string('a',32));var mirrorB=Work("sankaku","mirrorB",new string('b',32));
        mirrorA["identityKeys"]=new JsonArray("group:danbooru:parent:77");mirrorB["identityKeys"]=new JsonArray("group:danbooru:parent:77");
        Import(mirrorStore,Bundle(Published("danbooru","14","123456",new string('a',32)),Published("gelbooru","24","654321",new string('b',32)),mirrorA,mirrorB));
        Expect(Export(mirrorStore)["likes"]!.AsArray().Count==2,"Metadata-poor mirrors cannot transitively bridge conflicting confirmed publications through a weak parent");
        var weakStore=Open(root+"-weak");var weakA=Work("danbooru","15");var weakB=Work("rule34","25");weakA["identityKeys"]=new JsonArray("group:danbooru:parent:77");weakB["identityKeys"]=new JsonArray("group:danbooru:parent:77");
        Import(weakStore,Bundle(weakA,weakB));Expect(Export(weakStore)["likes"]!.AsArray().Count==1,"Legacy parent-only variants still merge when there is no conflicting confirmed publication");
        var viewed=Bundle();viewed["viewedIdentities"]=new JsonArray("group:danbooru:parent:77");Import(store,viewed);
        Expect(Export(store)["viewedIdentities"]!.AsArray().Any(value=>value!.GetValue<string>()=="group:danbooru:parent:77"),"Existing viewed tokens are preserved independently of merge-only safety rules");
    }
}
