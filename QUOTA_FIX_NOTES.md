# Google Sheets HTTP 429 cooldown patch

- Google Sheets quota cooldown is now persisted in localStorage, so page reloads and other tabs cannot reset it.
- Consecutive HTTP 429 errors use exponential backoff (starting at 65 seconds, capped at 15 minutes), while honoring Retry-After within that cap.
- Startup, automatic sync, and manual retry stop before making requests during cooldown.
- The UI reports Pending during quota pauses rather than treating the cooldown as a new failed profile read.
- Existing cached data and unsynced local changes are retained.
- Applied identically to web, www and Android bundled JS.

**Limitations:** This reduces client-side retry storms; it cannot increase the Google API project's quota or prevent other clients/devices from consuming it. Google Sheets limits may also require backend request batching and measurement. No live Google account/API test has been performed.
