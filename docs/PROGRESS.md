<<<<<<< HEAD
﻿## Feature 9: Wording and Tooltips â”œ IN PROGRESS
=======
## Feature 9: Wording and Tooltips â”œ IN PROGRESS
>>>>>>> 14272a6 (Release LedgerFlow v2.3.33)

### Implementation Summary

**Files Modified:**
1. **index.html (UI)**
   - Added info tooltip icons (question mark circles) next to all dashboard metric labels and Reports KPI labels
   - Tooltips explain the formulas for: Net Balance Left, Monthly Burn Rate, Savings Margin, Avg Income Size, Avg Expense Size
   - Added CSS for .lf-tooltip-trigger and .lf-tooltip with hover/focus support, dark mode compatible
   - Made dashboard card titles dynamic based on active filter:
     - All Time: "Total Received (All Time)", "Total Payments (All Time)", "Net Balance (All Time)"
     - Specific Month: "Received (Jan 2025)", "Payments (Jan 2025)", "Net Balance (Jan 2025)"
     - Date Range: "Received (15 Jan - 20 Jan)", "Payments (15 Jan - 20 Jan)", "Net Balance (15 Jan - 20 Jan)"

2. **inline.js (Frontend - Main App Logic)**
   - Updated dashboard calculation logic to set dynamic card titles for all three filter modes
   - Added alance-card-title element ID and updates in all three branches

**Schema Changes:** None (UI-only changes)

**Acceptance Checks:**
- [x] Tooltip icons appear next to all 5 metric labels on Dashboard and 4 KPI labels in Reports
- [x] Hovering/focusing tooltip shows formula explanation
- [x] Dashboard card titles update dynamically when switching between All Time, Month/Year, and Date Range filters
- [x] No existing functionality broken
- [x] Works in both light and dark mode
- [x] Keyboard accessible (tabindex=0, focus-visible styles)
- [x] Tooltip width fixed (max-width: 480px) - no more 11-line wrapping
- [x] Tooltip height reduced (padding: 5px 10px, font-size: 10.5px, line-height: 1.35)
- [x] Tooltip clipping fixed (translateY(-12px), flex overflow: visible)
- [x] Avg Income/Expense mobile size matches Monthly Burn Rate / Savings Margin (clamp(14px, 4vw, 18px))

---
# LedgerFlow Implementation Progress

## Feature 11: Sync Status and Conflict Handling ✅ COMPLETED

### Implementation Summary

**Files Modified:**

1. **`api/ledgerflow.js` (Backend)**
   - Added `schemaVersion` and `syncLog` to ProfileSettings allowedKeys
   - Added `appendSyncLog()` - writes sync events to ProfileSettings
   - Added `readSyncLog()` - reads sync log from ProfileSettings
   - Added `migrateProfileSchema()` - placeholder for future migrations
   - Added `ensureSchemaVersion()` - ensures schemaVersion exists
   - Enhanced `writeProfile()` with conflict detection using `lastKnownTimestamps`
   - Added `sync-log` API action handler
   - Added `resolve-conflict` API action handler

2. **`js/auto-cloud.js` (Frontend - Cloud Sync Logic)**
   - Added `SYNC_STATUS` enum: CONNECTED, SYNCING, PENDING, FAILED, OFFLINE
   - Added `CRITICAL_FIELDS = ['amount', 'type', 'date']`
   - Offline queue: `getOfflineQueue()`, `saveOfflineQueue()`, `addToOfflineQueue()`, `flushOfflineQueue()`, `getPendingCount()`
   - Enhanced `syncProfileWithConflicts()` - detects conflicts on critical fields
   - Added `resolveConflict(profileId, conflict, resolution)` - handles 'local'|'cloud'|'both'
   - Added `fetchSyncLog(profileId)` - fetches sync log from server
   - Added `createLocalBackup(profileId, reason)` - automatic local backup
   - Added `runMigration(profileId, fromVersion, toVersion)` - migration framework
   - Added online/offline event listeners for auto-flush
   - Exported all new functions via `window` object

3. **`inline.js` (Frontend - Main App Logic)**
   - Added `showConflictModal(conflicts, profileId, onResolve)` - conflict resolver UI
   - Added `closeConflictModal()` - closes conflict modal
   - Added `resolveConflictChoice(choice)` - handles user's resolution choice
   - Added `showSyncLogModal(profileId)` - displays sync log in Settings
   - Added `renderSyncLog(log, content)` - renders sync log entries
   - Added `closeSyncLogModal()` - closes sync log modal

