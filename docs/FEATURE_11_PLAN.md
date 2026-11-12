# Feature 11 Implementation Plan: Sync Status and Conflict Handling

## Overview
Implement robust sync status indicators, offline-first queue, conflict handling with user-facing resolver, sync logs for troubleshooting, and a migration framework for future schema changes.

## Files to Modify

### 1. `LedgerFlow/api/ledgerflow.js` (Backend)
- Add `schemaVersion` to ProfileSettings (default: 1)
- Add `syncLog` to ProfileSettings (JSON array, max 100 entries)
- Add helper functions: `appendSyncLog()`, `readSyncLog()`, `migrateProfileSchema()`
- Enhance `writeProfile` to accept `lastKnownTimestamp` for conflict detection
- Add new action: `sync-log` to read sync log

### 2. `LedgerFlow/js/auto-cloud.js` (Frontend - Cloud Sync Logic)
- Add sync status constants: `SYNC_STATUS = { CONNECTED, SYNCING, PENDING, FAILED, OFFLINE }`
- Add `updateSyncStatus(status, message)` function (replaces/update existing)
- Add offline queue: `lf_offline_queue_<profileId>` in localStorage
- Add `queueWrite(profileId, data)` - adds to offline queue
- Add `flushOfflineQueue()` - processes queue when online
- Enhance `syncProfile()` to:
  - Read cloud data with timestamp comparison
  - Detect conflicts on critical fields (Amount, Type, Date)
  - Return conflict info instead of auto-merging
- Add `resolveConflict(profileId, localTx, cloudTx, resolution)` - handles keep mine/theirs/both
- Add `getSyncLog(profileId)` - fetches and displays sync log
- Add automatic local backup before any bulk operation

### 3. `LedgerFlow/inline.js` (Frontend - Main App Logic)
- Add sync status UI element in header (already has `sync-badge`, `sync-dot`, `sync-status-text`)
- Update `updateStatus()` to support new states: `pending`, `failed`
- Add offline indicator UI
- Add conflict resolution modal (keep mine / keep theirs / keep both)
- Add sync log viewer in Settings
- Add "Retry Sync" button for failed state
- Add migration framework: `runMigration(profileId, fromVersion, toVersion)`

### 4. `LedgerFlow/index.html` (UI)
- Ensure sync status badge supports all 5 states visually
- Add conflict resolution modal HTML
- Add sync log viewer in Settings panel
- Add offline indicator

### 5. `LedgerFlow/privacy.html` (Update)
- No changes needed (no new data collection)

## Schema Changes (Google Sheets)

### ProfileSettings Tab - New Rows
| Profile | Key | Value |
|---------|-----|-------|
| `<tabName>` | schemaVersion | `1` |
| `<tabName>` | syncLog | `[]` (JSON array) |

### Transaction Columns (No Changes)
Current columns suffice. Future features (categories, tags) will add columns via migration.

## Implementation Steps

### Step 1: Backend - Schema Version & Sync Log
1. Modify `ensureProfileHeader()` to not add new columns (transactions unchanged)
2. Modify `upsertProfileSettings()` to handle `schemaVersion` and `syncLog` keys
3. Add `appendSyncLog(token, database, tabName, event, details, durationMs)`
4. Add `readSyncLog(token, database, tabName)` 
5. Add `migrateProfileSchema(token, database, tabName, fromVersion, toVersion)` stub

### Step 2: Frontend (auto-cloud.js) - Offline Queue & Sync Status
1. Add offline queue localStorage functions
2. Add `queueWrite()` and `flushOfflineQueue()`
3. Modify `syncProfile()` to return conflict details
4. Add conflict detection logic (compare critical fields)
5. Add `resolveConflict()` function
6. Add `getSyncLog()` function

### Step 3: Frontend (inline.js) - UI & Conflict Resolution
1. Update `updateStatus()` for new states
2. Add conflict resolution modal
3. Add sync log viewer in Settings
4. Add migration runner
5. Add automatic local backup before bulk operations

### Step 4: Testing
- Test offline queue (disconnect network, make changes, reconnect)
- Test conflict resolution (edit same transaction on two devices)
- Test sync log display
- Test migration framework (simulate version upgrade)

## Acceptance Criteria
- [ ] Sync status shows: Synced / Syncing / Pending (offline) / Failed (with retry)
- [ ] Offline edits are queued and synced when back online
- [ ] Conflicts on Amount/Type/Date show resolver (keep mine/theirs/both)
- [ ] Non-critical fields use last-writer-wins silently
- [ ] Sync log in Settings shows last 100 events with timestamps
- [ ] Automatic local backup before restore/migration/bulk operations
- [ ] Schema version tracked per profile for future migrations
- [ ] Zero data loss during conflicts
- [ ] Lighthouse accessibility ≥ 90

## Dependencies
- None (Feature 11 is first in execution order and creates the shared migration framework)
- Feature 1 (Categories) will use the migration framework
- All future features will use the conflict resolution and offline queue

## Risk Mitigation
- Offline queue stored in localStorage (survives browser close)
- Conflict resolver never auto-deletes data
- "Keep both" creates new transaction with merged data
- Sync log helps debug issues
- Migration framework is versioned and non-destructive