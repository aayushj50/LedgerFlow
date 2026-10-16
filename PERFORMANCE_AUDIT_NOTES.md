# LedgerFlow performance audit changes

Source baseline: LedgerFlow 2.3.33

## Changes included

- Added explicit accessible names to transaction date/description/amount fields, transaction and report date filters, month/year selectors, search, reconciliation date, profile name, backup file inputs, export format, and the select-all checkbox where those controls exist.
- Added an accessible name to the icon-only Clear transaction search button.
- Added early connection hints for the Tailwind CDN, jsDelivr, and Google sign-in origin so connections can begin before the external scripts are encountered.
- Updated the service-worker cache key from `ledgerflow-cache-v40` to `ledgerflow-cache-v41` and aligned the precache URL for `auto-cloud.js` with the current `v=31` URL. Applied consistently to root web assets, `www`, and the Android bundled web assets.

## Validation performed

- Parsed the root, `www`, and Android-bundled HTML.
- Checked inline JavaScript syntax with Node.js; no syntax errors were found in the checked inline scripts.
- Confirmed service-worker cache and `auto-cloud.js` version references are aligned.

## Remaining performance work

These changes improve accessibility semantics and resource connection setup, but they do not by themselves resolve the high Total Blocking Time. The current app still uses runtime Tailwind CDN generation and large embedded JavaScript blocks. Replacing runtime Tailwind with a compiled stylesheet and splitting/lazy-loading expensive reporting/import code are the next substantial optimizations. Those changes need functional browser testing across profile management, reports, imports, backups, offline mode, and Android WebView before they should be considered production-ready.

No new Lighthouse score is claimed: a live browser/Lighthouse rerun was not performed as part of this patch.