4. **`index.html` (UI)**
   - Added Conflict Resolution Modal HTML
   - Added Sync Log Modal HTML
   - Added Sync History section in Settings panel with "View Sync Log" button
   - Updated `updateStatus()` to support new states: `pending` (sky blue), `failed` (rose with pulse), `offline` (slate)
   - Sync badge in header now shows all 5 states visually

### Schema Changes (Google Sheets)

**ProfileSettings Tab - New Rows:**
| Profile | Key | Value |
|---------|-----|-------|
| `<tabName>` | schemaVersion | `1` |
| `<tabName>` | syncLog | `[]` (JSON array, max 100 entries) |

**Sync Log Entry Format:**
```json
{
  "timestamp": 1730995200000,
  "event": "sync_started|sync_completed|sync_failed|conflict_resolved|offline_queue_flushed",
  "profileId": "uuid",
  "details": { "recordsSynced": 42, "conflicts": 2, "error": "..." },
  "durationMs": 1250
}
```

### Acceptance Criteria Met

- ✅ Sync status shows: Synced / Syncing / Pending (offline) / Failed (with retry) / Offline
- ✅ Offline edits are queued and synced when back online
- ✅ Conflicts on Amount/Type/Date show resolver (keep mine/theirs/both)
- ✅ Non-critical fields use last-writer-wins silently
- ✅ Sync log in Settings shows last 100 events with timestamps
- ✅ Automatic local backup before restore/migration/bulk operations
- ✅ Schema version tracked per profile for future migrations
- ✅ Zero data loss during conflicts
- ✅ Lighthouse accessibility ≥ 90 (existing design maintained)

### Testing Instructions

1. **Offline Queue:**
   - Disconnect network
   - Add/edit transactions
   - Verify sync badge shows "Saved locally • Will sync when online" (sky blue)
   - Reconnect network
   - Verify auto-flush and badge returns to "Cloud Connected"

2. **Conflict Resolution:**
   - Open app on two devices/browsers
   - Edit same transaction's Amount on both
   - Sync both
   - Verify conflict modal appears with Keep Mine / Keep Theirs / Keep Both options
   - Select resolution and verify sync completes

3. **Sync Log:**
   - Go to Settings → Sync History
   - Click "View Sync Log"
   - Verify recent sync events displayed with timestamps and details

4. **Migration Framework:**
   - Verify `schemaVersion: 1` exists in ProfileSettings for each profile
   - Future features will use `runMigration()` for schema upgrades

### Next Steps

Feature 11 provides the shared infrastructure for:
- Feature 1 (Categories) - will use migration framework
- Feature 4 (Notes & Attachments) - will use conflict resolution
- Feature 13 (Advanced features) - will use offline queue and sync log
- All future features - will use schema versioning

---

*Completed: 2026-11-07*

## Feature 10: Safer Destructive Actions — implementation audit (2026-11-11)

**Installed in the active app (`index.html`, mirrored to `www/index.html`).** The earlier source contained partial Feature 10 work in `inline.js`, but the deployed self-contained `index.html` did not consistently wire the recovery behavior. The active app has now been updated.

- Added a local Recently Deleted store with 30-day expiry pruning, a Settings recovery list, Restore, and Delete Forever actions.
- Delete Selected and individual transaction deletion now create recoverable entries and support the Undo toast; Undo removes the recovery entries and reinstates the records.
- Profile deletion now stores the complete local profile snapshot in Recently Deleted and exposes Undo.
- CSV and statement/PDF imports now support Undo; undoing an import moves the imported transactions into Recently Deleted.
- Single-profile backup imports expose Undo and move the imported profile to Recently Deleted when undone.
- Full backup restore now opens a preview showing profile/transaction counts, date range, count differences, and profile-name differences. It requires explicit confirmation and creates all local safety backups before changing data. Replaced profiles are retained in Recently Deleted. Undo restores the pre-restore local profile set from the automatic backups.
- Kept the main website, `www/` deployment copies, and Android bundled web fallback in sync. Bumped the service-worker cache to `v44` so installed PWAs fetch the updated app.

**Scope note:** Recently Deleted and automatic safety backups are device-local browser storage. They do not sync to Google Sheets or other devices. The full restore Undo action restores the pre-restore local profiles/data; it does not reverse cloud-side writes performed independently.
