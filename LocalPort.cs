using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;

namespace ArtCatalog;

// The browser keeps thumbnails and the safety copy of unsaved state for one
// address, port included. Reuse the profile's last port so both survive a restart.
internal static class LocalPort
{
    private sealed record Saved(int Port, string Profile);
    private static string PathFor(string profile) => Path.Combine(profile, "local-port.json");

    // Zero lets Windows choose. A copied profile folder must not share the original's browser storage.
    internal static int Read(string profile)
    {
        try
        {
            return JsonSerializer.Deserialize<Saved>(File.ReadAllText(PathFor(profile))) is { Port: > 1024 and <= 65535 } saved &&
                saved.Profile == SingleInstance.Id(profile) ? saved.Port : 0;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { return 0; }
    }

    internal static void Remember(string profile, int port)
    {
        if (Read(profile) == port) return;
        try { File.WriteAllText(PathFor(profile), JsonSerializer.Serialize(new Saved(port, SingleInstance.Id(profile)))); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { /* Only the browser cache starts cold next time. */ }
    }

    internal static void Listen(IWebHostBuilder host, int port)
    {
        host.ConfigureKestrel(options => options.Listen(IPAddress.Loopback, port));
        host.UseSockets(options => options.CreateBoundListenSocket = Bind);
    }

    // Another program may hold or reserve the remembered port; any free one still works.
    private static Socket Bind(EndPoint address)
    {
        var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp);
        try { socket.Bind(address); return socket; }
        catch (SocketException) when (address is IPEndPoint { Port: not 0 }) { }
        catch { socket.Dispose(); throw; }
        socket.Dispose();
        return Bind(new IPEndPoint(((IPEndPoint)address).Address, 0));
    }
}
