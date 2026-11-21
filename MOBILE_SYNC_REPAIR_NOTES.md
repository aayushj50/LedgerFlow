# Mobile sync and profile reconciliation repair

Changes: preserve Android bearer session during account checks; validate sessions rather than treating cached account identity as authentication; support backend `authorizationUrl` and native plugin `open`; treat native OAuth callback as a session, not an authorization code; re-fetch cloud profiles on each sync; reconcile clean cached duplicate/stale profiles without deleting their stored data; refresh all profiles sequentially and repaint UI after cloud pull; route Sync Now through the retry flow; bump cloud script cache version to 48.

Limitations: live Google OAuth, Android APK, and Google Sheets API were not available to test. Test with a backup and verify actual cloud rows and profile count. Native Android uses the deployed web URL, so deploy the updated web build to the configured Vercel domain; updating only Android bundled assets will not update the remotely served app.
