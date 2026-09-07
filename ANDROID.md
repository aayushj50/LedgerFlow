# LedgerFlow Android APK

LedgerFlow uses one repository and one web codebase for both the website and Android app.

## Architecture

The Android application is a Capacitor shell that loads the production LedgerFlow website. Website changes are therefore immediately available inside the Android app without maintaining a second frontend codebase.

## First-time local setup

```bash
npm install
npx cap add android
npx cap sync android
```

Open Android Studio:

```bash
npx cap open android
```

## Automated builds

`.github/workflows/build-android.yml` runs whenever changes are pushed to `main`. It creates `LedgerFlow.apk` and publishes it to the `latest` GitHub release.

Stable download URL:

`https://github.com/aayushj50/LedgerFlow/releases/latest/download/LedgerFlow.apk`

For public distribution, configure APK signing before the first release and keep the keystore securely backed up.
