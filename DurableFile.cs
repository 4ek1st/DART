namespace ArtCatalog;

// Profile files are replaced so that a power cut cannot damage a file and its
// backup together: both names always hold a version that already reached the disk.
internal static class DurableFile
{
    internal static void Write(string path, byte[] bytes)
    {
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            { stream.Write(bytes); stream.Flush(flushToDisk: true); }
            Replace(temporary, path);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    // The caller has flushed the new version. The previous one becomes the backup.
    internal static void Replace(string temporary, string path, Action<string, string, string>? swap = null)
    {
        if (!File.Exists(path)) { File.Move(temporary, path); return; }
        var backup = path + ".bak";
        try
        {
            if (swap is null) File.Replace(temporary, path, backup, ignoreMetadataErrors: true);
            else swap(temporary, path, backup);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or PlatformNotSupportedException)
        {
            // Windows renames twice and can stop in between. Some synced, network
            // and removable folders refuse the call; keep the same guarantee there.
            if (!File.Exists(path)) File.Copy(backup, path);
            var copy = temporary + ".bak";
            try
            {
                using (var source = File.OpenRead(path))
                using (var target = new FileStream(copy, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                { source.CopyTo(target); target.Flush(flushToDisk: true); }
                File.Move(copy, backup, overwrite: true);
                File.Move(temporary, path, overwrite: true);
            }
            // Renaming over an open file is refused as "access denied"; callers handle a failed write.
            catch (UnauthorizedAccessException denied) { throw new IOException(denied.Message, denied); }
            finally { if (File.Exists(copy)) File.Delete(copy); }
        }
    }

    // The caller owns the file's lock. A replacement interrupted between the two
    // renames leaves only the backup and its staged file; without a staged file
    // the missing document is the user's own reset.
    internal static bool Exists(string path)
    {
        if (File.Exists(path)) return true;
        if (!File.Exists(path + ".bak")) return false;
        var staged = Directory.GetFiles(Path.GetDirectoryName(path)!, Path.GetFileName(path) + ".*.tmp");
        if (staged.Length == 0) return false;
        File.Copy(path + ".bak", path);
        foreach (var temporary in staged) File.Delete(temporary);
        return true;
    }
}
