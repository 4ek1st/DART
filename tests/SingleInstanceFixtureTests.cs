using System.Diagnostics;
using ArtCatalog;

// A second start must show the running window instead of opening another one on the same profile.
internal static class SingleInstanceFixtureTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(8);
    private static void Expect(bool value, string message) { if (!value) throw new Exception("Single instance: " + message); }

    // Each start is a process of its own; a mutex belongs to a thread, so a thread stands in for it.
    private static Task<T> Start<T>(Func<T> action)
    {
        var result = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        new Thread(() => { try { result.SetResult(action()); } catch (Exception error) { result.SetException(error); } }) { IsBackground = true }.Start();
        return result.Task.WaitAsync(TimeSpan.FromSeconds(20));
    }
    private static Task<bool> Opens(string profile, TimeSpan? limit = null) => Start(() =>
    {
        var instance = SingleInstance.Acquire(profile, limit ?? Limit);
        instance?.Dispose();
        return instance is not null;
    });

    internal static async Task RunAsync()
    {
        var profile = Path.Combine(Path.GetTempPath(), "DART-instance-" + Guid.NewGuid().ToString("N"));
        using var leave = new ManualResetEventSlim(); using var ready = new ManualResetEventSlim();
        using var window = new ManualResetEventSlim(); using var closing = new ManualResetEventSlim();
        var shown = 0;
        var first = Start(() =>
        {
            using var instance = SingleInstance.Acquire(profile, Limit)!;
            instance.Listen(() => { if (!window.IsSet || closing.IsSet) return false; Interlocked.Increment(ref shown); return true; });
            ready.Set(); leave.Wait();
            return true;
        });
        Expect(ready.Wait(Limit), "the first start did not get the profile");

        // The first window is still loading: the second start waits for it rather than giving up.
        var early = Opens(profile);
        await Task.Delay(700); Expect(!early.IsCompleted, "a start during loading did not wait for the window");
        window.Set(); Expect(!await early && shown > 0, "a start during loading did not bring the window forward");

        // The same folder in another spelling is the same profile.
        var before = shown;
        Expect(!await Opens(profile.ToUpperInvariant() + Path.DirectorySeparatorChar) && shown > before, "another spelling opened a second window");
        var together = await Task.WhenAll(Opens(profile), Opens(profile), Opens(profile));
        Expect(!together.Any(opened => opened), "simultaneous starts opened a second window");
        Expect(await Opens(profile + "-other"), "another profile was refused");

        // A window that is closing cannot be shown. The new start continues once it is gone.
        closing.Set(); var next = Opens(profile);
        await Task.Delay(700); Expect(!next.IsCompleted, "a start during closing did not wait for the last save");
        leave.Set(); await first; Expect(await next, "a start during closing was lost");

        // A crashed DART must not lock the profile; a stuck one must be reported.
        await Start(() => SingleInstance.Acquire(profile, Limit)); // The owner thread ends without releasing.
        Expect(await Opens(profile), "a crashed DART kept the profile");
        leave.Reset(); ready.Reset();
        var stuck = Start(() => { using var instance = SingleInstance.Acquire(profile, Limit); ready.Set(); leave.Wait(); return true; });
        Expect(ready.Wait(Limit), "the stuck start did not get the profile");
        var elapsed = Stopwatch.StartNew();
        try { await Opens(profile, TimeSpan.FromSeconds(1)); Expect(false, "a stuck DART was not reported"); }
        catch (TimeoutException) when (elapsed.Elapsed < TimeSpan.FromSeconds(5)) { }
        leave.Set(); await stuck;
        Console.WriteLine("Single instance: loading, running, closing, crashed and stuck owners, spelling and separate profiles PASS");
    }
}
