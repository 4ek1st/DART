using System.Reflection;
using System.Text.Json;
using ArtCatalog;

internal static class ArtworkActionsFixtureTests
{
    private static readonly Type Store = typeof(CatalogItem).Assembly.GetType("ArtCatalog.LocalStore")!;
    internal static void Run()
    {
        var method = Store.GetMethod("SetHiddenArtwork") ?? throw new Exception("Persistent artwork hiding is missing");
        var root = Path.Combine(Path.GetTempPath(), "DART-artwork-actions-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        object Open() => Activator.CreateInstance(Store, [root])!;
        List<CatalogItem> Read(object store) => (List<CatalogItem>)Store.GetMethod("GetHiddenArtworks")!.Invoke(store, null)!;
        try
        {
            var store = Open(); var first = Work("danbooru", "10", new string('a',32));
            method.Invoke(store, [first,true]); method.Invoke(Open(), [Work("gelbooru","20",new string('a',32)),true]);
            if (Read(Open()).Count != 1) throw new Exception("Hidden mirrors/repeated writes must persist once");
            if (((SavedWorksSnapshot)Store.GetMethod("GetSavedWorksSnapshot")!.Invoke(store,["likes"])!).Items.Count != 0 ||
                ((SavedWorksSnapshot)Store.GetMethod("GetSavedWorksSnapshot")!.Invoke(store,["bookmarks"])!).Items.Count != 0)
                throw new Exception("Hiding must not mutate saved libraries");
            method.Invoke(store,[Work("rule34","30",new string('a',32)),false]);
            if (Read(Open()).Count != 0) throw new Exception("Restoring a mirror must restore the logical work");
            var a=Work("danbooru","11"); var b=Work("gelbooru","22"); a.GroupKey=b.GroupKey="danbooru:parent:1";
            method.Invoke(store,[a,true]);method.Invoke(store,[b,true]);
            if(Read(Open()).Count!=2) throw new Exception("Weak parents must not hide unrelated works");
            Replies(Path.Combine(root, "replies"));
            Limit(Path.Combine(root, "limit"));
            Console.WriteLine("Artwork hiding: restart, strong mirrors, weak parents, restoration and library isolation PASS");
        }
        finally { if (Path.GetFileName(root).StartsWith("DART-artwork-actions-",StringComparison.Ordinal)) Directory.Delete(root,true); }
    }

    private static CatalogItem Work(string source, string id, string hash = "") => new() { Source=source, Id=id, Key=source+":"+id,
        Title="Forest", Thumbnail="https://cdn.donmai.us/preview/fixture.jpg", ContentHash=hash, Tags=["forest"], Rating="g" };

    // One store keeps its identity index across every change; the other reads the file afresh each time.
    private static void Replies(string directory)
    {
        var random = new Random(20261224); var warm = new LocalStore(Path.Combine(directory, "warm"));
        var page = new List<string>();
        for (var step = 0; step < 160; step++)
        {
            var id = random.Next(1, 25); var item = Work(id % 2 == 0 ? "danbooru" : "gelbooru", id.ToString(), id % 3 == 0 ? new string((char)('a' + id % 5), 32) : "");
            if (id % 7 == 0) item.MemberKeys = ["danbooru:" + (id + 1)];
            var hidden = random.Next(3) > 0;
            var change = warm.SetHiddenArtwork(item, hidden)!; var fresh = new LocalStore(Path.Combine(directory, "fresh")).SetHiddenArtwork(item, hidden)!;
            if (JsonSerializer.Serialize(change) != JsonSerializer.Serialize(fresh)) throw new Exception($"A reused identity index gave another answer at step {step}: {JsonSerializer.Serialize(change)}");
            page.RemoveAll(change.Removed.Contains); if (change.Added is not null) page.Insert(0, change.Added.Key);
            if (!page.SequenceEqual(warm.GetHiddenArtworks().Select(work => work.Key)) || change.Count != page.Count)
                throw new Exception("A reply must describe exactly what changed at step " + step);
        }
        if (!page.SequenceEqual(new LocalStore(Path.Combine(directory, "warm")).GetHiddenArtworks().Select(work => work.Key))) throw new Exception("Hidden works differ after a restart");
    }

    private static void Limit(string directory)
    {
        var owned = Path.Combine(directory, "hidden-artworks-v1"); Directory.CreateDirectory(owned);
        var works = Enumerable.Range(1, 5000).Select(id => Work("danbooru", id.ToString(), id.ToString("x32"))).ToArray();
        File.WriteAllText(Path.Combine(owned, "saved-works-v1.json"), JsonSerializer.Serialize(new { schemaVersion = 1, likes = Array.Empty<CatalogItem>(), bookmarks = works }, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        var store = new LocalStore(directory);
        if (store.SetHiddenArtwork(Work("danbooru", "6000"), true) is not null) throw new Exception("The hidden limit is gone");
        if (store.SetHiddenArtwork(Work("rule34", "7000", 7.ToString("x32")), true) is not { Saved: true, Added: null, Count: 5000 }) throw new Exception("A hidden copy must stay a success at the limit");
        store.SetHiddenArtwork(works[0], false);
        var size = JsonSerializer.SerializeToUtf8Bytes(store.SetHiddenArtwork(Work("danbooru", "6000"), true)).Length;
        if (size > 4096) throw new Exception($"Hiding one work answered with {size} bytes");
        var watch = System.Diagnostics.Stopwatch.StartNew();
        for (var id = 0; id < 5; id++) { store.SetHiddenArtwork(works[id + 10], false); store.SetHiddenArtwork(works[id + 10], true); }
        Console.WriteLine($"Hidden artworks: 5000 records, {watch.Elapsed.TotalMilliseconds / 10:F1}ms per change");
    }
}
