using System.Net;
using System.Reflection;
using ArtCatalog;
using Microsoft.AspNetCore.Http;

// The real catalog service with scripted replies in place of the art sites.
internal static class CatalogReplyFixtureTests
{
    private const BindingFlags Hidden = BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.Instance;
    private sealed class Replies(Func<Uri, CancellationToken, Task<HttpResponseMessage>> reply) : HttpMessageHandler
    {
        internal readonly List<Uri> Requests = [];
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        { lock (Requests) Requests.Add(request.RequestUri!); return reply(request.RequestUri!, token); }
    }
    private static void Expect(bool value, string message) { if (!value) throw new Exception("Catalog replies: " + message); }
    private static HttpResponseMessage Text(string body, string type = "application/json") => new(HttpStatusCode.OK)
        { Content = new StringContent(body, System.Text.Encoding.UTF8, type) };

    // The clients live as long as the process. Start each scenario without the previous one's spacing.
    private static (FieldInfo Field, object Client) Rule34(string client, string field)
    {
        var instance = typeof(CatalogService).GetField(client, Hidden)!.GetValue(null)!;
        return (instance.GetType().GetField(field, Hidden)!, instance);
    }

    private static async Task With(string client, Func<Uri, CancellationToken, Task<HttpResponseMessage>> reply, Func<CatalogService, Replies, Task> check)
    {
        var root = Path.Combine(Path.GetTempPath(), "DART-replies-" + Guid.NewGuid().ToString("N"));
        var http = typeof(CatalogService).GetField(client, Hidden)!.GetValue(null)!;
        var field = typeof(HttpMessageInvoker).GetField("_handler", Hidden)!;
        var previous = field.GetValue(http);
        using var replies = new Replies(reply);
        field.SetValue(http, replies);
        foreach (var name in new[] { "Rule34Api", "Rule34Suggestions" })
            Rule34(name, "nextRequest").Field.SetValue(Rule34(name, "nextRequest").Client, default(DateTimeOffset));
        try
        {
            var store = new LocalStore(root);
            store.UpdateSettings(new() { UserId = "neutral_fixture", ApiKey = "neutral_fixture",
                Rule34UserId = "neutral_fixture", Rule34ApiKey = "neutral_fixture" });
            var service = new CatalogService(store);
            // Sankaku has a transport of its own; nothing here may leave this process.
            typeof(CatalogService).GetField("Sankaku", Hidden)!.SetValue(service, new SankakuApi(store, new HttpClient(replies, false)));
            await check(service, replies);
        }
        finally { field.SetValue(http, previous); Directory.Delete(root, true); }
    }

    internal static async Task RunAsync()
    {
        await ImageCaching();
        await ImageDelivery();
        await BrokenReplies();
        await EscapedTags();
        await SlowSuggestions();
        await SuggestionPacing();
        await TagCategories();
        Console.WriteLine("Catalog replies: reusable thumbnails, repeated and large pictures, broken replies, escaped tags, slow and paced suggestions, single tag lookup PASS");
    }

    private static async Task TagCategories()
    {
        var names = Enumerable.Range(0, 200).Select(index => "neutral_" + index).ToArray();
        var types = new Dictionary<string, int> { ["neutral_3"] = 1, ["neutral_190"] = 1, ["neutral_70"] = 4, ["neutral_10"] = 4, ["neutral_150"] = 3 };
        var asked = new List<string>(); var active = 0; var peak = 0; var failing = false;
        Task<HttpResponseMessage> Reply(Uri uri, CancellationToken token) => uri.Query.Contains("s=post")
            ? Task.FromResult(Text(Post(string.Join(' ', names)))) : Categories(uri, token);
        async Task<HttpResponseMessage> Categories(Uri uri, CancellationToken token)
        {
            var requested = Uri.UnescapeDataString(uri.Query.Split("&names=")[1].Split('&')[0]).Split(' ');
            lock (asked) { asked.AddRange(requested); peak = Math.Max(peak, ++active); }
            try { await Task.Delay(30, token); } finally { lock (asked) active--; }
            if (failing) throw new HttpRequestException("neutral failure");
            return Text("{\"tag\":[" + string.Join(',', requested.Select(name => $"{{\"name\":\"{name}\",\"type\":{types.GetValueOrDefault(name)}}}")) + "]}");
        }
        void Check(CatalogItem item, string when) => Expect(item.CreatorTag == "neutral_3" && item.Participants.Count == 2 && item.CharacterTags.SequenceEqual(["neutral_10", "neutral_70"]) &&
            item.CopyrightTags.SequenceEqual(["neutral_150"]) && item.RelatedQuery == "neutral_10", "wrong artists, characters or series " + when);
        await With("Api", Reply, async (service, _) =>
        {
            Check((await service.GetDetailAsync("gelbooru", "700", CancellationToken.None))!, "in a work opened directly");
            Expect(asked.Count == 200 && asked.Distinct().Count() == 200, $"200 tags were asked for {asked.Count} times");
            Expect(peak is > 1 and <= 3, $"tag batches must overlap within the existing limit of 3, not {peak}");
            asked.Clear(); var listed = (await Search(service, "neutral_1")).Items.Single();
            Expect(asked.Count == 0 && listed.CreatorTag == "neutral_3", "the listing did not reuse the artists already known");
        });
        await With("Api", Reply, async (service, _) =>
        {
            await Search(service, "neutral_1"); failing = true;
            var offline = (await service.GetDetailAsync("gelbooru", "700", CancellationToken.None))!;
            Expect(offline.CreatorTag == "neutral_3" && offline.Participants.Count == 2, "a failed lookup lost the artists known from the feed");
        });
    }

