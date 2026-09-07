import type { CapacitorConfig } from '@capacitor/cli';
const config: CapacitorConfig = { appId: 'com.ledgerflow.app', appName: 'LedgerFlow', webDir: 'www', server: { url: 'https://ledgerflow-pink.vercel.app', cleartext: false, androidScheme: 'https' }, android: { allowMixedContent: false, backgroundColor: '#059669' } };
export default config;
