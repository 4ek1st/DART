using System.Net;
using ArtCatalog;

// A request that is already queued when its source pauses must fail without
// keeping the client's lock: every later search, suggestion and settings save needs it.
internal static class PausedSourceFixtureTests
{
    private sealed class Handler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> reply) : HttpMessageHandler
    {
        public int Calls;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        { Interlocked.Increment(ref Calls); return reply(request, token); }
    }
    private static void Expect(bool value, string message) { if (!value) throw new Exception("Paused source: " + message); }

    // A new thread cannot re-enter a lock left behind by a pool thread, so the check is not a matter of luck.
    private static Task<bool> Released(Action useLock)
    {
        var done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        new Thread(() => { useLock(); done.TrySetResult(true); }) { IsBackground = true }.Start();
        return Task.WhenAny(done.Task, Task.Delay(TimeSpan.FromSeconds(3))).ContinueWith(first => ReferenceEquals(first.Result, done.Task));
    }

    private static async Task Check(string name, HttpStatusCode? status,
        Func<HttpClient, Func<DateTimeOffset>, (Func<string, Task<string>> Get, Func<DateTimeOffset?> RetryAt, Action ClearCache)> create)
    {
        var clock = new DateTimeOffset(2026, 12, 24, 12, 0, 0, TimeSpan.Zero);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var failing = true;
        using var handler = new Handler(async (_, token) =>
        {
            if (!failing) return new(HttpStatusCode.OK) { Content = new StringContent("[]") };
            entered.TrySetResult();
            await release.Task.WaitAsync(token);
            if (status is null) throw new HttpRequestException("neutral connection failure");
            return new(status.Value) { Content = new StringContent("") };
        });
        using var http = new HttpClient(handler);
        var client = create(http, () => clock);
        var requests = new[] { client.Get("first"), client.Get("second") };
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(2));
        release.TrySetResult();
        foreach (var request in requests)
            try { await request.WaitAsync(TimeSpan.FromSeconds(3)); throw new Exception($"{name}: a paused request succeeded"); }
            catch (InvalidOperationException) { }
        Expect(handler.Calls == 1, $"{name}: the queued request ignored the pause");
        Expect(await Released(() => client.RetryAt()), $"{name}: the pause left the client lock held");
        Expect(await Released(client.ClearCache), $"{name}: saving settings would wait forever");
        failing = false;
        clock = clock.AddMinutes(5);
        Expect(await client.Get("third").WaitAsync(TimeSpan.FromSeconds(3)) == "[]", $"{name}: the source did not resume after its pause");
    }

    public static async Task RunAsync()
    {
        foreach (var status in new HttpStatusCode?[] { HttpStatusCode.TooManyRequests, HttpStatusCode.Forbidden, HttpStatusCode.InternalServerError, null })
        {
            await Check($"Rule34 {status?.ToString() ?? "network"}", status, (http, now) =>
            {
                var client = new Rule34RequestClient(http, TimeSpan.Zero, now: now);
                return (key => client.GetStringAsync("https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&tags=" + key, "application/json", default),
                    () => client.RetryAt, client.ClearCache);
            });
            // A plain Danbooru 403 rejects one query and deliberately does not pause the site.
            if (status == HttpStatusCode.Forbidden) continue;
            await Check($"Danbooru {status?.ToString() ?? "network"}", status, (http, now) =>
            {
                var client = new DanbooruRequestClient(http, interval: TimeSpan.FromMilliseconds(400), now: now);
                return (key => client.GetStringAsync("https://danbooru.donmai.us/posts.json?tags=" + key, default),
                    () => client.RetryAt, client.ClearCache);
            });
        }
        Console.WriteLine("Paused sources release their queue, resume and never block other callers: PASS");
    }
}
