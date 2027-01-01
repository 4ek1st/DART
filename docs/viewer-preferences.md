# NSFW rating selection, video sound and viewer wheel

Right-click an NSFW mode button to enable Q and NSFW independently. The same
menu is available on Home, Search, Recommendations, Following and artist
profiles, including Shift+F10/Context Menu, arrow keys and Escape. Both choices
start enabled. Disabling both produces an explicit empty state and stops catalog
requests and delayed retries. The selection applies only to NSFW mode.

Preferences belong to the Windows viewer session and persist through the
profile-backed client-state writer. Changing a rating resets only adult feeds
and their detached navigation sources. Following uses separate preview cache
partitions for the selected ratings while retaining its existing adult seen
state. Provider pages continue advancing by received records, including pages
whose records are all excluded by the chosen rating.

Settings > Appearance > Video playback contains **Open videos with sound**.
Silent playback remains the default. The preference applies to artwork pages,
Space preview and fullscreen. Hover samples remain silent. Manual mute changes
remain effective in the current player, including ordinary rerenders and signed
URL renewal. Opening another video reapplies the saved default.

An artwork page with several videos loads and plays only those on screen. A
player that is scrolled away pauses and continues from the same position when it
returns. With sound enabled only one of them starts by itself at a time; a player
in native fullscreen or picture-in-picture goes on. A page with a single video
keeps playing it while the page is scrolled.

## Mouse wheel and tall pictures

Settings > Appearance > **Mouse wheel in the viewer** selects what the wheel does
in Space preview and fullscreen: zoom (the default) or turn pages. The choice
applies equally to artworks with one page and with several; the wheel never
switches meaning with the page count. Shift gives the other action, Ctrl and
pinch always zoom, and a zoomed picture pans in the page mode. W/S, the vertical
arrow keys and the page panel turn pages in both modes.

A picture at least 2.5 times taller than wide that would be narrower than 480
pixels opens at a readable width, from its top. The wheel, dragging, W/S and the
vertical arrows scroll it; Ctrl or Shift + wheel and the buttons zoom.

## Verification

- `node --test --test-concurrency=1 tests/*.test.cjs` (expand the glob in PowerShell).
- `dotnet run --project tests/Rule34FixtureTests.csproj --no-restore`.
- `tests/browser/viewer-preferences.cjs`, with `DART_PLAYWRIGHT_PATH` and
  `DART_BROWSER_EXE` pointing to installed Playwright and Edge. This fixture uses
  a private HTTP server, a synthetic profile and a generated audiovisual WebM,
  at 2560x1440 with the browser's normal autoplay policy. It checks actual mouse
  and keyboard interactions, both audio defaults, native player controls and
  session reload. It never opens the user's installed window.
- Android runtime code is unchanged. The shared catalog's provenance fixture and
  its pinned test hash were regenerated; `:app:testDebugUnitTest` checks existing
  native behavior against those fixtures.

Browser fixtures validate filtering and playback controls independently of live
provider availability. Native provider fixtures cover the four catalog mappings,
precise rating requests, raw-page continuation, cache separation and persistence.
