# LedgerFlow release process

## 2.3.16

- Added clearer full-ledger and single-profile backup export/import choices.
- Improved responsive profile selection for active and archived profiles.
- Fixed profile dropdown open/close behavior and visibility in the backup dialogs.
- Standardized backup dialog button sizing and differentiated export/import action colors.

`release.json` is the single source of truth for LedgerFlow releases.

For a new release, update only `release.json`:

- `version`: semantic version such as `2.3.15`
- `versionCode`: a new, larger Android integer for every APK release
- `apkUrl`: the public APK URL
- `message`: update notification text
- `releaseNotes`: categorized release notes

Run `npm run release:sync` before publishing. The script propagates the release metadata to `package.json`, `package-lock.json`, web config, Android bundled assets, `app-update.json`, and visible version labels.

The GitHub Actions Android build also runs this synchronization automatically before building, so the APK `versionName` and `versionCode` come from `release.json` rather than hardcoded values.

## 2.3.14

- Fixed exact Reports date-range filtering.
- Monthly Cash Flow uses daily granularity for a single selected month and monthly granularity for multi-month periods.
- Improved Android APK update validation and version-specific APK delivery.

- Reports: replaced the Monthly Cash Flow report with a Yearly Cash Flow report, aggregating income, expenses, net cash flow and transaction counts by calendar year.
