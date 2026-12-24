using System.Diagnostics;
using System.Runtime.InteropServices;
using ArtCatalog;

// The window may only close by itself after a confirmed save, and every other
// outcome must reach the question instead of leaving Close without an effect.
internal static class SessionCloseFixtureTests
{
    private static readonly Task<bool> NoReply = new TaskCompletionSource<bool>().Task;
    private static void Expect(bool value, string message) { if (!value) throw new Exception("Closing: " + message); }
    private static Task<bool> Saved(Func<Task> request, Task<bool> reply) =>
        CatalogForm.SessionSavedAsync(request, reply, TimeSpan.FromMilliseconds(200)).WaitAsync(TimeSpan.FromSeconds(3));

    internal static async Task RunAsync()
    {
        Expect(await Saved(() => Task.CompletedTask, Task.FromResult(true)), "a saved session was not accepted");
        Expect(!await Saved(() => Task.CompletedTask, Task.FromResult(false)), "a failed save was accepted");
        var elapsed = Stopwatch.StartNew();
        Expect(!await Saved(() => NoReply, NoReply), "a stuck page was accepted");
        Expect(!await Saved(() => Task.CompletedTask, NoReply), "a page that never answers was accepted");
        Expect(elapsed.Elapsed < TimeSpan.FromSeconds(2), "a stuck page held the window past its limit");
        Expect(!await Saved(() => throw new InvalidOperationException(), NoReply), "a closed page was accepted");
        Expect(!await Saved(() => Task.FromException(new COMException()), NoReply), "a crashed page was accepted");
        Console.WriteLine("Closing: confirmed, failed, stuck, silent and crashed pages PASS");
    }
}
