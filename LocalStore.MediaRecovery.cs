using System.Text.Json;
using System.Text.Json.Nodes;

namespace ArtCatalog;

internal sealed partial class LocalStore
{
    internal string GetSavedSankakuHash(string id) => savedWorks.GetOwnedContentHash("sankaku", id);
    // The lightweight post response may omit categorized credits/tags. Renew URLs without
    // replacing the saved descriptive metadata or changing collection membership/revision.
    public bool RefreshSavedMedia(CatalogItem item) => RefreshSavedMedia([item]);

    // A screen of saved works renews its links one by one. Collect them for a moment,
    // so they rewrite the library once. A link lost before that is simply renewed again.
    private readonly Dictionary<string, CatalogItem> renewedMedia = new(StringComparer.Ordinal);
    public void QueueSavedMedia(CatalogItem item)
    {
        lock (renewedMedia)
        {
            renewedMedia[item.Key] = item;
            if (renewedMedia.Count == 1) _ = Task.Delay(1500).ContinueWith(_ => FlushSavedMedia(), TaskScheduler.Default);
        }
    }
    public void FlushSavedMedia()
    {
        CatalogItem[] items;
        lock (renewedMedia) { items = renewedMedia.Values.ToArray(); renewedMedia.Clear(); }
        if (items.Length == 0) return;
        try { RefreshSavedMedia(items); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or InvalidDataException)
        { /* The cards already have the new links; only the saved copy stays older. */ }
    }

    private bool RefreshSavedMedia(CatalogItem[] items)
    {
        items = items.Where(item => item.Source == "sankaku" && SankakuApi.ValidId(item.Id)).ToArray();
        if (items.Length == 0) return false;
        var changed = savedWorks.RefreshOwnedMediaMetadata(items, UpdateMedia);
        lock (sync)
        {
            // Starred works live in a library of their own and show the same expired links.
            if (!Directory.Exists(FavoriteArtworksDirectory)) return changed;
            using var fileLock = AcquireFileLock(Path.Combine(directory, "favorite-artworks.lock"));
            return FavoriteArtworkLibrary.RefreshOwnedMediaMetadata(items, UpdateMedia) || changed;
        }
        static bool UpdateMedia(CatalogItem item, JsonObject saved)
        {
            var changed = false;
            if (saved["groupMembers"] is JsonArray members)
                foreach (var member in members.OfType<JsonObject>().Where(member => member["key"]?.GetValue<string>() == item.Key))
                    changed |= UpdateMedia(item, member);
            var direct = saved["key"]?.GetValue<string>() == item.Key;
            if (!direct && !changed && !SavedWorksStore.OwnsMediaRecord(saved, item.Key)) return false;
            var thumbnail = saved["thumbnail"]?.GetValue<string>() ?? "";
            if (item.Thumbnail.Length > 0 && (direct || thumbnail.Length == 0 ||
                CatalogService.SankakuMediaIdentity(thumbnail) == CatalogService.SankakuMediaIdentity(item.Thumbnail)) &&
                thumbnail != item.Thumbnail) { saved["thumbnail"] = item.Thumbnail; changed = true; }
            var fresh = item.Images.GroupBy(CatalogService.SankakuMediaIdentity)
                .ToDictionary(group => group.Key, group => group.Last());
            var previous = saved["images"]?.Deserialize<List<string>>(Json) ?? [];
            var images = previous.Select(url => fresh.GetValueOrDefault(CatalogService.SankakuMediaIdentity(url), url))
                .Concat(item.Images).Distinct().Take(100).ToList();
            if (!previous.SequenceEqual(images)) { saved["images"] = JsonSerializer.SerializeToNode(images, Json); changed = true; }
            if (saved["imageRecords"] is JsonArray records)
                foreach (var record in records.OfType<JsonObject>())
                {
                    var oldUrl = record["url"]?.GetValue<string>() ?? "";
                    if (fresh.TryGetValue(CatalogService.SankakuMediaIdentity(oldUrl), out var url) && url != oldUrl)
                    { record["url"] = url; changed = true; }
                }
            if (direct)
            {
                if (saved["requiresAuthentication"]?.GetValue<bool>() != item.RequiresAuthentication)
                { saved["requiresAuthentication"] = item.RequiresAuthentication; changed = true; }
                if ((saved["accessMessage"]?.GetValue<string>() ?? "") != item.AccessMessage)
                { saved["accessMessage"] = item.AccessMessage; changed = true; }
            }
            return changed;
        }
    }
}
