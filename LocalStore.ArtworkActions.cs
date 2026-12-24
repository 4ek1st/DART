using System.Text.Json;
using System.Text.Json.Nodes;

namespace ArtCatalog;

public sealed class HiddenArtworkUpdate
{
    public CatalogItem Item { get; set; } = new();
    public bool Hidden { get; set; }
}

internal sealed partial class LocalStore
{
    private SavedWorksStore? hiddenArtworkLibrary;
    private SavedWorksStore HiddenArtworkLibrary
    {
        get
        {
            if (hiddenArtworkLibrary is not null) return hiddenArtworkLibrary;
            var owned = Path.Combine(directory, "hidden-artworks-v1");
            Directory.CreateDirectory(owned);
            return hiddenArtworkLibrary = new SavedWorksStore(owned);
        }
    }
    public List<CatalogItem> GetHiddenArtworks() { lock (sync) return HiddenArtworkLibrary.Get("bookmarks"); }
    private static bool IsHiddenArtwork(SavedWorksStore library, CatalogItem item) => library.FindMatchingKeys("bookmarks",
        FavoriteArtworkTokens(JsonSerializer.SerializeToNode(item, FavoriteJson)!.AsObject()).ToHashSet(StringComparer.Ordinal), FavoriteArtworkTokens).Count > 0;
    public SavedArtworkChange? SetHiddenArtwork(CatalogItem item, bool hidden)
    {
        if (item is null || item.Id is not { Length: > 0 and <= 100 } || item.Key != item.Source + ":" + item.Id ||
            item.Title is null || item.Thumbnail is null || item.GroupKey is null || item.PixivGroupKey is null ||
            item.Images is null || item.Images.Any(url => url is null) || item.MemberKeys is not { Count: <= 1000 } ||
            item.Tags is not { Count: <= 2000 } || item.AllTags is not { Count: <= 2000 } ||
            !CatalogService.IsValidItem(item)) throw new ArgumentException("Invalid artwork.");
        lock (sync)
        {
            using var fileLock = AcquireFileLock(Path.Combine(directory, "hidden-artworks.lock"));
            var library = HiddenArtworkLibrary;
            // A work that is already hidden through a copy stays a success at the limit.
            if (hidden && library.Count("bookmarks") >= 5000 && !IsHiddenArtwork(library, item)) return null;
            return ChangeArtworkLibrary(library, item, hidden);
        }
    }
}