    private static async Task<(List<TagSuggestion> Tags, TimeSpan Time)> Suggest(CatalogService service, string term)
    {
        var watch = System.Diagnostics.Stopwatch.StartNew();
        return (await service.SearchTagsAsync(term, CancellationToken.None), watch.Elapsed);
    }

    private static async Task SlowSuggestions()
    {
        var hung = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await With("Api", async (uri, token) =>
        {
            if (uri.Host == "gelbooru.com") { await hung.Task.WaitAsync(token); return Text("{\"tag\":[{\"name\":\"neutral_late\",\"count\":1}]}"); }
            return Text(uri.Host == "danbooru.donmai.us" && !uri.Query.Contains("nothing") ? "[{\"name\":\"neutral_fast\",\"post_count\":3}]" : "[]");
        }, async (service, replies) =>
        {
            var first = await Suggest(service, "neutral");
            Expect(first.Tags.Single().Name == "neutral_fast" && first.Time < TimeSpan.FromSeconds(2), $"one hung site held back every suggestion for {first.Time}");
            var requests = replies.Requests.Count;
            var again = await Suggest(service, "neutral");
            Expect(again.Tags.Single().Name == "neutral_fast" && again.Time < TimeSpan.FromMilliseconds(200) && replies.Requests.Count == requests,
                "the same term waited for the hung site again");
            // Its answer still counts once it arrives.
            hung.SetResult();
            for (var attempt = 0; attempt < 50 && again.Tags.Count < 2; attempt++) { await Task.Delay(20); again = await Suggest(service, "neutral"); }
            Expect(again.Tags.Count == 2 && replies.Requests.Count == requests, "a late answer was thrown away");
        });
        // With nothing to show yet, waiting is still better than an empty list.
        await With("Api", async (uri, token) =>
        {
            if (uri.Host != "gelbooru.com") return Text("[]");
            await Task.Delay(1400, token); return Text("{\"tag\":[{\"name\":\"neutral_only\",\"count\":1}]}");
        }, async (service, _) => Expect((await Suggest(service, "neutral_o")).Tags.Single().Name == "neutral_only", "the only answer was not awaited"));
    }

    private static async Task SuggestionPacing()
    {
        await With("Api", (uri, _) => Task.FromResult(Text("[]")), async (service, replies) =>
        {
            async Task<TimeSpan> Search34(string query)
            {
                var watch = System.Diagnostics.Stopwatch.StartNew();
                Expect((await service.SearchAsync(query, 0, ["rule34"], "all", "recent", "illustrations", CancellationToken.None)).Errors.Count == 0, "the search failed");
                return watch.Elapsed;
            }
            await service.SearchTagsAsync("neutral_paced", CancellationToken.None);
            Expect(replies.Requests.Any(uri => uri.AbsolutePath == "/autocomplete.php"), "Rule34 was not asked for suggestions");
            var search = await Search34("neutral_paced");
            Expect(search < TimeSpan.FromMilliseconds(700), $"a search waited {search} because of a suggestion");
            // Searches themselves keep their distance.
            Expect(await Search34("neutral_second") > TimeSpan.FromMilliseconds(700), "Rule34 searches lost their spacing");
        });
        // While the site has paused DART, typing must not send it anything.
        var (pause, api) = Rule34("Rule34Api", "blockedUntil"); pause.SetValue(api, DateTimeOffset.UtcNow.AddMinutes(1));
        try
        {
            await With("Api", (_, _) => Task.FromResult(Text("[]")), async (service, replies) =>
            {
                await service.SearchTagsAsync("neutral_paused", CancellationToken.None);
                Expect(!replies.Requests.Any(uri => uri.Host == "api.rule34.xxx"), "suggestions ignored the pause Rule34 asked for");
            });
        }
        finally { pause.SetValue(api, default(DateTimeOffset)); }
    }

