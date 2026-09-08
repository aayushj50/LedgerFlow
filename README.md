# LedgerFlow — Vercel + Automatic Google Sheets

This version removes the manual Google Apps Script / Master URL workflow.

## User flow

1. Open LedgerFlow on phone, tablet, or desktop.
2. Tap **Continue with Google**.
3. Grant LedgerFlow access to files it creates/uses in Google Drive.
4. LedgerFlow automatically creates **LedgerFlow Database** in the user's Google Drive.
5. The database is initialized with:
   - `ProfileSettings`
   - `Renames`
   - `Personal`
6. New profiles automatically become new tabs.
7. Transactions and profile settings sync automatically.
8. Signing into the same Google account on another device discovers the same database and profiles.

No Apps Script deployment is required.

## Google Cloud setup

Create/select a Google Cloud project and enable:

- Google Sheets API
- Google Drive API

Both APIs must be enabled in the same Google Cloud project as the OAuth Web Client ID.

Create an **OAuth 2.0 Client ID → Web application**.

Add the Vercel production URL to **Authorized JavaScript origins**, for example:

```text
https://ledgerflow-pink.vercel.app
```

Also add this exact value under **Authorized redirect URIs**:

```text
https://ledgerflow-pink.vercel.app
```

The Android Google sign-in flow uses this HTTPS URL as an intermediate OAuth callback before returning to `com.ledgerflow.app://oauth/callback`. Do not add the Android custom-scheme URI to Google Cloud for this Web OAuth client.

If you use a custom domain, add that HTTPS origin as well.

The application uses the narrow `drive.file` scope. Google documents this scope as the recommended per-file scope for Sheets/Drive integrations; LedgerFlow can create, find, and modify only the files it uses for the app. No full-Drive scope is requested.

The included `js/config.js` is already configured with the LedgerFlow Web OAuth client ID used for this build. If you create a different OAuth client, replace the `googleClientId` value there with that client ID.

## Google OAuth consent screen

Configure the OAuth branding/consent screen with:

- App name: LedgerFlow
- Homepage: your Vercel site
- Privacy policy: `/privacy.html`
- Terms: `/terms.html`

For initial development, add your own Google account as a test user. For a public production launch, complete Google's required OAuth publishing/verification steps.

## Background Google OAuth

This build uses Google Identity Services Authorization Code flow with a server-side refresh token. The browser only receives a secure HTTP-only session cookie; the Google refresh token and access tokens are handled by the Vercel Function. Google documents the authorization-code flow as the web flow that supports offline access and background API calls.

### Required Vercel environment variable

In Vercel, add:

```text
GOOGLE_CLIENT_SECRET=your OAuth Web Client secret
```

Do not put the client secret in `config.js`, `index.html`, Git, or any public file. The client ID is already included in `js/config.js`.

After adding the environment variable, redeploy the site.

### Startup behavior

LedgerFlow no longer starts an interactive Google OAuth flow during startup. It first renders the cached dashboard, then calls the backend session endpoint in the background. If the server-side refresh token is valid, the backend refreshes the Google access token and Google Sheets synchronization proceeds without opening Google in the browser.

If Google authorization has been revoked or the stored refresh token is invalid, the cached dashboard remains usable and the user can explicitly choose **Continue with Google**.

## Vercel deployment

The project is already structured for Vercel:

```text
index.html
manifest.json
sw.js
js/
  config.js
  auto-cloud.js
api/
  functions/
    ledgerflow.mjs
vercel.json
icon-192.png
icon-512.png
privacy.html
terms.html
```

Connect the folder/repository to Vercel and deploy it as a static site. Vercel automatically detects the function in `api/`.

No Google service-account key or Apps Script URL is required.

### Google OAuth behavior

This build uses Google Identity Services' browser token model. The included `js/config.js` contains the OAuth Web Client ID; no client secret or Vercel OAuth secret is required. Google documents that client secrets are not used for Web applications.

