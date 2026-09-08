import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.ledgerflow.app',
  appName: 'LedgerFlow',
  webDir: 'www',
  android: {
    allowMixedContent: false,
    backgroundColor: '#059669'
  }
};

export default config;
