# LedgerFlow synchronization integration notes

Baseline: LedgerFlow(9).zip. Compared with the older working auto-cloud.js.

## Implemented in this build

- Restored automatic dirty tracking in the central `saveState()` persistence path, including transaction details, reconciliation, import history, category learning, and settings. The newer cloud module's revision counter is advanced when saved fields change.
- Preserved the newer conflict-aware Google Sheets read/merge/write and transaction read-back verification.
- Preserved the older implementation's principle of retaining offline changes, while preventing old full-profile queue snapshots from being replayed blindly over newer cloud data.
- A queued snapshot is archived and cleared only after conflict-aware synchronization acknowledges the current dirty profile, or when the profile is already clean. Archives are stored in browser localStorage.
- Preserved unsynced local import history and category learning while reconciling a dirty profile; previously cloud values could overwrite those edits before upload.
- Removed manual retry's forced reset of an in-flight startup synchronization promise.
- Included unsynced dirty profiles in the pending count so a clean read alone cannot produce a global Synced status.
- Applied matching changes to root web, www/PWA, and Android asset copies.

## Not verified / still requiring integration testing

- Live Google OAuth credentials, Google Sheets quotas, and Google Drive attachment upload permissions.
- Every feature's write path and cross-device conflict behavior.
- Offline queue archives are intentionally retained; they should not be deleted without a user-approved recovery procedure.
- An existing duplicate Personal tab is not automatically deleted or merged.
- Google Sheets read-back currently verifies transactions; other settings and attachments need end-to-end verification.

## Safe validation sequence

1. Back up the existing Google spreadsheet and app data.
2. Deploy to a test Vercel environment using the same API configuration.
3. Confirm sign-in and existing Personal tab mapping.
4. Edit a transaction, verify cloud record, refresh, then test another browser.
5. Edit budget, recurring rules, reconciliation, notes and attachments; verify each cloud field.
6. Test offline edits and concurrent changes on two devices.
7. Check status never says Synced with unsaved dirty changes.
