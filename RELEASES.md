# LedgerFlow release process

`release.json` is the single source of truth for LedgerFlow releases.

For a new release, update only `release.json`:

- `version`: semantic version such as `2.3.15`
- `versionCode`: a new, larger Android integer for every APK release
- `apkUrl`: the public APK URL
- `message`: update notification text
- `releaseNotes`: categorized release notes

Run `npm run release:sync` before publishing. The script propagates the release metadata to `package.json`, `package-lock.json`, web config, Android bundled assets, `app-update.json`, and visible version labels.

The GitHub Actions Android build also runs this synchronization automatically before building, so the APK `versionName` and `versionCode` come from `release.json` rather than hardcoded values.
