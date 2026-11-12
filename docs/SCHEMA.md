# LedgerFlow Google Sheets Schema

## Overview
Each user gets a "LedgerFlow Database" spreadsheet in their Drive (marked with `appProperties` key `ledgerflow` = `database-v1`). Profiles are tabs. System tabs: `ProfileSettings`, `Renames`.

## Current Transaction Columns (Profile Tabs)
| Column | Index | Type | Description |
|--------|-------|------|-------------|
| ID | A | string | Unique transaction ID (UUID) |
| Date | B | string | YYYY-MM-DD |
| Type | C | string | "Receive" or "Payment" |
| Description | D | string | Transaction description |
| Amount | E | number | Transaction amount |
| Timestamp | F | number | Unix ms timestamp (for conflict resolution) |

## ProfileSettings Tab
| Profile (A) | Key (B) | Value (C) |
|-------------|---------|-----------|
| ProfileSettings | profileId | UUID |
| ProfileSettings | profileName | string |
| ProfileSettings | profileColor | number (0-5) |
| ProfileSettings | profileOrder | number |
| ProfileSettings | isMainProfile | "true"/"false" |
| ProfileSettings | archived | "true"/"false" |
| ProfileSettings | archivedAt | number (timestamp) |
| ProfileSettings | updatedAt | number (timestamp) |
| ProfileSettings | reconcileDate | YYYY-MM-DD |
| ProfileSettings | reconcileEnabled | "true"/"false" |
| ProfileSettings | importHistory | JSON array |
| ProfileSettings | categoryLearning | JSON object |
| ProfileSettings | ledgerFlowSettings | JSON object (feature toggles, etc.) |
| ProfileSettings | schemaVersion | number (migration framework) |
| ProfileSettings | syncLog | JSON array (Feature 11) |

## Renames Tab
| Old (A) | New (B) |
|---------|---------|
| Previous tab name | New tab name |

## Feature 11 Additions

### 1. Schema Versioning (Migration Framework)
- **ProfileSettings!schemaVersion** - Integer tracking the data schema version per profile
- Initial value: 1 (current schema)
- Incremented when columns are added/changed
- Used for non-destructive migrations

### 2. Sync Log (ProfileSettings!syncLog)
JSON array of sync events, newest first, max 100 entries:
```json
[
  {
    "timestamp": 1730995200000,
    "event": "sync_started|sync_completed|sync_failed|conflict_resolved|offline_queue_flushed",
    "profileId": "uuid",
    "details": { "recordsSynced": 42, "conflicts": 2, "error": "..." },
    "durationMs": 1250
  }
]
```

### 3. Offline Queue (localStorage only, not in Sheets)
- `lf_offline_queue_<profileId>` - Array of pending write operations
- Each entry: `{ action: 'write', data: {...}, timestamp: number, retryCount: number }`
- Flushed when back online

### 4. Conflict Resolution Fields
Critical fields (trigger resolver): **Amount, Type, Date**
Non-critical fields (last-writer-wins): Description, Timestamp, Category, Tags, Notes, Attachments

### 5. Per-Record Updated-At Timestamps
- Already exists: `Timestamp` column (column F)
- Used for last-writer-wins comparison
- Will be enhanced for conflict detection