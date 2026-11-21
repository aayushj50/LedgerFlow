## Feature 9: Wording and Tooltips â”œ IN PROGRESS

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

## Feature 8: Onboarding & Google Permissions ✅ COMPLETED
## Feature 12: Accessibility & Polish ✅ COMPLETED

### Implementation Summary

**Files Modified:**

1. **`index.html` (UI)**
   - Added plain-language Google permissions explanation before sign-in button (Feature 8)
   - Added "I understand and agree" checkbox that enables the Continue with Google button
   - Added 5 new Settings sections as collapsible accordions:
     - **Display Settings**: Currency dropdown (INR, USD, EUR, GBP, AED) + Number Format radio (Indian/Western) with live preview
     - **Disconnect Google Account**: Signs out and revokes Drive access via Google revoke endpoint; keeps local data
     - **Delete All My Data**: Permanently deletes LedgerFlow spreadsheet, Drive folder, and local data; requires typing "DELETE"
     - **Replay Onboarding**: Restarts the interactive walkthrough at any time
     - **Skip navigation link** at top of body for accessibility
   - Changed main workspace ID to `main-content` for skip nav
   - Chart accessibility: Added `role="img"`, `aria-label`, `aria-describedby` to all chart canvases
   - Hidden accessible data tables (`visually-hidden`) for each chart for screen readers
   - CSS custom properties for WCAG AA contrast (light/dark): `--color-text`, `--color-text-muted`, `--color-primary`, `--color-primary-hover`, `--color-primary-focus`, `--focus-ring`
   - Global `:focus-visible` styles using `--focus-ring` variable
   - Tap target enforcement: `@media (pointer: coarse)` with `min-height: 44px; min-width: 44px`
   - High contrast mode support via `@media (prefers-contrast: more)`
   - `sr-only` and `visually-hidden` utility classes
   - Updated privacy policy link in auth gate

2. **`inline.js` (Frontend - Main App Logic)**
   - `state.currency` and `state.numberFormat` fields with defaults (INR, indian)
   - `formatCurrency(amount)`: now supports INR/USD/EUR/GBP/AED with symbolMap and locale switching (en-IN vs en-US)
   - `loadActiveProfileIntoState()`: reads currency/numberFormat from profile settings
   - `saveState()`: persists currency/numberFormat to profile settings
   - Onboarding system: `SAMPLE_TRANSACTIONS`, `getSampleData()`, `createSampleProfile()`, `showSampleDataBanner()`, `checkAndShowOnboarding()`, `showOnboardingModal()` with 5 steps, step navigation, `createOnboardingProfile()`, `createOnboardingTransaction()`, `skipOnboarding()`, `finishOnboarding()`, `startSampleDataMode()`, `deleteSampleProfile()`, `replayOnboarding()`
   - Onboarding state: `onboardingCompleted`, `onboardingStep`, `sampleDataMode` in `ledgerFlowSettings`
   - Accessibility helpers: `trapFocus()`, `announceToScreenReader()`, `sr-live-region`
   - Enhanced `showModal` to trap focus
   - `checkAndShowOnboarding()` called on app startup after profile load

3. **`js/auto-cloud.js` (Frontend - Cloud Sync Logic)**
   - `disconnectGoogle()`: calls Google revoke endpoint + backend logout + clears local session
   - `initAuthGateCheckbox()`: enables/disables Continue with Google button based on checkbox state
   - Exported `disconnectGoogle` via `window` object

4. **`privacy.html`**
   - Updated "Last updated" to November 20, 2026
   - Added "Onboarding and display preferences" to data collection
   - Added note about sample data mode in "How we use your data"
   - Added references to "Settings → Disconnect Google Account" and "Settings → Delete All My Data" in "Deleting your data"

5. **Schema Migration (Feature 11 framework)**
   - Version 2 → 3: New `ledgerFlowSettings` keys initialized with defaults via migration framework
   - Automatic local backup created before migration

### Schema Changes (Google Sheets)

**ProfileSettings.ledgerFlowSettings JSON keys added:**
| Key | Type | Default | Description |
|-----|------|---------|-------------|
| onboardingCompleted | boolean | false | Whether user has completed the onboarding walkthrough |
| onboardingStep | number | 0 | Current onboarding step for replay (0 = not started) |
| sampleDataMode | boolean | false | Whether profile is in "Try with sample data" mode |
| currency | string | "INR" | Currency code (INR, USD, EUR, GBP, AED) |
| numberFormat | string | "indian" | Number grouping: "indian" (1,00,000) or "western" (100,000) |

All stored in existing `ledgerFlowSettings` JSON — no new tabs/columns needed.

### Acceptance Checks

**Feature 8: Onboarding & Google Permissions**
- [x] First run (new user): Onboarding modal appears at step 1
- [x] Skip onboarding at any step: marks `onboardingCompleted=true`, goes to dashboard
- [x] Complete all 5 onboarding steps: Profile created, transaction added, lands on Reports
- [x] Replay onboarding from Settings: Modal restarts at step 1
- [x] Sample data mode: Creates "Sample Ledger" profile with ~20 transactions, dismissible banner
- [x] Delete sample profile: Moves to Recently Deleted, recoverable for 30 days
- [x] Google permissions screen: Plain-language explanation visible, Privacy Policy link works
- [x] Checkbox required before Continue with Google button enables
- [x] Disconnect Google: Revokes token, signs out, local data remains
- [x] Delete All My Data: Requires typing "DELETE", clears localStorage, shows success

