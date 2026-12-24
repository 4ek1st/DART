using ArtCatalog;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

// Browser storage belongs to an address, so the address has to survive a restart.
internal static class LocalPortFixtureTests
{
    private static void Expect(bool value, string message) { if (!value) throw new Exception("Local port: " + message); }
    private static async Task<(WebApplication App, Uri Address)> Start(int port)
    {
        var builder = WebApplication.CreateBuilder(); builder.Logging.ClearProviders();
        LocalPort.Listen(builder.WebHost, port);
        var app = builder.Build(); app.MapGet("/", () => "neutral");
        await app.StartAsync();
        return (app, new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single()));
    }

    internal static async Task RunAsync()
    {
        var root = Path.Combine(Path.GetTempPath(), "DART-port-" + Guid.NewGuid().ToString("N"));
        var profile = Path.Combine(root, "profile"); var copy = Path.Combine(root, "copy");
        Directory.CreateDirectory(profile); Directory.CreateDirectory(copy);
        try
        {
            Expect(LocalPort.Read(profile) == 0, "a new profile must let Windows choose");
            var first = await Start(LocalPort.Read(profile));
            LocalPort.Remember(profile, first.Address.Port);
            using var client = new HttpClient(); // Its open connection must not cost the next start its port.
            Expect(await client.GetStringAsync(first.Address) == "neutral", "the first start does not answer");
            await first.App.StopAsync(); await first.App.DisposeAsync();
            var second = await Start(LocalPort.Read(profile));
            Expect(second.Address == first.Address, "a restart must keep the address");

            var occupied = await Start(LocalPort.Read(profile));
            Expect(occupied.Address.Port is not 0 && occupied.Address != second.Address && await client.GetStringAsync(occupied.Address) == "neutral",
                "a taken port must fall back to a free one");
            await occupied.App.DisposeAsync(); await second.App.DisposeAsync();

            File.Copy(Path.Combine(profile, "local-port.json"), Path.Combine(copy, "local-port.json"));
            Expect(LocalPort.Read(copy) == 0, "a copied profile must not share the original's browser storage");
            foreach (var damaged in new[] { "", "{", "null", "{\"Port\":80}", "{\"Port\":99999}", "{\"Port\":\"text\"}" })
            {
                File.WriteAllText(Path.Combine(profile, "local-port.json"), damaged);
                Expect(LocalPort.Read(profile) == 0, "a damaged record must be ignored: " + damaged);
            }
            Console.WriteLine("Local port: stable restart, occupied fallback, copied profile and damaged record PASS");
        }
        finally { Directory.Delete(root, true); }
    }
}
