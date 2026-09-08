import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.ledgerflow.app',
  appName: 'LedgerFlow',
  webDir: 'www',
  // The Android app intentionally loads the deployed LedgerFlow application.
  // This keeps every web feature (AI, sync, imports, profiles and updates)
  // identical to the website instead of using an incomplete local asset copy.
  server: {
    url: 'https://ledgerflow-pink.vercel.app',
    cleartext: false,
    androidScheme: 'https'
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#059669'
  }
};

export default config;
