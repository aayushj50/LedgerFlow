## 2.4.0 — Expanded features, privacy, synchronization, and discoverability (2026-11-21)

### Discoverability
- Added sitemap, `llms.txt`, and Open Graph metadata.

### Privacy and account access
- Updated Privacy Policy and Terms of Service for account data, Google Sheets and Drive, attachments, local caching, and synchronization.
- Added onboarding, Google permissions explanation, account disconnect, and data deletion controls.

### Money management
- Expanded editable transaction categories and local automatic categorisation.
- Added budgets, savings goals, recurring rules, advanced search and filters, transaction notes, and attachments.
- Improved CSV/PDF bank statement imports, preview, duplicate review, and batch undo.
- Added safer destructive actions, recently deleted recovery, and backup restore previews.

### Sync and reports
- Improved Google Sheets sync status, offline changes, background refresh, and conflict handling.
- Added month comparisons, balance trends, merchant/category breakdowns, and chart exports.

### Experience
- Added financial metric tooltips, dynamic date-range labels, currency and number-format preferences.
- Improved accessibility, keyboard navigation, screen reader support, and mobile touch targets.

> These release notes describe the supplied release scope; they are not a certification that every feature has been functionally tested.

## 2.3.25

- Export Data profile dropdown closes after selection while the Export Data dialog stays open.
- Full Backup and Single Profile Backup buttons stack vertically on mobile, matching the import layout.

## 2.3.22 — Cloud-authoritative sync and verified backup overwrite

- Existing profiles replace local transaction and reconciliation data with Google Sheets data after a successful sync.
- Full and single-profile backup exports explicitly overwrite the corresponding Google Sheets profile data from the local snapshot.
- Backup exports remain available if cloud sync fails; the UI reports the cloud failure instead of claiming success.
- Cloud overwrite is verified by reading the profile back before reporting success.

# LedgerFlow release process

## 2.3.23

- Fixed mobile touch scrolling in the Export Data profile selector.
- Kept the search field stationary while active and archived profile options scroll independently.
- Prevented scroll events inside the dropdown from moving the floating menu.
- Improved dropdown sizing and scrolling while the on-screen keyboard is visible.

## 2.3.21

- Fixed stale cloud-tab links for name-matched profiles, including the first Personal profile.
- Local cached data renders immediately while Google Sheets synchronization runs in the background.
- The active profile refreshes as soon as its cloud sync finishes, instead of waiting for every other profile.
- Preserved unsynchronized local changes for merge/upload and applied cloud data to clean profiles.
- Improved synchronization status so failed profile reads are not reported as a complete success.

## 2.3.19

- Kept confirmation and success dialogs above the backup import options so they remain visible after selecting a file.
- Hid the inline warning while the native file picker is open, and restored it if file selection is cancelled.
- Kept the export options dialog open when selecting a profile for a single-profile backup.
- Fixed profile-menu scrolling so scrolling the menu no longer repositions it or scrolls the page instead.
- Capped the profile list to the available viewport and retained independent vertical scrolling for large profile collections.
- Added/retained success confirmations for successful full-backup exports, single-profile exports, full restores, and single-profile restores.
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


## 2.3.29

- Fixed mobile profile reordering with a dedicated touch drag handle.
- Archived profiles can now be reordered as well as active profiles.
- Profile order remains persisted through the existing Google Sheets profile metadata sync.
- Bumped the service-worker cache to ensure updated assets load on mobile.

## 2.3.31

- Fixed profile drag animations by using one pointer-based drag path for mouse, touch, and stylus.
- Added reliable top/bottom insertion based on the profile list bounds.
- Preserved independent ordering for active and archived profiles and existing Google Sheets metadata sync.

## 2.3.32

- Replaced per-handle movement tracking with document-level pointer tracking so touch dragging continues when the pointer leaves the drag handle.
- Disabled native HTML drag-and-drop to avoid conflicts with mobile pointer events.
- Reorders by row geometry, including insertion before the first row and after the last row.
- Added a clear lifted-profile state and FLIP animations for neighboring rows.
- Preserved active/archived list separation and Google Sheets profile-order persistence.
