# Android downloads and updates

- The website download buttons use the stable GitHub Releases latest-APK URL.
- The Android app reads its installed native version through the `AppVersion` Capacitor plugin.
- On launch, the website checks the latest GitHub Release and shows an update prompt when the installed Android version is older.
- Update `package.json` `version` before publishing a new production version. GitHub Actions uses that value for the Android version and release tag.
- GitHub Actions publishes `LedgerFlow-2.2.15.apk` as a GitHub Release asset and marks the release as latest.