    // Whether Gelbooru escapes apostrophes is not documented, so both forms must work.
    private static async Task EscapedTags()
    {
        foreach (var escape in new Func<string, string>[] { tag => tag, tag => tag.Replace("&", "&amp;").Replace("'", "&#039;") })
            await With("Api", (uri, _) =>
            {
                string Tag(string name, int type) => $"{{\"name\":\"{escape(name)}\",\"type\":{type},\"count\":5}}";
                return Task.FromResult(uri.Host != "gelbooru.com" ? Text("[]") : uri.Query.Contains("s=post") ? Text(Post(escape("o'neutral artist's_friend rock_&_rain sky"))) :
                    Text($"{{\"tag\":[{Tag("o'neutral", 1)},{Tag("artist's_friend", 4)},{Tag("rock_&_rain", 3)},{Tag("sky", 0)}]}}"));
            }, async (service, _) =>
            {
                var found = (await Search(service, "artist's_friend rock_&_rain")).Items;
                Expect(found.Count == 1 && found[0].Tags.SequenceEqual(["o'neutral", "artist's_friend", "rock_&_rain", "sky"]), "a tag with an apostrophe found nothing");
                Expect(found[0].CreatorTag == "o'neutral", "the listing lost its artist");
                var detail = (await service.GetDetailAsync("gelbooru", "700", CancellationToken.None))!;
                Expect(detail.CreatorTag == "o'neutral" && detail.CharacterTags.SequenceEqual(["artist's_friend"]) && detail.CopyrightTags.SequenceEqual(["rock_&_rain"]),
                    "the work lost its artist, character or series");
                Expect((await service.SearchTagsAsync("artist", CancellationToken.None)).Any(tag => tag.Name == "artist's_friend"), "a suggestion kept its escaped name");
            });
    }