The app requests the `drive.file` scope. On startup it first renders the cached dashboard, then attempts a silent Google authorization request in the background using the remembered account as `login_hint` and `prompt: 'none'`. If Google can satisfy the request without user interaction, the app receives a fresh access token and synchronizes Google Sheets without showing a Google screen. If Google requires user interaction, the silent request fails without opening an account chooser; the cached dashboard remains available until the user explicitly presses **Continue with Google** or **Sync Now**.

Google's browser token model uses short-lived access tokens. Google notes that renewing an expired token may require a user gesture, so the app never forces an authorization screen during startup.

## Startup performance and session behavior

- LedgerFlow restores the last local profile snapshot immediately from browser storage.
- Google Sheets refresh runs in the background using a stale-while-revalidate flow, so the dashboard does not wait for Google before becoming usable.
- The last known spreadsheet ID is cached so normal refreshes do not perform a Drive-wide database search.
- Profile reads use a single Google Sheets `batchGet` request for transactions and settings.
- The remembered Google account is used as `login_hint` for silent authorization, which can skip the account chooser when Google can authorize silently.
- No Google OAuth screen is opened during startup.
- If silent authorization is unavailable, cached data remains usable and the user can explicitly reconnect from Settings or **Sync Now**.
- New transactions are written back to Google Sheets in the background after local state is updated.

## Existing LedgerFlow data

The automatic database created by this version is a new Drive-owned spreadsheet. The existing manually configured Apps Script database is not modified or deleted.

Before switching production users to this build, migrate any existing transactions/profiles into the new automatically created database or add a one-time migration flow if old data must be preserved automatically.

## Security model

- Google Identity Services provides the browser authorization flow.
- The OAuth Web Client ID is public application configuration and is included in `js/config.js`; no client secret is shipped to the browser.
- Google access tokens remain in memory only and are sent to the same-origin Vercel Function as bearer tokens.
- The Vercel Function forwards the bearer token to Google Drive/Sheets APIs and does not persist Google refresh tokens.
- Each user's Google account can access only the files authorized by that account and the `drive.file` scope.
- The database spreadsheet is marked with a private Drive `appProperties` marker so the app can rediscover it on another device.

## Local development

Run LedgerFlow through Vercel Dev so `/api/ledgerflow` is routed to the Vercel Function:

```powershell
npm install
npx vercel dev --port 3000
```

Open `http://localhost:3000`. The service worker deliberately bypasses `/api/*` and `/.api/*` so API responses are never cached.



## Startup OAuth behavior
Google OAuth is never launched automatically during startup. The app renders cached data first and only uses an already-valid browser-session access token for background sync. Interactive authorization is available only from an explicit user action. This avoids mobile/PWA Google authorization pages appearing over the dashboard.


## v2.3.0 Multi-provider import parser
PDF imports now detect Paytm, Google Pay, PhonePe and Navi UPI before bank names appearing inside transaction rows. Known Paytm statements are parsed from the Passbook Payments History section and statement summary totals are excluded. Bank-specific and generic statement parsers remain fallbacks.

## AI provider configuration

LedgerFlow uses a server-side provider chain for transaction imports:

1. Local parsing and learned merchant categories in the app whenever possible.
2. Gemini when `GEMINI_API_KEY` is configured.
3. OpenRouter when `OPENROUTER_API_KEY` is configured.
4. Optional OpenAI fallback when `OPENAI_API_KEY` is configured.

Add secrets only in Vercel Environment Variables. Never expose them through frontend variables, Android assets, or GitHub commits.

Recommended Vercel variables:

- `AI_PRIMARY_PROVIDER=gemini`
- `GEMINI_API_KEY=<your key>`
- `GEMINI_TRANSACTION_MODEL=gemini-2.5-flash`
- `OPENROUTER_API_KEY=<your key>`
- `OPENROUTER_TRANSACTION_MODEL=openrouter/free`
- `APP_URL=https://ledgerflow-pink.vercel.app`

The server automatically tries the next configured provider when the primary provider fails. Free-provider quotas and availability can still change, so no third-party cloud provider should be treated as permanently unlimited.
