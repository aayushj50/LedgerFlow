# LedgerFlow in-app updates

The Android app checks `/app-update.json` and, when a newer version is available, downloads the APK and opens Android's package installer. The user must approve the Android installation.

For each release, update `www/app-update.json` with the new version, APK URL, and preferably the SHA-256 checksum. The APK must use the same application ID and signing certificate as the installed app.
