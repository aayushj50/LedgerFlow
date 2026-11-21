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

## Feature 8 & 12: New ledgerFlowSettings Keys
The following keys are stored inside `ledgerFlowSettings` JSON object and synced across devices:
| Key | Type | Default | Description |
|-----|------|---------|-------------|
| onboardingCompleted | boolean | false | Whether user has completed the onboarding walkthrough |
| onboardingStep | number | 0 | Current onboarding step for replay (0 = not started) |
| sampleDataMode | boolean | false | Whether profile is in "Try with sample data" mode |
| currency | string | "INR" | Currency code (INR, USD, EUR, GBP, AED) |
| numberFormat | string | "indian" | Number grouping: "indian" (1,00,000) or "western" (100,000) |
| categoryAutoMode | string | "manual" | Auto-categorisation mode: "manual", "suggest", "automatic" |
| categories | array | DEFAULT_CATEGORIES | Custom categories per profile |
| featureCategories | boolean | true | Categories feature toggle |
| featureBudgets | boolean | false | Budgets feature toggle |
| featureRecurring | boolean | false | Recurring transactions feature toggle |
| featureAttachments | boolean | false | Attachments feature toggle |
| featureGoals | boolean | false | Goals feature toggle |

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

## Feature 6: Better Import (Bank Statements)

### Bank Mappings (ProfileSettings → ledgerFlowSettings.bankMappings)
Object mapping bank names to column mappings for CSV import. Stored in `ledgerFlowSettings.bankMappings`:
```json
{
  "HDFC Bank": {
    "hasHeader": true,
    "date": 0,
    "description": 2,
    "amount": 4,
    "debit": -1,
    "credit": -1,
    "balance": 5,
    "type": -1
  }
}
```
- **hasHeader** (boolean): Whether CSV has a header row (default: true)
- **date** (number): Column index for date field (-1 = not mapped)
- **description** (number): Column index for description field
- **amount** (number): Column index for amount field (use with debit/credit)
- **debit** (number): Column index for debit/withdrawal column
- **credit** (number): Column index for credit/deposit column
- **balance** (number): Column index for balance column
- **type** (number): Column index for transaction type column

Auto-detected from filename or column headers. Saved per-profile and synced via `ledgerFlowSettings`.