# Sync status repair

- Header and Automatic Sync settings now use one verified in-session sync result.
- Settings shows cached *last verified* metadata clearly distinguished from current verification.
- After a successful active-profile cloud read, reloads the active state and renders the interface.
- Refreshes cloud profile discovery for each new sync cycle; no additional Google Sheets reads beyond the existing sync flow.
- Does not claim all profiles were read: the count is the discovered cloud profile count.
- Preserves existing data and all project files.

Limitations: No live Google account or Android runtime test. Clean inactive profiles are still fetched on selection, to avoid Google Sheets API quota storms.
