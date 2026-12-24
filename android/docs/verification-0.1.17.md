# Android 0.1.17 verification

Scope: reliability, large libraries, interrupted connections, screen rotation, tall pictures, picture saving and profile transfer. Package and signing identity are preserved. The in-app updater remains absent.

Checks ran on an owned hidden API35 ArtCatalogQA emulator, started read-only, with neutral fixtures. The personal phone and profile were not used.

309 unit tests ran and 308 passed. The one failure is `DesktopConformanceTest.nativeRecommendationsMatchCanonicalDesktopFixtures`, case "local prevalence calibration". It also fails before these changes: the desktop ranking changed in 5995c6f and e64b430 and the Android recommendations have not followed yet, so their order differs slightly from the desktop. Because of this failure `build-apk.ps1` stops, and the release was built with the same Gradle tasks, alignment and signing steps run separately. Any other failure would have stopped that build. Release lint reports 0 errors and 29 warnings.

Emulator timings with 3000 bookmarks and 3263 likes, median longest main-thread pause with the AI filter enabled: first visit to Bookmarks 1903 ms before and 98 ms after, Liked 1704 ms before and 46 ms after. These are controlled emulator observations, not phone benchmarks.

A profile exported by the Android code, including author names with + ! ' & / @, was imported by DART for Windows 0.2.90 with every follow kept. Windows versions before 0.2.90 reject such a file.

Signed from clean source 41521d5 on 2026-12-24: version 0.1.17/code19, package com.artcatalog.mobile, minSdk26/target35, 2,186,370 bytes. SHA-256 b7f26c466ff366243d4cbbd04fc96f1d04e02ba8d6972f3565315a8ac6cae349. The existing certificate SHA-256 b97a808c1adcfa9b0489b04b09848f8638eb6df276d259f044d58f1fd01fcf5d verifies.

The signed APK installed directly over signed 0.1.16 in the emulator. Both versions saved the neutral profile themselves. After the upgrade and one deliberate unlike, 1499 of 1500 likes remained, and 1500 bookmarks, 101 history entries, 30 follows, the hidden author, favorite tags and 50,202 viewed identities matched. Logcat showed no crashes.

Published at https://github.com/4ek1st/DART/releases/tag/android-v0.1.17 with --latest=false. The public APK was downloaded and matches the local signed file and its published checksum. Windows latest remained v0.2.90. Physical-phone performance, real source access, network switching and Play Protect classification remain device-side checks.
