# DART for Android 0.1.17

- Bookmarks, Liked and Following open and refresh with much shorter pauses on large libraries, especially with content filters enabled.
- A dropped connection no longer silences a source for long. Refresh or a tap on the message retries at once, and the feed shows why a source is not answering. Limits set by the source itself are still respected.
- Rotating the screen keeps the open artwork, the current picture and the video position. A running import reports its result on the new screen.
- Tall pictures and strips load at a readable size, and zooming in reads the visible part from the original file.
- If the profile cannot be saved, for example because storage is full, DART says so, keeps the changes in memory and retries. Browsing no longer rewrites the profile after every loaded page.
- Profile export no longer fails over one long title or unusual author name. It lists what the format could not hold. Import accepts the author names used by the current Windows version and reports what did not fit.
- Saving a picture follows redirects of the allowed hosts and leaves no empty file after a failed download.
- Changing a filter or hiding a tag also updates the lists you return to with Back.

Profiles exported from this version can contain author names that Windows versions before 0.2.90 reject. Update DART for Windows to 0.2.90 before importing them.

Install this APK over the existing app to preserve the local profile. The Android in-app updater remains removed; use the ordinary release link in About for manual downloads.
