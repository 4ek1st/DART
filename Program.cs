using System.Diagnostics;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ArtCatalog;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        var serverOnly = args.Contains("--server-only", StringComparer.OrdinalIgnoreCase);
        var testDataDirectory = serverOnly ? Environment.GetEnvironmentVariable("ARTCATALOG_TEST_DATA_DIR") : null;
        var dataArgument = Array.FindIndex(args, value =>
            value.Equals("--data-dir", StringComparison.OrdinalIgnoreCase));
        var dataDirectory = dataArgument >= 0 && dataArgument + 1 < args.Length
            ? Path.GetFullPath(args[dataArgument + 1])
            : testDataDirectory;
        using var instance = serverOnly ? null : StartupProblem.Acquire(dataDirectory, ReportProblem);
        if (!serverOnly && instance is null) return;
        var root = AppContext.BaseDirectory;
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            Args = args,
            ContentRootPath = root,
            WebRootPath = EmbeddedFrontend.Resolve()
        });
        var profile = LocalStore.ResolveDirectory(dataDirectory);
        LocalPort.Listen(builder.WebHost, serverOnly ? 0 : LocalPort.Read(profile));
        // A page whose domain is re-pointed to this computer must not pass as DART's own page.
        builder.Configuration["AllowedHosts"] = "127.0.0.1";
        var store = serverOnly ? new LocalStore(dataDirectory) : StartupProblem.Open(dataDirectory, ReportProblem, deferLibrary: true);
        if (store is null) return;
        // A large library takes longer to read than the server and the window take
        // to open. Requests for it wait until it is there.
        var library = serverOnly ? Task.CompletedTask : Task.Run(store.OpenLibrary);
        var captureProtection = new ScreenCaptureProtection(store);
        builder.Services.AddSingleton(store);
        builder.Services.AddSingleton(captureProtection);
        builder.Services.AddSingleton<CatalogService>();
        var upscaleRoot = UpscaleStorage.DeviceRoot(dataDirectory,
            serverOnly, Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
        builder.Services.AddSingleton(new UpscaleComponent(Path.Combine(upscaleRoot, "component")));
        builder.Services.AddSingleton(provider => new ImageUpscaleService(Path.Combine(upscaleRoot, "cache"),
            provider.GetRequiredService<UpscaleComponent>()));
        var installationArgument = Array.IndexOf(args, "--installation-root");
        var installationRoot = installationArgument >= 0 && installationArgument + 1 < args.Length
            ? Path.GetFullPath(args[installationArgument + 1]) : null;
        builder.Services.AddSingleton(new ArtCatalog.Updates.UpdateService(installationRoot));
        var app = builder.Build();
        app.Lifetime.ApplicationStopping.Register(() =>
        {
            app.Services.GetRequiredService<ImageUpscaleService>().Dispose();
            var module = app.Services.GetRequiredService<UpscaleComponent>();
            module.CancelInstall();
            module.Completion.GetAwaiter().GetResult();
            module.Dispose();
        });
        app.UseDefaultFiles();
        UpdateEndpoints.Map(app);
        SourceStatusEndpoints.Map(app);
        ProfileTransferEndpoints.Map(app);
        UpscaleEndpoints.Map(app);
        app.UseStaticFiles(new StaticFileOptions
        {
            OnPrepareResponse = context =>
                context.Context.Response.Headers.CacheControl = "no-store"
        });

        app.MapGet("/api/search", async (HttpContext context, CatalogService catalog) =>
        {
            var query = context.Request.Query["q"].ToString().Trim();
            if (query.Length > 200) return Results.BadRequest(new { error = "Поисковый запрос слишком длинный." });
            var page = int.TryParse(context.Request.Query["page"], out var number)
                ? Math.Clamp(number, 0, CatalogService.MaxSearchPage) : 0;
            var sources = context.Request.Query["sources"].ToString()
                .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            if (sources.Any(source => !CatalogState.IsSupported(source))) return Results.BadRequest();
            var rating = context.Request.Query["rating"].ToString();
            var sort = context.Request.Query["sort"].ToString();
            var kind = context.Request.Query["kind"].ToString();
            var media = context.Request.Query["media"].ToString();
            var sourcePages = CatalogService.ParseSourcePages(context.Request.Query["pages"].ToString());
            return Results.Ok(await catalog.SearchAsync(query, page, sources, rating, sort, kind,
                context.RequestAborted, sourcePages, media));
        });

        app.MapGet("/api/tags", async (HttpContext context, CatalogService catalog) =>
        {
            var query = context.Request.Query["q"].ToString().Trim();
            if (query.Length > 50) return Results.BadRequest();
            return Results.Ok(await catalog.SearchTagsAsync(query, context.RequestAborted));
        });

        app.MapGet("/api/profile", async (HttpContext context, CatalogService catalog) =>
        {
            var source = context.Request.Query["source"].ToString();
            var artistId = context.Request.Query["artist"].ToString();
            var rating = context.Request.Query["rating"].ToString();
            var media = context.Request.Query["media"].ToString();
            var page = int.TryParse(context.Request.Query["page"], out var number)
                ? Math.Clamp(number, 0, 100) : 0;
            if (!CatalogState.IsSupported(source) || artistId.Length > 100) return Results.BadRequest();
            try
            {
                var profile = await catalog.GetProfileAsync(source, artistId, page,
                    rating, context.RequestAborted, media);
                return profile is null ? Results.NotFound() : Results.Ok(profile);
            }
            catch (DanbooruRequestException ex)
            {
                var retryAt = SourceAvailability.Default.GetRetryAt(source);
                if (ex.RetryAt is not null && (retryAt is null || ex.RetryAt > retryAt)) retryAt = ex.RetryAt;
                return Results.Json(new { error = ex.Message, retryAt = retryAt?.ToUnixTimeMilliseconds() }, statusCode: (int)ex.StatusCode);
            }
            catch (SourceWebsiteUnavailableException ex)
            {
                return Results.Json(new { error = "Источник временно недоступен. Повторим после паузы сайта.", retryAt = ex.RetryAt.ToUnixTimeMilliseconds() }, statusCode: 503);
            }
            catch (HttpRequestException ex) when (ex.StatusCode is not null && (int)ex.StatusCode >= 500 &&
                                                SourceAvailability.Default.GetRetryAt(source) is not null)
            {
                return Results.Json(new { error = $"Источник временно недоступен (HTTP {(int)ex.StatusCode}).", retryAt = SourceAvailability.Default.GetRetryAt(source)?.ToUnixTimeMilliseconds() }, statusCode: 503);
            }
            catch (Rule34RequestException ex)
            {
                var retryAt = ex.RetryAt;
                var websiteRetryAt = SourceAvailability.Default.GetRetryAt(source);
                if (retryAt is not null && websiteRetryAt > retryAt) retryAt = websiteRetryAt;
                return Results.Json(new { error = ex.Message, retryAt = retryAt?.ToUnixTimeMilliseconds() },
                    statusCode: retryAt is null ? 401 : 503);
            }
            catch (SankakuAccessException ex)
            {
                return Results.Json(new { error = ex.Message, authRequired = ex.LoginRequired }, statusCode: 401);
            }
            catch (OperationCanceledException) when (!context.RequestAborted.IsCancellationRequested)
            {
                return Results.Json(new { error = "Источник не ответил вовремя. Повторите запрос." }, statusCode: 504);
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or
                                       System.Text.Json.JsonException or InvalidOperationException)
            {
                return Results.Problem("Профиль сейчас недоступен.", statusCode: 502);
            }
        });

        app.MapGet("/api/detail", async (HttpContext context, CatalogService catalog, LocalStore store) =>
        {
            var source = context.Request.Query["source"].ToString();
            var id = context.Request.Query["id"].ToString();
            var mediaOnly = context.Request.Query["mediaOnly"].ToString();
            if (!CatalogState.IsSupported(source) || id.Length is < 1 or > 100)
                return Results.BadRequest(new { error = "Неверный идентификатор." });
            if (mediaOnly is not ("" or "true" or "false") ||
                mediaOnly == "true" && source == "sankaku" && !SankakuApi.ValidId(id))
                return Results.BadRequest(new { error = "Неверный идентификатор." });
            try
            {
                var item = mediaOnly == "true"
                    ? await catalog.GetMediaDetailAsync(source, id, context.RequestAborted)
                    : await catalog.GetDetailAsync(source, id, context.RequestAborted);
                if (item is not null)
                {
                    try { if (mediaOnly == "true" && source == "sankaku") store.QueueSavedMedia(item);
                        else store.RefreshSavedMetadata(item); }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or
                                                   System.Text.Json.JsonException)
                    {
                        // A metadata cache write must not prevent opening the artwork.
                    }
                }
                return item is null ? Results.NotFound() : Results.Ok(item);
            }
            catch (DanbooruRequestException ex)
            {
                var retryAt = SourceAvailability.Default.GetRetryAt(source);
                if (ex.RetryAt is not null && (retryAt is null || ex.RetryAt > retryAt)) retryAt = ex.RetryAt;
                return Results.Json(new { error = ex.Message, retryAt = retryAt?.ToUnixTimeMilliseconds() }, statusCode: (int)ex.StatusCode);
            }
            catch (SourceWebsiteUnavailableException ex)
            {
                return Results.Json(new { error = "Источник временно недоступен. Повторим после паузы сайта.", retryAt = ex.RetryAt.ToUnixTimeMilliseconds() }, statusCode: 503);
            }
            catch (HttpRequestException ex) when (ex.StatusCode is not null && (int)ex.StatusCode >= 500 &&
                                                SourceAvailability.Default.GetRetryAt(source) is not null)
            {
                return Results.Json(new { error = $"Источник временно недоступен (HTTP {(int)ex.StatusCode}).", retryAt = SourceAvailability.Default.GetRetryAt(source)?.ToUnixTimeMilliseconds() }, statusCode: 503);
            }
            catch (Rule34RequestException ex)
            {
                var retryAt = ex.RetryAt;
                var websiteRetryAt = SourceAvailability.Default.GetRetryAt(source);
                if (retryAt is not null && websiteRetryAt > retryAt) retryAt = websiteRetryAt;
                return Results.Json(new { error = ex.Message, retryAt = retryAt?.ToUnixTimeMilliseconds() },
                    statusCode: retryAt is null ? 401 : 503);
            }
            catch (SankakuAccessException ex)
            {
                return Results.Json(new { error = ex.Message, authRequired = ex.LoginRequired }, statusCode: 401);
            }
            catch (OperationCanceledException) when (!context.RequestAborted.IsCancellationRequested)
            {
                return Results.Json(new { error = "Источник не ответил вовремя. Повторите запрос." }, statusCode: 504);
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or
                                       System.Text.Json.JsonException or InvalidOperationException)
            {
                return Results.Problem("Источник сейчас недоступен.", statusCode: 502);
            }
        });

        app.MapGet("/api/bookmarks", async (HttpContext context, LocalStore store) =>
        {
            var snapshot = store.GetSavedWorksJsonSnapshot("bookmarks");
            context.Response.Headers["X-DART-Saved-Revision"] = snapshot.Revision;
            context.Response.ContentType = "application/json; charset=utf-8";
            context.Response.ContentLength = snapshot.Json.Length;
            await context.Response.Body.WriteAsync(snapshot.Json, context.RequestAborted);
        });
        app.MapGet("/api/likes", async (HttpContext context, LocalStore store) =>
        {
            var snapshot = store.GetSavedWorksJsonSnapshot("likes");
            context.Response.Headers["X-DART-Saved-Revision"] = snapshot.Revision;
            context.Response.ContentType = "application/json; charset=utf-8";
            context.Response.ContentLength = snapshot.Json.Length;
            await context.Response.Body.WriteAsync(snapshot.Json, context.RequestAborted);
        });
        FavoriteEndpoints.Map(app, IsSameOrigin);
        ArtworkActionEndpoints.Map(app, IsSameOrigin);
        app.MapGet("/api/favorite-tags", (LocalStore store) =>
            Results.Ok(store.GetFavoriteTags()));
        app.MapPost("/api/favorite-tags", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            if (context.Request.ContentLength is > 1_000) return Results.StatusCode(413);
            FavoriteTagUpdate? update;
            try { update = await context.Request.ReadFromJsonAsync<FavoriteTagUpdate>(
                context.RequestAborted); }
            catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
            var tag = update?.Tag?.Trim().ToLowerInvariant().Normalize(
                System.Text.NormalizationForm.FormKC) ?? "";
            if (update?.Favorite is null || update.Kind is not (null or "character" or "tag") || tag.Length is < 1 or > 100 ||
                tag.StartsWith('-') || tag.Any(char.IsWhiteSpace) ||
                tag.Any(char.IsControl)) return Results.BadRequest();
            var tags = update.Kind is null ? store.SetFavoriteTag(tag, update.Favorite.Value) :
                store.SetFavoriteEntity(tag, update.Kind, update.Favorite.Value);
            return tags is null ? Results.Conflict() : Results.Ok(tags);
        });
        app.MapGet("/api/client-state", (LocalStore store) =>
            Results.Content(store.GetClientStateJson(), "application/json"));
        app.MapGet("/api/recommendation-tag-preferences", (LocalStore store) =>
            Results.Ok(store.GetRecommendationTagPreferences()));
        app.MapPost("/api/recommendation-tag-preferences", async (
            HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            if (context.Request.ContentLength is > 4096) return Results.StatusCode(413);
            RecommendationTagPreferenceUpdate? update;
            try
            {
                update = await context.Request.ReadFromJsonAsync<RecommendationTagPreferenceUpdate>(
                    cancellationToken: context.RequestAborted);
            }
            catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
            if (update?.Tag is null || update.Mode is not ("priority" or "disabled" or "normal"))
                return Results.BadRequest();
            var tag = System.Text.RegularExpressions.Regex.Replace(
                update.Tag.Normalize(System.Text.NormalizationForm.FormKC)
                    .ToLowerInvariant().Replace('_', ' ').Replace(':', ' '),
                @"\s+", " ").Trim();
            if (tag.Length is < 1 or > 100) return Results.BadRequest();
            update.Tag = tag;
            return Results.Ok(store.UpdateRecommendationTagPreference(update));
        });
        app.MapPost("/api/client-state", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            const int maxClientStateBytes = 16 * 1024 * 1024;
            if (context.Request.ContentLength is > maxClientStateBytes) return Results.StatusCode(413);
            using var payload = new MemoryStream();
            var buffer = new byte[64 * 1024];
            while (true)
            {
                var count = await context.Request.Body.ReadAsync(buffer.AsMemory(), context.RequestAborted);
                if (count == 0) break;
                if (payload.Length + count > maxClientStateBytes) return Results.StatusCode(413);
                payload.Write(buffer, 0, count);
            }
            payload.Position = 0;
            using var reader = new StreamReader(payload);
            var raw = await reader.ReadToEndAsync(context.RequestAborted);
            try
            {
                using var parsed = System.Text.Json.JsonDocument.Parse(raw);
                if (parsed.RootElement.ValueKind != System.Text.Json.JsonValueKind.Object)
                    return Results.BadRequest();
            }
            catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
            store.UpdateClientStateJson(raw);
            return Results.Ok();
        });
        app.MapPost("/api/bookmarks", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            var item = await context.Request.ReadFromJsonAsync<CatalogItem>(context.RequestAborted);
            if (item is null || !CatalogService.IsValidItem(item)) return Results.BadRequest();
            return Results.Ok(store.ChangeSavedWork("bookmarks", item, ensureSaved: false));
        });
        app.MapPost("/api/likes", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            var item = await context.Request.ReadFromJsonAsync<CatalogItem>(context.RequestAborted);
            if (item is null || !CatalogService.IsValidItem(item)) return Results.BadRequest();
            return Results.Ok(store.ChangeSavedWork("likes", item, ensureSaved: false));
        });
        app.MapPut("/api/likes", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            var item = await context.Request.ReadFromJsonAsync<CatalogItem>(context.RequestAborted);
            if (item is null || !CatalogService.IsValidItem(item)) return Results.BadRequest();
            return Results.Ok(store.ChangeSavedWork("likes", item, ensureSaved: true));
        });

        app.MapPost("/api/grouping/repair", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            if (context.Request.ContentLength is > 1_000_000) return Results.StatusCode(413);
            var update = await context.Request.ReadFromJsonAsync<GroupRepairUpdate>(context.RequestAborted);
            if (update is null || update.Expected is null || update.Groups is null ||
                !CatalogService.IsValidItem(update.Expected) || update.Groups.Count is < 1 or > 100 ||
                update.Groups.Any(item => item is null || !CatalogService.IsValidItem(item) || item.GroupMembers is null || item.GroupMembers.Count > 100 ||
                    item.GroupMembers.Any(member => member is null || member.GroupMembers is null || member.GroupMembers.Count != 0 || !CatalogService.IsValidItem(member))))
                return Results.BadRequest();
            try { return Results.Ok(store.ChangeSavedGroup(update.Expected, update.Groups)); }
            catch (InvalidDataException) { return Results.BadRequest(); }
        });

        app.MapGet("/api/follows/cache", (string? rating, LocalStore store) =>
            rating is "general" or "explicit" or "all" or "questionable" or "explicit-only"
                ? Results.Content(store.GetFollowFeedCacheJson(rating), "application/json")
                : Results.BadRequest());
        app.MapPost("/api/follows/cache", async (string? rating, HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            if (rating is not ("general" or "explicit" or "all" or "questionable" or "explicit-only")) return Results.BadRequest();
            if (context.Request.ContentLength is > 4_000_000) return Results.StatusCode(413);
            using var reader = new StreamReader(context.Request.Body);
            var raw = await reader.ReadToEndAsync(context.RequestAborted);
            if (raw.Length > 4_000_000) return Results.StatusCode(413);
            try { return store.UpdateFollowFeedCacheJson(rating, raw)
                ? Results.Ok(new { saved = true }) : Results.BadRequest(); }
            catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
        });
        app.MapGet("/api/follows", (LocalStore store) => Results.Ok(store.GetFollows()));
        app.MapPost("/api/follows", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            var follow = await context.Request.ReadFromJsonAsync<FollowRequest>(context.RequestAborted);
            if (follow is null || !CatalogService.IsValidFollow(follow)) return Results.BadRequest();
            return Results.Ok(new { following = store.ToggleFollow(follow) });
        });
        app.MapPost("/api/follows/gelbooru-tag", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            var update = await context.Request.ReadFromJsonAsync<FollowTagUpdate>(context.RequestAborted);
            if (update?.Key is not { Length: > 0 and <= 220 } || update.Tag is null ||
                update.Tag.Length > 100) return Results.BadRequest();
            var tag = update.Tag.Trim().Replace(' ', '_');
            if (tag.Length > 0 && !CatalogService.ValidArtistTag(tag)) return Results.BadRequest();
            return store.SetGelbooruTag(update.Key, tag)
                ? Results.Ok(store.GetFollows()) : Results.NotFound();
        });
        app.MapPost("/api/follows/seen", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            var update = await context.Request.ReadFromJsonAsync<FollowSeenRequest>(
                context.RequestAborted);
            if (update?.Keys is null || update.WorkKeys is null ||
                update.Keys.Count > 200 || update.WorkKeys.Count > 200 ||
                update.Keys.Any(key => key is null || key.Length is < 1 or > 220) ||
                update.WorkKeys.Any(entry => !update.Keys.Contains(entry.Key) ||
                    entry.Value is null || entry.Value.Count > 100 ||
                    entry.Value.Any(key => key is null || key.Length is < 1 or > 250)) ||
                update.Rating is not ("general" or "explicit" or "all"))
                return Results.BadRequest();
            store.MarkFollowsSeen(update);
            // The page has just named these works. The full list holds the history of every
            // followed artist and would be read, sent and parsed again after each batch.
            return Results.Ok(new { seen = true });
        });

        app.MapGet("/api/settings", (LocalStore store) => Results.Ok(store.GetPublicSettings()));
        app.MapPost("/api/sankaku/login", async (HttpContext context, LocalStore store, CatalogService catalog) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            if (context.Request.ContentLength is > 8_000) return Results.StatusCode(413);
            SankakuLoginRequest? login;
            try { login = await context.Request.ReadFromJsonAsync<SankakuLoginRequest>(context.RequestAborted); }
            catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
            if (login?.Login is null || login.Password is null) return Results.BadRequest();
            try
            {
                await catalog.LoginSankakuAsync(login.Login, login.Password, context.RequestAborted);
                catalog.ClearSearchCache();
                return Results.Ok(store.GetPublicSettings());
            }
            catch (InvalidOperationException ex) { return Results.BadRequest(new { error = ex.Message }); }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
            { return Results.Json(new { error = "Сервис входа Sankaku сейчас недоступен. Повторите позже." }, statusCode: 502); }
        });
        app.MapPost("/api/sankaku/logout", async (HttpContext context, LocalStore store, CatalogService catalog) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            await catalog.LogoutSankakuAsync(context.RequestAborted);
            catalog.ClearSearchCache();
            return Results.Ok(store.GetPublicSettings());
        });
        app.MapGet("/api/content-preferences", (LocalStore store) =>
            Results.Ok(store.GetContentPreferences()));
        app.MapPost("/api/curation-preferences", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            if (context.Request.ContentLength is > 2_000) return Results.StatusCode(413);
            CurationPreferencesUpdate? update;
            try { update = await context.Request.ReadFromJsonAsync<CurationPreferencesUpdate>(context.RequestAborted); }
            catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
            if (update is null || update.Enabled is null && update.Popularity is null &&
                update.Personal is null && update.Freshness is null && update.Resolution is null)
                return Results.BadRequest();
            return Results.Ok(store.UpdateCurationPreferences(update));
        });
        app.MapGet("/api/privacy", (ScreenCaptureProtection protection) =>
            Results.Ok(protection.Status()));
        app.MapPost("/api/privacy", async (HttpContext context, ScreenCaptureProtection protection) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            if (context.Request.ContentLength is > 1_000) return Results.StatusCode(413);
            ScreenCaptureUpdate? update;
            try { update = await context.Request.ReadFromJsonAsync<ScreenCaptureUpdate>(context.RequestAborted); }
            catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
            if (update?.HideFromScreenCapture is not bool enabled) return Results.BadRequest();
            var status = await protection.ChangeAsync(enabled);
            return Results.Json(status, statusCode: status.Requested == enabled &&
                status.Active == enabled && status.Error is null ? 200 : 409);
        });
        app.MapGet("/api/viewed-identities", (LocalStore store) =>
            Results.Ok(store.GetViewedTokens()));
        app.MapPost("/api/viewed-identities", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            if (context.Request.ContentLength is > 20_000) return Results.StatusCode(413);
            List<string>? tokens;
            try { tokens = await context.Request.ReadFromJsonAsync<List<string>>(context.RequestAborted); }
            catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
            if (tokens is null || tokens.Count is < 1 or > 200 ||
                tokens.Any(token => token is null || token.Length is < 5 or > 250 ||
                    !(new[] { "key:", "group:", "hash:" }.Any(prefix =>
                        token.StartsWith(prefix, StringComparison.Ordinal)) ||
                      System.Text.RegularExpressions.Regex.IsMatch(token,
                          @"^original:(?:x-status:\d{5,25}|deviantart-art:\d{5,15}|discord-attachment:\d{5,25}:\d{5,25})$")) ||
                    token.Any(char.IsControl))) return Results.BadRequest();
            store.AddViewedTokens(tokens);
            return Results.Ok(new { saved = tokens.Count });
        });
        app.MapPost("/api/hidden-authors", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            if (context.Request.ContentLength is > 5_000) return Results.StatusCode(413);
            HiddenAuthorUpdate? update;
            try { update = await context.Request.ReadFromJsonAsync<HiddenAuthorUpdate>(context.RequestAborted); }
            catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
            var author = update?.Author;
            if (update?.Hidden is null || author?.Source is not ("artist" or "danbooru" or "gelbooru" or "rule34" or "sankaku") ||
                author.ArtistId is not { Length: > 0 and <= 100 } || author.ArtistId.Any(char.IsControl) ||
                author.Name is null || author.Name.Length > 200 || author.Name.Any(char.IsControl)) return Results.BadRequest();
            author.ArtistId = System.Text.RegularExpressions.Regex.Replace(
                author.ArtistId.Normalize(System.Text.NormalizationForm.FormKC).Trim().ToLowerInvariant(), @"\s+", "_");
            if (author.ArtistId.Length is < 1 or > 100 || author.ArtistId.StartsWith('-')) return Results.BadRequest();
            if (string.IsNullOrWhiteSpace(author.Name)) author.Name = author.ArtistId.Replace('_', ' ');
            var preferences = store.SetHiddenAuthor(author, update.Hidden.Value);
            return preferences is null ? Results.Conflict() : Results.Ok(preferences);
        });
        app.MapPost("/api/content-preferences", async (HttpContext context, LocalStore store) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            // An imported phone profile may bring up to 1000 excluded tags, and the form always sends them all.
            if (context.Request.ContentLength is > 600_000) return Results.StatusCode(413);
            ContentPreferencesUpdate? preferences;
            try { preferences = await context.Request.ReadFromJsonAsync<ContentPreferencesUpdate>(
                context.RequestAborted); }
            catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
            if (preferences?.AiMode is not ("all" or "generated" or "generated-and-assisted") ||
                preferences.AttributionPriority is not ("creator" or "original" or "uploader") ||
                preferences.ExcludedTags is null || preferences.ExcludedTags.Count > 1000 ||
                preferences.ExcludedTags.Any(tag => tag is null || tag.Length is < 1 or > 100 ||
                    tag.Any(char.IsControl))) return Results.BadRequest();
            return Results.Ok(store.UpdateContentPreferences(preferences));
        });
        app.MapPost("/api/settings", async (HttpContext context, LocalStore store, CatalogService catalog) =>
        {
            if (!IsSameOrigin(context.Request)) return Results.StatusCode(403);
            var settings = await context.Request.ReadFromJsonAsync<SettingsUpdate>(context.RequestAborted);
            if (settings is null || settings.UserId is null || settings.ApiKey is null ||
                settings.UserId.Length > 100 || settings.ApiKey.Length > 300 ||
                settings.Rule34UserId?.Length > 100 || settings.Rule34ApiKey?.Length > 300)
                return Results.BadRequest();
            store.UpdateSettings(settings);
            catalog.ClearSearchCache();
            return Results.Ok(store.GetPublicSettings());
        });

        app.MapGet("/api/image", async (HttpContext context, CatalogService catalog) =>
        {
            var url = context.Request.Query["url"].ToString();
            await catalog.WriteImageAsync(url, context);
        });

        app.MapMethods("/api/video", ["GET", "HEAD"], async (HttpContext context, CatalogService catalog) =>
        {
            await catalog.WriteVideoAsync(context.Request.Query["url"].ToString(), context);
        });

        app.MapMethods("/api/video-preview", ["GET", "HEAD"], async (HttpContext context, CatalogService catalog) =>
        {
            await catalog.WriteVideoPreviewAsync(context.Request.Query["url"].ToString(),
                context.Request.Query["session"].ToString(), context);
        });

        app.StartAsync().GetAwaiter().GetResult();
        var address = app.Services.GetRequiredService<IServer>().Features
            .Get<IServerAddressesFeature>()?.Addresses.FirstOrDefault();
        if (address is null) throw new InvalidOperationException("Local server did not start.");

        if (serverOnly)
        {
            Console.WriteLine(address);
            app.WaitForShutdownAsync().GetAwaiter().GetResult();
        }
        else
        {
            LocalPort.Remember(profile, new Uri(address).Port);
            ApplicationConfiguration.Initialize();
            ArtCatalog.Updates.ShortcutIcons.Refresh(installationRoot, Environment.ProcessPath);
            var form = new CatalogForm(address, captureProtection, language: store.GetContentPreferences().Language);
            StartupProblem.StopWithoutLibrary(form, library, dataDirectory, ReportProblem);
            instance!.Listen(form.BringForward);
            _ = Task.Run(app.Services.GetRequiredService<ArtCatalog.Updates.UpdateService>().CleanStaging);
            Application.Run(form);
        }
        app.StopAsync().GetAwaiter().GetResult();
        store.FlushSavedMedia();
    }

    private static void ReportProblem(string message)
    {
        Environment.ExitCode = 1;
        MessageBox.Show(message, "DART — Discover Art", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    private static bool IsSameOrigin(HttpRequest request)
    {
        var origin = request.Headers.Origin.ToString();
        return string.Equals(origin, $"{request.Scheme}://{request.Host}",
            StringComparison.OrdinalIgnoreCase);
    }
}

internal sealed class CatalogForm : Form
{
    private readonly WebView2 webView = new() { Dock = DockStyle.Fill };
    private readonly Uri home;
    private readonly string userDataDirectory;
    private bool closeRequested, closeAllowed;
    private TaskCompletionSource<bool>? closeFlush;
    // Native, because a stuck or crashed page cannot show the question itself.
    internal Func<bool> ConfirmUnsavedClose { get; set; }
    protected override CreateParams CreateParams
    {
        get { var parameters = base.CreateParams; parameters.Style &= ~0x00C00000; return parameters; }
    }

    public CatalogForm(string address, ScreenCaptureProtection captureProtection,
        string? webViewDataDirectory = null, string language = "en")
    {
        captureProtection.Attach(this);
        ConfirmUnsavedClose = () => MessageBox.Show(this, language switch
            {
                "ru" => "DART не удалось сохранить открытые вкладки и недавние изменения. Если закрыть программу сейчас, они могут пропасть.\n\nЗакрыть без сохранения?",
                "de" => "DART konnte die offenen Tabs und die letzten Änderungen nicht speichern. Beim Schließen können sie verloren gehen.\n\nOhne Speichern schließen?",
                _ => "DART could not save your open tabs and recent changes. They may be lost if you close it now.\n\nClose without saving?"
            }, "DART — Discover Art", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        home = new Uri(address);
        userDataDirectory = webViewDataDirectory ?? Path.Combine(Environment.GetFolderPath(
            Environment.SpecialFolder.LocalApplicationData), "ArtCatalog", "WebView2");
        Text = "DART — Discover Art";
        var assembly = typeof(CatalogForm).Assembly;
        var iconResource = assembly.GetManifestResourceNames().Single(name =>
            name.Replace('\\', '/') == "ArtCatalogFrontend/brand/dart.ico");
        using (var stream = assembly.GetManifestResourceStream(iconResource)!)
        using (var embeddedIcon = new Icon(stream))
        {
            var windowIcon = (Icon)embeddedIcon.Clone();
            Icon = windowIcon;
            FormClosed += (_, _) => windowIcon.Dispose();
        }
        Width = 1450;
        Height = 900;
        MinimumSize = new Size(840, 570);
        BackColor = Color.FromArgb(24, 24, 24);
        HandleCreated += (_, _) =>
        {
            WindowChrome.Apply(Handle);
            captureProtection.HandleCreated(Handle);
        };
        HandleDestroyed += (_, _) => captureProtection.HandleDestroyed();
        FormClosed += (_, _) => captureProtection.Detach(this);
        Resize += (_, _) => PublishWindowState();
        Controls.Add(webView);
        Shown += async (_, _) => await InitializeAsync();
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr window, int command);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);

    // Called when DART is started again with this profile. False while there is no window to show.
    internal bool BringForward()
    {
        if (!IsHandleCreated || IsDisposed) return false;
        try
        {
            Invoke(() =>
            {
                if (WindowState == FormWindowState.Minimized) ShowWindow(Handle, 9 /* SW_RESTORE keeps a maximized window maximized */);
                Activate(); SetForegroundWindow(Handle);
            });
            return true;
        }
        catch (Exception error) when (error is InvalidOperationException or ObjectDisposedException) { return false; }
    }

    private async Task InitializeAsync()
    {
        try
        {
            Directory.CreateDirectory(userDataDirectory);
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: userDataDirectory);
            await webView.EnsureCoreWebView2Async(environment);
            webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
            webView.CoreWebView2.Settings.IsNonClientRegionSupportEnabled = true;
            webView.CoreWebView2.WebMessageReceived += (_, e) =>
            {
                if (!Uri.TryCreate(e.Source, UriKind.Absolute, out var source) ||
                    source.GetLeftPart(UriPartial.Authority) != home.GetLeftPart(UriPartial.Authority)) return;
                try
                {
                    using var message = System.Text.Json.JsonDocument.Parse(e.WebMessageAsJson);
                    if (message.RootElement.GetProperty("type").GetString() == "session-flushed")
                    {
                        closeFlush?.TrySetResult(message.RootElement.GetProperty("saved").GetBoolean());
                        return;
                    }
                    if (message.RootElement.GetProperty("type").GetString() != "window-command") return;
                    switch (message.RootElement.GetProperty("command").GetString())
                    {
                        case "minimize": WindowState = FormWindowState.Minimized; break;
                        case "maximize": WindowState = WindowState == FormWindowState.Maximized
                            ? FormWindowState.Normal : FormWindowState.Maximized; break;
                        case "close": Close(); break;
                    }
                }
                catch (Exception ex) when (ex is System.Text.Json.JsonException or KeyNotFoundException or InvalidOperationException) { }
            };
            webView.CoreWebView2.NavigationCompleted += (_, _) => PublishWindowState();
            webView.CoreWebView2.NavigationStarting += (_, e) =>
            {
                if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var target) ||
                    !string.Equals(target.GetLeftPart(UriPartial.Authority),
                        home.GetLeftPart(UriPartial.Authority), StringComparison.OrdinalIgnoreCase))
                {
                    e.Cancel = true;
                    OpenExternal(e.Uri);
                }
            };
            webView.CoreWebView2.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                OpenExternal(e.Uri);
            };
            webView.Source = home;
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, $"Не удалось запустить WebView2.\n\n{ex.Message}",
                "DART — Discover Art", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private void PublishWindowState()
    {
        if (webView.CoreWebView2 is null || IsDisposed) return;
        webView.CoreWebView2.PostWebMessageAsJson(System.Text.Json.JsonSerializer.Serialize(new
            { type = "window-state", maximized = WindowState == FormWindowState.Maximized }));
    }

    // One limit covers both steps: a stuck or crashed page may never complete the script call.
    internal static async Task<bool> SessionSavedAsync(Func<Task> requestFlush, Task<bool> reply, TimeSpan limit)
    {
        async Task<bool> Flush() { await requestFlush(); return await reply; }
        try { return await Flush().WaitAsync(limit); }
        catch (Exception error) when (error is TimeoutException or InvalidOperationException or
            System.Runtime.InteropServices.COMException) { return false; }
    }

    protected override async void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (closeAllowed || webView.CoreWebView2 is null || e.CloseReason != CloseReason.UserClosing) return;
        e.Cancel = true;
        if (closeRequested) return;
        closeRequested = true;
        var flush = closeFlush = new(TaskCreationOptions.RunContinuationsAsynchronously);
        closeAllowed = await SessionSavedAsync(() => webView.CoreWebView2.ExecuteScriptAsync("Promise.resolve(typeof flushClientState === 'function' ? flushClientState() : true).then(saved => chrome.webview.postMessage({type:'session-flushed',saved:!!saved})).catch(() => chrome.webview.postMessage({type:'session-flushed',saved:false}))"),
            flush.Task, TimeSpan.FromSeconds(10)) || ConfirmUnsavedClose();
        closeRequested = false;
        if (closeAllowed) Close();
    }

    private static void OpenExternal(string? raw)
    {
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var uri) || uri.Scheme != "https") return;
        if (uri.UserInfo.Length > 0 || !CatalogService.IsAllowedSourceHost(uri.Host) &&
            !uri.Host.Equals("sankaku.app", StringComparison.OrdinalIgnoreCase)) return;
        try { Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception) { }
    }
}