    // The connection drops after the headers and part of the body arrived.
    private sealed class BrokenStream : MemoryStream
    {
        private bool started;
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken token = default)
        {
            if (started) throw new HttpIOException(HttpRequestError.ResponseEnded, "The response ended prematurely.");
            started = true; buffer.Span[0] = (byte)'{';
            return ValueTask.FromResult(1);
        }
    }
    private static HttpResponseMessage Broken() => new(HttpStatusCode.OK) { Content = new StreamContent(new BrokenStream()) };
    private static string Post(string tags, string id = "700") => "{\"post\":[{\"id\":" + id + ",\"tags\":\"" + tags + "\",\"rating\":\"general\"," +
        "\"preview_url\":\"https://gelbooru.com/preview/study.jpg\",\"sample_url\":\"https://gelbooru.com/samples/study.jpg\",\"owner\":\"neutral_owner\"}]}";
    private static Task<SearchResponse> Search(CatalogService service, string query) =>
        service.SearchAsync(query, 0, ["gelbooru"], "all", "recent", "illustrations", CancellationToken.None);

    private static async Task BrokenReplies()
    {
        await With("Api", (uri, _) => Task.FromResult(uri.Host == "gelbooru.com" ? Broken() : Text("[]")), async (service, _) =>
        {
            var failed = await Search(service, "rain");
            Expect(failed.Items.Count == 0 && failed.Errors.ContainsKey("gelbooru"), "a listing cut off midway must be reported for its source");
            try { await service.GetDetailAsync("gelbooru", "700", CancellationToken.None); Expect(false, "a broken work was accepted"); }
            catch (HttpRequestException) { }
            Expect((await service.SearchTagsAsync("neutral_cut", CancellationToken.None)).Count == 0, "broken suggestions must stay empty");
        });
        await With("Api", (uri, _) => Task.FromResult(uri.Query.Contains("s=post") ? Text(Post("rain sky")) : Broken()), async (service, _) =>
        {
            Expect((await Search(service, "rain")).Items.Single().Key == "gelbooru:700", "an optional artist lookup must not cost the listing");
            Expect((await service.GetDetailAsync("gelbooru", "700", CancellationToken.None))?.Key == "gelbooru:700", "an optional tag lookup must not cost the work");
        });
    }

    private sealed class BrokenBody(Exception? failure) : HttpContent
    {
        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) => throw new NotSupportedException();
        protected override bool TryComputeLength(out long length) { length = 0; return false; }
        protected override Task<Stream> CreateContentReadStreamAsync() => Task.FromResult<Stream>(new Body(failure));
        private sealed class Body(Exception? failure) : MemoryStream
        {
            private bool started;
            public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken token = default)
            {
                if (!started) { started = true; buffer.Span[0] = 1; return 1; }
                if (failure is not null) throw failure;
                await Task.Delay(Timeout.Infinite, token); return 0;
            }
        }
    }

    private static async Task ImageDelivery()
    {
        var asked = new Dictionary<string, int>();
        static HttpResponseMessage Picture(HttpContent content)
        { content.Headers.ContentType = new("image/gif"); return new(HttpStatusCode.OK) { Content = content }; }
        async Task<HttpResponseMessage> Reply(Uri uri, CancellationToken token)
        {
            var name = Path.GetFileNameWithoutExtension(uri.AbsolutePath); int call;
            lock (asked) call = asked[name] = asked.GetValueOrDefault(name) + 1;
            if (name == "missing") return new(HttpStatusCode.NotFound);
            if (name == "large") return Picture(new ByteArrayContent(new byte[45_000_000]));
            if (name == "endless") { var body = new ByteArrayContent([1]); body.Headers.ContentLength = 2_000_000_000; return Picture(body); }
            if (name == "down" || call == 1) switch (name)
            {
                case "down" or "connection": throw new HttpRequestException("neutral failure");
                case "busy": return new(HttpStatusCode.ServiceUnavailable);
                case "broken": return Picture(new BrokenBody(new IOException("neutral failure")));
                case "silent": await Task.Delay(Timeout.Infinite, token); break;
                case "stalled": return Picture(new BrokenBody(null));
            }
            return Picture(new ByteArrayContent("GIF89a"u8.ToArray()));
        }
        await With("Images", Reply, async (service, _) =>
        {
            service.ImageRetryDelay = TimeSpan.FromMilliseconds(5); service.ImageSilence = TimeSpan.FromMilliseconds(150);
            async Task<(int Status, long Length)> Load(string name)
            {
                var context = new DefaultHttpContext(); context.Response.Body = new MemoryStream();
                await service.WriteImageAsync($"https://cdn.donmai.us/original/{name}.gif", context);
                return (context.Response.StatusCode, context.Response.Body.Length);
            }
            foreach (var name in new[] { "connection", "busy", "broken", "silent", "stalled" })
            {
                Expect(await Load(name) == (200, 6), "one failed download must be repeated: " + name);
                Expect(asked[name] == 2, "a repeated download is bounded: " + name);
            }
            Expect(await Load("down") == (502, 0) && asked["down"] == 2, "a site that stays down must fail after one repeat");
            Expect(await Load("missing") == (502, 0) && asked["missing"] == 1, "a missing file must not be asked for again");
            Expect(await Load("large") == (200, 45_000_000), "a large animation must open");
            Expect(await Load("endless") == (413, 0) && asked["endless"] == 1, "an unreasonable file must still be refused");
            using var left = new CancellationTokenSource(20);
            var closed = new DefaultHttpContext { RequestAborted = left.Token }; asked["silent"] = 0;
            try { await service.WriteImageAsync("https://cdn.donmai.us/original/silent.gif", closed); Expect(false, "a closed page must stop its download"); }
            catch (OperationCanceledException) { }
            Expect(asked["silent"] == 1, "a closed page must not repeat its download");
        });
    }

    private static async Task ImageCaching()
    {
        byte[] png = [0x89, 0x50, 0x4E, 0x47, 13, 10, 26, 10];
        await With("Images", (uri, _) => Task.FromResult(new HttpResponseMessage(uri.AbsolutePath.Contains("missing") ? HttpStatusCode.NotFound : HttpStatusCode.OK)
            { Content = new ByteArrayContent(uri.AbsolutePath.Contains("empty") ? [] : png) { Headers = { ContentType = new("image/png") } } }),
            async (service, _) =>
        {
            async Task<(int Status, string Cache)> Load(string name)
            {
                var context = new DefaultHttpContext(); context.Response.Body = new MemoryStream();
                await service.WriteImageAsync($"https://cdn.donmai.us/preview/{name}.png", context);
                return (context.Response.StatusCode, context.Response.Headers.CacheControl.ToString());
            }
            Expect(await Load("study") == (200, "private, max-age=604800"), "a thumbnail must stay reusable after a restart days later");
            Expect(await Load("missing") == (502, ""), "a failed image must not be kept");
            Expect(await Load("empty") == (200, "no-store"), "an empty reply must not hide the image for days");
        });
    }
}
