using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using ArtCatalog.Updates;

namespace ArtCatalog;

// One window per profile: two would overwrite each other's keys, tabs and history.
// The names belong to the profile folder, so different profiles stay independent.
internal sealed class SingleInstance : IDisposable
{
    private readonly Mutex owner;
    private readonly EventWaitHandle requested, answered;
    private RegisteredWaitHandle? listener;

    private SingleInstance(string id)
    {
        owner = new Mutex(false, @"Local\DART.Profile." + id);
        requested = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\DART.Show." + id);
        answered = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\DART.Shown." + id);
    }

    internal static string Id(string profile) => ReleaseProtocol.Hash(Encoding.UTF8.GetBytes(
        Path.TrimEndingDirectorySeparator(Path.GetFullPath(profile)).ToUpperInvariant()));

    // Returns null after the running window has come forward. A window that is
    // still starting answers as soon as it exists; one that is closing never
    // answers, so the caller takes over when its process has finished saving.
    internal static SingleInstance? Acquire(string profile, TimeSpan limit)
    {
        var instance = new SingleInstance(Id(profile)); var acquired = false;
        try
        {
            if (acquired = instance.Wait(TimeSpan.Zero) == 0) return instance;
            instance.answered.Reset();
            var elapsed = Stopwatch.StartNew();
            while (elapsed.Elapsed < limit)
            {
                AllowSetForegroundWindow(-1); // Windows lets only the program just started by the user pass its focus on.
                instance.requested.Set();
                var signal = instance.Wait(TimeSpan.FromMilliseconds(500));
                if (acquired = signal == 0) { instance.requested.Reset(); return instance; }
                if (signal == 1) return null;
            }
            throw new TimeoutException("DART is running with this profile and does not respond.");
        }
        finally { if (!acquired) instance.Release(); }
    }

    private int Wait(TimeSpan limit)
    {
        try { return WaitHandle.WaitAny([owner, answered], limit); }
        catch (AbandonedMutexException) { return 0; /* The previous process ended without cleaning up; the profile is free. */ }
    }

    internal void Listen(Func<bool> show) => listener = ThreadPool.RegisterWaitForSingleObject(requested,
        (_, _) => { if (show()) answered.Set(); }, null, Timeout.Infinite, executeOnlyOnce: false);

    // Call on the thread that acquired the profile, after its last write.
    public void Dispose() { owner.ReleaseMutex(); Release(); }

    private void Release()
    {
        listener?.Unregister(null);
        owner.Dispose(); requested.Dispose(); answered.Dispose();
    }

    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AllowSetForegroundWindow(int process);
}