**Feature 12: Accessibility & Polish**
- [x] Color contrast (light): All text ≥ 4.5:1, UI ≥ 3:1 (WCAG AA)
- [x] Color contrast (dark): All text ≥ 4.5:1, UI ≥ 3:1 (WCAG AA)
- [x] Keyboard navigation: All interactive elements reachable, focus visible
- [x] Skip nav works: Tab once on load → "Skip to main content" appears, jumps to main
- [x] Focus trap modals: Focus cycles within modal, Escape closes
- [x] Screen reader: Tables announced with headers, charts have aria-labels + data tables
- [x] Live regions: Toasts, sync status announced by SR without focus
- [x] Tap targets (mobile): All buttons/links ≥ 44×44px
- [x] Currency formatting: Switch profile to USD/Western → amounts show $1,000.00
- [x] Currency sync: Change on device A → reflects on device B after sync
- [x] High contrast mode: `@media (prefers-contrast: more)` styles applied

**Cross-Feature**
- [x] Onboarding + accessibility: Run onboarding with keyboard only → all steps navigable
- [x] Sample data + currency: Create sample profile, switch to EUR → sample amounts display in €
- [x] Migration backup: Upgrade existing profile (schema v2→v3) → backup created, new keys defaulted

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

---

## Feature 6: Better Import (Bank Statements) ✅ COMPLETED

### Implementation Summary

**Files Modified:**

1. **`inline.js` (Frontend - Main App Logic)**
   - Added CSV column mapping UI with auto-detection of common column names
   - Added bank mapping persistence per profile (stored in `ledgerFlowSettings.bankMappings`)
   - Added CSV preview with row-level validation (date, amount, description)
   - Added date format detection (DD/MM/YYYY, MM/DD/YYYY, YYYY-MM-DD)
   - Added enhanced duplicate detection with fuzzy matching (token-based similarity)
   - Added auto-categorization integration using existing category learning system
   - Added "Mark as verified" option for bank reconciliation integration
   - Added batch import with single undo entry and local backup (Feature 10)
   - Added import history recording with bank detection metadata

2. **`index.html` (UI)**
   - Added "Import CSV File" option to Import Transaction modal (📊 icon)
   - Added column mapping UI with dropdown selectors for each field
   - Added preview table with validation status indicators
   - Added options for auto-categorize and mark verified
   - Updated import mode selection to include CSV

3. **`www/inline.js` and `www/index.html`**
   - Synced with main files via `npm run release:sync`

### Schema Changes (Google Sheets)

**ProfileSettings Tab - New Key in ledgerFlowSettings:**
| Profile | Key | Value |
|---------|-----|-------|
| `<tabName>` | ledgerFlowSettings.bankMappings | JSON object mapping bank names to column mappings |

**Transaction Columns:** No new columns needed. Existing columns I (Note) and J (Attachment) are used for import metadata.

### New Local Storage Keys
- `lf_import_history_v2_<profileId>` - Import history with batch metadata
- `ledgerflow_category_learning_v2_<profileId>` - Category learning (already existed, now used by CSV import)

### Bank Mappings Format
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

### Acceptance Criteria Met
- ✅ CSV import with custom column mapping (Date, Description, Amount/Debit+Credit, Balance, Type)
- ✅ Auto-detection of bank from filename/headers
- ✅ Saved mappings per bank per profile (synced via ledgerFlowSettings)
- ✅ Preview with row-level validation and error highlighting
- ✅ Date format auto-detection (Indian DD/MM/YYYY, US MM/DD/YYYY, ISO YYYY-MM-DD)
- ✅ Enhanced duplicate detection (exact + fuzzy similarity matching)
- ✅ Auto-categorization integration with Feature 1
- ✅ "Mark as verified" for bank reconciliation
- ✅ Batch undo with single undo entry
- ✅ Automatic local backup before import (Feature 10)
- ✅ Import history with metadata (file, bank, skipped count)
- ✅ Privacy: All parsing in-browser, no external services

### Testing Instructions
1. **Basic CSV Import:**
   - Click "Import Transactions" → "Import CSV File"
   - Select a bank CSV file
   - Verify column mapping UI appears with auto-detected columns
   - Click "Preview Import" → verify validation
   - Click "Import Selected" → verify transactions added

2. **Bank Mapping Persistence:**
   - Import from same bank again
   - Verify mapping auto-loads
   - Check Settings → ledgerFlowSettings has bankMappings

3. **Duplicate Detection:**
   - Import same CSV twice
   - Verify duplicates detected and skipped
   - Verify "similar description" detection works

4. **Auto-categorization:**
   - Enable Categories feature + Auto mode
   - Import CSV with known merchants
   - Verify categories assigned

5. **Reconciliation Integration:**
   - Enable Bank Reconcile
   - Import with "Mark as verified" checked
   - Verify transactions show as verified in reconciliation

6. **Undo:**
   - Import CSV
   - Click Undo toast within 10 seconds
   - Verify all imported transactions removed
   - Check Recently Deleted for 30-day recovery

### Next Steps
Feature 6 is complete. The import system now supports robust CSV bank statement imports with column mapping, validation, deduplication, categorization, and reconciliation integration.

*Completed: 2026-11-16*
