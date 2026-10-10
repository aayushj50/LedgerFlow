# LedgerFlow release process

## 2.3.18

- Fixed profile selector scrolling so long lists of active and archived profiles remain accessible.
- Made the profile dropdown explicitly scrollable with a visible scrollbar and touch-friendly vertical scrolling.
- Expanded the mobile dropdown to the available screen width.
- Added a left-to-right slide animation on hover or keyboard focus to reveal long profile names.

## 2.3.17

- Fixed the profile selector so all active and archived profiles remain reachable in long lists.
- Made the dropdown height viewport-aware and independently scrollable on desktop and mobile.
- Improved touch, mouse-wheel, and trackpad scrolling inside the profile menu.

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
