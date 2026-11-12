# LedgerFlow startup and sync repair

## Root cause fixed
The working `index.html` and `www/index.html` snapshots were truncated in the middle of the PDF export HTML template. The application script therefore ended before its template literal, function body, and script tag were closed. This prevented the app's JavaScript from parsing and left the visible Dashboard unable to initialize. The missing tail was recovered from the complete tracked version in this repository snapshot.

The restored page now loads `js/auto-cloud.js` after the app code and registers the service worker. The same web assets are synchronized across the Vercel root, `www/`, and Android's bundled public assets.

## Feature 11
- Startup and manual sync now use the conflict-aware profile synchronizer.
- Statuses include Synced, Syncing, Pending (offline), Failed, and Offline.
- Failure reasons are visible in Settings and in the status badge tooltip; Settings includes Retry Sync.
- Offline writes are queued by profile. Full-profile write snapshots are coalesced so stale queued writes cannot overwrite newer local edits.
- Queue replay re-runs conflict-aware synchronization instead of blindly replaying an old snapshot.
- Critical-field conflicts open the Keep Mine / Keep Theirs / Keep Both resolver. Keep Both now retains the cloud transaction and adds the local version as a second record.
- Normal sync success/failure and conflict resolution are written to the Settings sync log.
- Local safety backups are created before full/single-profile restore, schema migration, bulk CSV import, bulk transaction deletion, and conflict resolution.
- Schema version 1 adds stable transaction IDs plus `createdAt` and `updatedAt` timestamps. Migration is backed up before being written.
- A shorter remote read does not replace a larger local ledger; local-only rows are retained and reconciled back to the cloud.

## Validation
- All inline scripts in the three deployable `index.html` copies pass `node --check`.
- `js/auto-cloud.js`, `api/ledgerflow.js`, and `sw.js` pass `node --check`.
- The Vercel root, `www/`, and Android public copies of the HTML, sync runtime, and service worker are byte-identical.

## Deployment
This is a source-code repair, not a rebuilt APK. Commit and push the project to the GitHub branch connected to Vercel, then verify the production deployment. The Android configuration uses the deployed website URL, so the app receives the website repair after Vercel deploys. The bundled Android web assets are also updated for fallback/local use.
