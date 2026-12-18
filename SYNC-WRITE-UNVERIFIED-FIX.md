# Sync write-unverified repair

## Root cause
The main page defines a legacy global `syncProfile` that writes with `fetch(..., { mode: 'no-cors' })`. That response is opaque, so it always reports `write-unverified`. The cloud module's startup, retry, and background sync call sites were resolving that legacy global instead of the verified `syncProfileDirect` implementation.

## Repair
- Route all cloud-module sync call sites through `syncProfileDirect`, which performs authenticated API read -> write -> read-back verification.
- During cloud profile discovery, preserve locally dirty profile metadata (including `archived` and `archivedAt`) rather than replacing pending local changes with stale cloud metadata before the write.
- Bump the auto-cloud script cache key so web clients do not keep using the stale script.
- Keep root, www, and Android bundled copies identical.

## Validation
JavaScript syntax checks and copy-consistency checks passed. Live Google Sheets verification still requires testing in the user's signed-in account.
