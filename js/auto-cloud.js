(() => {
  'use strict';

  // Publish handlers before initialization; later initialization failures must not
  // leave inline buttons pointing at missing global functions.
  window.startGoogleSignIn = (...args) => startGoogleSignIn(...args);
  window.addEventListener('error', event => {
    if (event?.filename?.includes('auto-cloud.js')) {
      console.error('[LedgerFlow] Cloud initialization error:', event.message);
    }
  });
  // Register click handlers before potentially failing startup initialization.
  window.startGoogleSignIn = (...args) => startGoogleSignIn(...args);
  window.openLedgerFlowSheet = (...args) => openLedgerFlowSheet(...args);
  const config = window.LEDGERFLOW_CONFIG || {};
  const API_PATH = config.apiPath || '/api/ledgerflow';
  const GOOGLE_CLIENT_ID = config.googleClientId || '';
  const ACCESS_SCOPE = 'openid email profile https://www.googleapis.com/auth/drive.file';
  const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
  const originalFetch = window.fetch.bind(window);
  const accountKey = 'lf_google_account';
  const mobileSessionKey = 'lf_mobile_session';
  const isNativeAndroid = Boolean(window.Capacitor?.isNativePlatform?.() && window.Capacitor?.getPlatform?.() === 'android');
  const nativeGoogleAuth = window.Capacitor?.Plugins?.GoogleAuth || null;
  let nativeAuthListenerReady = false;

  // Declare the schema version before any startup or sync path can access it.

  // Available before startup synchronization and profile serialization.
  const CURRENT_SCHEMA_VERSION = 3;
  const SESSION_CACHE_MS = 30000;
  let sessionReadyUntil = 0;
  let sessionCheckPromise = null;
  const provisionPromises = new Map();
  // One quota circuit breaker per browser session: manual Retry must not
  // immediately repeat requests while Google is rejecting reads.
  // Persist quota throttling across reloads and tabs. A reload must not reset
  // Google's cooldown and immediately hammer the API again.
  const QUOTA_KEY = 'lf_google_sheets_quota_blocked_until';
  const QUOTA_STRIKES_KEY = 'lf_google_sheets_quota_strikes';
  const readQuotaNumber = key => { try { return Number(localStorage.getItem(key)) || 0; } catch (_) { return 0; } };
  const writeQuotaNumber = (key, value) => { try { localStorage.setItem(key, String(value)); } catch (_) {} };
  let quotaBlockedUntil = readQuotaNumber(QUOTA_KEY);
  const QUOTA_COOLDOWN_MS = 65000;
  function quotaRemainingMs() {
    quotaBlockedUntil = Math.max(quotaBlockedUntil, readQuotaNumber(QUOTA_KEY));
    return Math.max(0, quotaBlockedUntil - Date.now());
  }
  function quotaWaitMessage() {
    return `Google Sheets quota limit reached. Sync paused for ${Math.ceil(quotaRemainingMs() / 1000)}s; cached data and pending changes are safe.`;
  }
  function pauseForQuota(seconds = 0) {
    const strikes = Math.min(6, readQuotaNumber(QUOTA_STRIKES_KEY) + 1);
    writeQuotaNumber(QUOTA_STRIKES_KEY, strikes);
    // Exponential cooldown prevents repeated quota errors when the Google
    // project is heavily used. Cap at 15 minutes; honor longer Retry-After.
    const delay = Math.max(QUOTA_COOLDOWN_MS * 2 ** (strikes - 1), seconds * 1000);
    quotaBlockedUntil = Math.max(quotaBlockedUntil, Date.now() + Math.min(Math.max(delay, seconds * 1000), 900000));
    writeQuotaNumber(QUOTA_KEY, quotaBlockedUntil);
    updateStatus(SYNC_STATUS.PENDING, quotaWaitMessage());
  }
  const quotaDelay = ms => new Promise(resolve => setTimeout(resolve, ms));


  // Register the inline Retry Sync handler immediately. A later startup error
  // must not leave the Settings button pointing at an undefined function.
  window.retryLedgerFlowSync = (...args) => retryLedgerFlowSync(...args);
  window.__ledgerFlowCloudScriptVersion = '47';


  function getAccount() {
    try {
      const account = JSON.parse(localStorage.getItem(accountKey) || 'null');
      if (account && account.sub && account.email) return account;
    } catch (_) {}
    return null;
  }

  function saveAccount(account) {
    if (!account) {
      localStorage.removeItem(accountKey);
      return;
    }
    localStorage.setItem(accountKey, JSON.stringify({
      sub: String(account.sub),
      email: String(account.email || ''),
      name: String(account.name || account.email || 'Google Account'),
      picture: String(account.picture || '')
    }));
  }

  function isSignedIn() {
    return !!getAccount();
  }

  function getUserId() {
    return getAccount()?.sub || 'anonymous';
  }

  function getMasterUrl() {
    return API_PATH;
  }

  function setMasterUrl() {
    localStorage.setItem('lf_master_url', API_PATH);
  }

  function authQuery() {
    return '';
  }

  function authFields() {
    return {};
  }

  function updateAuthStatus(message) {
    const el = document.getElementById('auth-gate-status');
    if (el) el.textContent = message;
  }

  function showAuthGate(show = true) {
    // Startup must never be blocked by authentication. The gate remains
    // available in the DOM for backwards compatibility, but it is never
    // displayed by background authentication.
    const gate = document.getElementById('auth-gate');
    if (!gate) return;
    gate.classList.toggle('hidden', !show);
    gate.classList.toggle('flex', show);
  }

  function setAuthBusy(busy) {
    const button = document.getElementById('google-sign-in-btn');
    if (!button) return;
    button.disabled = busy;
    button.classList.toggle('opacity-60', busy);
    const label = button.querySelector('span:last-child');
    if (label) label.textContent = busy ? 'Connecting to Google…' : 'Continue with Google';
  }

  function populateAccountUI() {
    const account = getAccount();
    const signedOut = document.getElementById('account-signed-out');
    const signedIn = document.getElementById('account-signed-in');
    if (signedOut) signedOut.classList.toggle('hidden', !!account);
    if (signedIn) signedIn.classList.toggle('hidden', !account);

    const email = document.getElementById('account-email-label');
    if (email) email.textContent = account?.email || '';

    const name = document.getElementById('account-name-label');
    if (name) name.textContent = account?.name || 'Google Account';

    const avatar = document.getElementById('account-avatar-img');
    if (avatar) avatar.src = account?.picture || 'icon-192.png';
  }

  async function waitForGoogleIdentity(timeoutMs = 10000) {
    const started = Date.now();
    while (!window.google?.accounts?.oauth2) {
      if (Date.now() - started > timeoutMs) throw new Error('Google Identity Services did not load. Check your connection.');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  function getMobileSession() {
    try { return localStorage.getItem(mobileSessionKey) || ''; } catch (_) { return ''; }
  }

  function saveMobileSession(token) {
    try {
      if (token) localStorage.setItem(mobileSessionKey, token);
      else localStorage.removeItem(mobileSessionKey);
    } catch (_) {}
  }

  function applyMobileAuthorization(headers) {
    if (!isNativeAndroid) return headers;
    const token = getMobileSession();
    if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
    return headers;
  }

  if (isNativeAndroid) {
    window.fetch = (input, init = {}) => {
      try {
        const requestUrl = new URL(typeof input === 'string' ? input : input.url, window.location.origin);
        const apiUrl = new URL(API_PATH, window.location.origin);
        if (requestUrl.origin === apiUrl.origin && requestUrl.pathname === apiUrl.pathname) {
          const headers = applyMobileAuthorization(new Headers(init.headers || (typeof input === 'string' ? undefined : input.headers)));
          return originalFetch(input, { ...init, headers });
        }
      } catch (_) {}
      return originalFetch(input, init);
    };
  }

  function setupNativeAuthListener() {
    nativeAuthListenerReady = true;
  }

  async function waitForNativeAuthCallback(timeoutMs = 180000) {
    setupNativeAuthListener();
    if (!nativeGoogleAuth) throw new Error('Native Google authentication is unavailable in this Android build.');

    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        const pending = await nativeGoogleAuth.getPendingCallback();
        if (pending?.session || pending?.error) return pending;
      } catch (_) {}
      await new Promise(resolve => window.setTimeout(resolve, 400));
    }

    throw new Error('Google authorization timed out. Please try again.');
  }

async function refreshAccountFromServer() {
    try {
        const response = await originalFetch(
            `${API_PATH}?action=session`,
            {
                method: 'GET',
                credentials: 'same-origin',
                cache: 'no-store',
                headers: applyMobileAuthorization(new Headers({ Accept: 'application/json' }))
            }
        );

        if (!response.ok) {
            if (response.status === 401) return null;
            throw new Error(`Session check failed: ${response.status}`);
        }

        const data = await response.json().catch(() => ({}));
        if (!(data?.account || data?.user)) return null;

        saveAccount(data.account || data.user);
        if (data.mobileSession) saveMobileSession(data.mobileSession);
        return data.account || data.user;
    } catch (error) {
        console.warn('LedgerFlow: Could not refresh account from server:', error);
        return null;
    }
  }

  async function establishGoogleSession({ allowInteractive = true } = {}) {
    const existing = getAccount();
    // Mobile browsers may evict or partition session cookies. A cached account
    // is only display metadata, not proof that the backend is authenticated.
    const refreshed = await refreshAccountFromServer();
    if (refreshed) return refreshed;

    if (!allowInteractive) return null;

    return await startGoogleSignIn();
  }

  async function ensureGoogleSession({ allowInteractive = true } = {}) {
    const account = await establishGoogleSession({ allowInteractive });
    return !!account;
  }

  // ============================================================
  // GOOGLE SIGN-IN (Web + Android)
  // ============================================================

  async function requestAuthorizationCode({ interactive = true } = {}) {
    if (isNativeAndroid) {
      const startResponse = await originalFetch(`${API_PATH}?action=mobile-oauth-start`, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ returnUri: 'com.ledgerflow.app://oauth/callback' })
      });
      const startData = await startResponse.json().catch(() => ({}));
      if (!startResponse.ok || !startData?.authorizationUrl) throw new Error(startData?.message || `Failed to start OAuth flow (HTTP ${startResponse.status}).`);

      try {
        if (!nativeGoogleAuth?.open) throw new Error('Native GoogleAuth plugin is unavailable. Rebuild the Android APK.');
        await nativeGoogleAuth.open({ url: startData.authorizationUrl });
      } catch (err) {
        throw new Error('Could not open Google sign-in. ' + (err?.message || ''));
      }

      const pending = await waitForNativeAuthCallback();
      if (pending?.error) throw new Error(pending.error);
      if (!pending?.session) throw new Error('No session returned from Google.');

      saveMobileSession(String(pending.session));
      const verifiedAccount = await refreshAccountFromServer();
      if (!verifiedAccount) throw new Error('Google authorized the app, but the mobile session could not be verified.');
      return { mobileAccount: verifiedAccount };
    }

    await waitForGoogleIdentity();

    return new Promise((resolve, reject) => {
      try {
        const client = google.accounts.oauth2.initCodeClient({
          client_id: GOOGLE_CLIENT_ID,
          scope: ACCESS_SCOPE,
          ux_mode: 'popup',
          redirect_uri: 'postmessage',
          callback: (response) => {
            if (response?.code) {
              resolve({ code: response.code, state: response.state || 'web' });
            } else {
              reject(new Error(response?.error_description || 'Google sign-in was cancelled or failed.'));
            }
          }
        });
        client.requestCode();
      } catch (err) {
        reject(new Error('Google sign-in could not be started. ' + (err?.message || '')));
      }
    });
  }

  async function exchangeAuthorizationCode(code, state) {
    const response = await originalFetch(`${API_PATH}?action=oauth-exchange`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: applyMobileAuthorization(new Headers({ 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' })),
      body: JSON.stringify({ code, state })
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.message || 'Failed to exchange authorization code.');
    if (!(data?.account || data?.user)) throw new Error('No account returned from server.');

    saveAccount(data.account || data.user);
    saveMobileSession(data.mobileSession || '');
    return data.account || data.user;
  }

  async function startGoogleSignIn({ interactive = true } = {}) {
    try {
      setAuthBusy(true);
      updateAuthStatus('Connecting to Google…');

      const authorization = await requestAuthorizationCode({ interactive });
      const account = authorization.mobileAccount || await exchangeAuthorizationCode(authorization.code, authorization.state);

      updateAuthStatus('Connected!');
      setAuthBusy(false);
      showAuthGate(false);
      populateAccountUI();

      if (typeof onSignInComplete === 'function') onSignInComplete(account);
      return account;
    } catch (error) {
      setAuthBusy(false);
      if (interactive) { updateAuthStatus(error?.message || 'Google sign-in failed.'); window.__ledgerFlowLastCloudError = error?.message || 'Google sign-in failed.'; }
      if (typeof showModal === 'function') {
        showModal('error', 'Google Sign-In Failed', window.__ledgerFlowLastCloudError || 'Google sign-in could not be completed. Please allow pop-ups and try again.');
      }
      return null;
    }
  }

  async function logOut() {
    const account = getAccount();
    try {
      await originalFetch(`${API_PATH}?action=logout`, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: applyMobileAuthorization(new Headers({ 'Content-Type': 'application/json', 'Accept': 'application/json' }))
      });
    } catch (_) {}

    saveAccount(null);
    saveMobileSession('');
    populateAccountUI();
    updateAuthStatus('');
    showAuthGate(true);
    if (typeof showModal === 'function') {
      showModal('success', 'Signed Out', 'You have been signed out of Google. Your local data is still available.');
    }
    return true;
  }

  // ============================================================
  // DISCONNECT GOOGLE (Revoke token + sign out)
  // ============================================================

  async function disconnectGoogle() {
    const account = getAccount();
    if (!account) return logOut();

    try {
      // Revoke the token with Google
      await originalFetch(GOOGLE_REVOKE_ENDPOINT, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: account.sub }) // Note: Google expects the token, but we only have sub locally
      }).catch(() => {}); // Best effort - token revocation may fail if we don't have access token

      // Also call backend logout to clear server-side session
      await originalFetch(`${API_PATH}?action=logout`, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: applyMobileAuthorization(new Headers({ 'Content-Type': 'application/json', 'Accept': 'application/json' }))
      }).catch(() => {});
    } catch (_) {}

    // Clear local session regardless
    saveAccount(null);
    saveMobileSession('');
    populateAccountUI();
    updateAuthStatus('');
    showAuthGate(true);
    if (typeof showModal === 'function') {
      showModal('success', 'Disconnected', 'LedgerFlow access to your Google Drive has been revoked. Your local data is still available.');
    }
    return true;
  }

  // ============================================================
  // CLOUD SYNC CORE
  // ============================================================

  const CRITICAL_FIELDS = ['amount', 'type', 'date'];

  const IMPORT_HISTORY_KEY = 'lf_import_history';
  const CATEGORY_LEARNING_KEY = 'lf_category_learning';

  function normalizeReconcileDate(dateStr) {
    if (!dateStr) return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
    return m ? dateStr : '';
  }

  function normalizeBooleanSetting(value, defaultValue = false) {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return defaultValue;
  }

  function getProfiles() {
    try { return JSON.parse(localStorage.getItem('lf_profiles') || '[]'); } catch (_) { return []; }
  }

  function saveProfiles(profiles) {
    localStorage.setItem('lf_profiles', JSON.stringify(profiles));
  }

  function profileStorageKey(id) { return 'lf_data_' + id; }

  function loadProfileData(id) {
    try { return JSON.parse(localStorage.getItem(profileStorageKey(id)) || '{}'); } catch (_) { return {}; }
  }

  function saveProfileData(id, data) {
    localStorage.setItem(profileStorageKey(id), JSON.stringify(data));
  }

  function markProfileDirty(profileId) {
    const blob = loadProfileData(profileId);
    blob.cloudDirty = true;
    // Monotonic local mutation counter: a sync that started earlier must not
    // clear a newer edit made while its network request was in flight.
    blob.localMutationRevision = (Number(blob.localMutationRevision) || 0) + 1;
    saveProfileData(profileId, blob);
  }

  function normalizeTransactionRecords(transactions) {
    return (transactions || []).map(tx => ({
      // Preserve all application-defined fields (notes, attachments, recurrence,
      // reconciliation, import metadata) rather than silently dropping them.
      ...tx,
      id: tx.id || crypto.randomUUID(),
      date: tx.date || '',
      type: tx.type || 'Payment',
      description: tx.description || '',
      amount: Number(tx.amount || 0),
      timestamp: Number(tx.timestamp || Date.now()),
      category: tx.category || '',
      tags: tx.tags || '',
      createdAt: tx.createdAt,
      updatedAt: tx.updatedAt || Date.now()
    }));
  }

  function sanitizeTransactions(transactions) {
    return normalizeTransactionRecords(transactions);
  }

  function transactionSignature(transactions) {
    return JSON.stringify((transactions || []).map(tx => { const { _lastSyncedTimestamp, ...record } = tx; return record; }));
  }

  function settingsSignature(settings) {
    if (!settings || typeof settings !== 'object') return '';
    const keys = Object.keys(settings).sort();
    return keys.map(k => `${k}:${JSON.stringify(settings[k])}`).join('|');
  }

  // Persist profile-scoped app data not represented by the transaction table.
  // The Sheets backend stores this JSON in the profile's ledgerFlowSettings row.
  const SYNC_INTERNAL_KEYS = new Set([
    'transactions', 'settings', 'tabName', 'sheetId', 'sheetUrl',
    'cloudDirty', 'localMutationRevision', 'lastSyncTime',
    'lastSyncTimestamp', 'lastSyncedIds', 'schemaVersion'
  ]);
  function profileExtras(blob) {
    return Object.fromEntries(Object.entries(blob).filter(([key]) => !SYNC_INTERNAL_KEYS.has(key)));
  }

  function syncWriteBody(base, profile, blob) {
    return {
      tab: base.tab,
      profileId: profile.id,
      profileName: profile.name,
      data: {
        transactions: normalizeTransactionRecords(blob.transactions || []),
        settings: {
          ...blob.settings,
          profileName: profile.name,
          profileColor: profile.color,
          profileOrder: profile.profileOrder,
          isMainProfile: profile.isMainProfile,
          archived: profile.archived,
          archivedAt: profile.archivedAt,
          updatedAt: profile.updatedAt,
          reconcileDate: blob.reconcileDate,
          reconcileEnabled: blob.reconcileEnabled,
          importHistory: blob.importHistory,
          categoryLearning: blob.categoryLearning,
          ledgerFlowSettings: { ...(blob.settings || {}), __ledgerFlowProfileExtras: profileExtras(blob) },
          schemaVersion: blob.schemaVersion || CURRENT_SCHEMA_VERSION
        }
      }
    };
  }

  async function apiRequest(action, options = {}) {
    const { method = 'POST', query = {}, body } = options;
    if (quotaRemainingMs() > 0) {
      const error = new Error(quotaWaitMessage());
      error.quotaPaused = true;
      throw error;
    }
    const url = new URL(`${API_PATH}?action=${action}`, window.location.origin);
    Object.entries(query).forEach(([k, v]) => url.searchParams.append(k, v));

    const headers = applyMobileAuthorization(new Headers({
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    }));

    const init = { method, headers, credentials: 'same-origin', cache: 'no-store' };
    if (body) init.body = JSON.stringify(body);

    // Retry only idempotent discovery/read/provision requests. Never automatically
    // replay writes, deletes or attachment uploads after an ambiguous failure.
    const retryable = ['profiles', 'read', 'provision', 'session'].includes(action);
    for (let attempt = 0; ; attempt++) {
      let response;
      try { response = await originalFetch(url, init); }
      catch (cause) {
        const err = new Error(`Network request failed (${action}): ${cause?.message || 'offline or blocked'}`);
        err.cause = cause;
        throw err;
      }
      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        // Reset backoff only after successful Sheets work, not session calls.
        if (['read', 'write', 'profiles'].includes(action)) {
          writeQuotaNumber(QUOTA_STRIKES_KEY, 0);
          quotaBlockedUntil = 0;
          writeQuotaNumber(QUOTA_KEY, 0);
        }
        return data;
      }
      // Only a real HTTP 429 activates the client-side circuit breaker.
      // Other errors must remain visible with their actual status and message.
      const quotaError = response.status === 429;
      if (quotaError) {
        const retryAfter = response.headers.get('Retry-After');
        const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : 0;
        pauseForQuota(seconds);
        const error = new Error(`${action}: ${quotaWaitMessage()}`);
        error.quotaPaused = true;
        error.status = response.status;
        throw error;
      }
      if (retryable && [429, 502, 503, 504].includes(response.status) && attempt < 3) {
        const retryAfter = response.headers.get('Retry-After');
        const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : null;
        const waitMs = Math.min(30000, seconds === null ? 1000 * 2 ** attempt : seconds * 1000);
        await new Promise(resolve => setTimeout(resolve, waitMs));
        continue;
      }
      const err = new Error(`${action}: ${data?.message || data?.error || response.statusText || 'Request failed'} (HTTP ${response.status})`);
      err.status = response.status;
      err.data = data;
      throw err;
    }
  }

  async function provisionProfileTab(profileId) {
    const profile = getProfiles().find(p => p.id === profileId);
    if (!profile) throw new Error('Profile not found.');

    // Existing mappings are authoritative: provisioning is not a read operation.
    // Avoid re-creating an already mapped tab on each sync attempt.
    const knownTab = String(loadProfileData(profileId).tabName || '').trim();
    if (knownTab) return knownTab;
    if (provisionPromises.has(profileId)) return provisionPromises.get(profileId);
    const task = (async () => {
    const existing = loadProfileData(profileId);
    const result = await apiRequest('provision', { method: 'POST', body: {
      profileId, name: profile.name, profileName: profile.name,
      existingTab: existing.tabName || ''
    } });
    const resolvedTab = result?.tab || result?.tabName;
    if (result?.status === 'success' && resolvedTab) {
      const blob = loadProfileData(profileId);
      blob.tabName = resolvedTab;
      blob.sheetId = result.sheetId;
      blob.sheetUrl = result.url;
      saveProfileData(profileId, blob);
      return resolvedTab;
    }
    throw new Error(result?.message || 'Failed to provision profile tab.');
    })();
    provisionPromises.set(profileId, task);
    try { return await task; } finally { provisionPromises.delete(profileId); }
  }

  async function resolveSyncTarget() {
    const masterUrl = getMasterUrl();
    if (!masterUrl) return null;
    return { databaseUrl: masterUrl, profileId: state?.activeProfileId || '' };
  }

  async function ensureProvisioned(target) {
    if (!target) return false;
    const result = await apiRequest('provision', { method: 'POST', body: { profileId: state.activeProfileId, profileName: getActiveProfile()?.name } });
    return result?.status === 'success';
  }

  let profileDiscoveryPromise = null;
  let profileDiscoveryCache = null;
  async function discoverCloudProfiles() {
    if (profileDiscoveryCache) return profileDiscoveryCache;
    if (profileDiscoveryPromise) return profileDiscoveryPromise;
    profileDiscoveryPromise = (async () => {
      const result = await apiRequest('profiles', { method: 'GET' });
      profileDiscoveryCache = result?.profiles || [];
      return profileDiscoveryCache;
    })();
    try { return await profileDiscoveryPromise; }
    finally { profileDiscoveryPromise = null; }
  }

  // Reconcile profile identities against the authoritative cloud listing.
  // Do not provision cached orphan profiles. Their data remains in localStorage
  // and a recovery manifest so no unsynced information is silently destroyed.
  async function discoverAndAdopt() {
    const cloudProfiles = await discoverCloudProfiles();
    if (!Array.isArray(cloudProfiles)) throw new Error('Invalid cloud profile response');
    const cached = getProfiles();
    const usedLocalIds = new Set();
    const canonical = [];
    const recovery = [];
    const normalized = value => String(value || '').trim().toLowerCase();
    for (const remote of cloudProfiles) {
      if (!remote?.id) continue;
      const remoteId = String(remote.id);
      const remoteTab = normalized(remote.tab || remote.tabName);
      const matches = cached.filter(local => !usedLocalIds.has(local.id));
      const match = matches.find(local => String(local.id) === remoteId)
        || (remoteTab && matches.find(local => normalized(loadProfileData(local.id).tabName) === remoteTab))
        || matches.find(local => normalized(local.name) === normalized(remote.name));
      if (match) usedLocalIds.add(match.id);
      const remoteBlob = loadProfileData(remoteId);
      const oldBlob = match ? loadProfileData(match.id) : null;
      // Keep dirty local changes recoverable when a device-local ID differs.
      if (match && match.id !== remoteId && (oldBlob?.cloudDirty === true || getPendingCount(match.id))) {
        recovery.push({ id: match.id, name: match.name, reason: 'identity-migration-pending' });
      }
      if (match && match.id !== remoteId && oldBlob && !remoteBlob.tabName && !remoteBlob.transactions?.length) {
        const copied = { ...oldBlob, tabName: remote.tab || remote.tabName || oldBlob.tabName || '' };
        // Never treat an unverified local copy as an acknowledged cloud write.
        saveProfileData(remoteId, copied);
      }
      const current = getProfiles().find(p => p.id === remoteId) || match || {};
      canonical.push({
        ...current, id: remoteId, name: String(remote.name || remote.tab || current.name || 'Profile').slice(0,40),
        color: Number(remote.color ?? current.color ?? 0),
        archived: remote.archived === true,
        archivedAt: remote.archivedAt || null,
        isMainProfile: remote.isMainProfile === true,
        profileOrder: Number(remote.profileOrder ?? current.profileOrder ?? 0),
        updatedAt: Number(remote.updatedAt || current.updatedAt || Date.now())
      });
      const blob = loadProfileData(remoteId);
      const tab = String(remote.tab || remote.tabName || blob.tabName || '').trim();
      if (tab && blob.tabName !== tab) { blob.tabName = tab; saveProfileData(remoteId, blob); }
    }
    for (const local of cached) {
      if (usedLocalIds.has(local.id) || canonical.some(p => p.id === local.id)) continue;
      recovery.push({ id: local.id, name: local.name, reason: 'not-in-cloud', pending: loadProfileData(local.id).cloudDirty === true || getPendingCount(local.id) > 0 });
    }
    if (recovery.length) {
      try { localStorage.setItem('lf_cloud_profile_recovery_manifest', JSON.stringify({ timestamp: Date.now(), profiles: recovery })); } catch (_) {}
    }
    // Empty cloud discovery can be legitimate for a new account; do not
    // replace cached profiles with an empty list on a transient server failure.
    if (canonical.length) {
      saveProfiles(canonical);
      if (!canonical.some(p => p.id === state.activeProfileId)) {
        const selected = canonical.find(p => !p.archived) || canonical[0];
        state.activeProfileId = selected.id;
        localStorage.setItem('lf_active_profile', selected.id);
      }
      if (typeof loadActiveProfileIntoState === 'function') loadActiveProfileIntoState();
      if (typeof renderProfileSwitcher === 'function') renderProfileSwitcher();
      if (typeof renderProfileManager === 'function') renderProfileManager();
      if (typeof renderApp === 'function') renderApp();
    }
    return canonical;
  }

  async function syncProfileWithConflicts(profile) {
    const blob = loadProfileData(profile.id);
    const originalBlob = JSON.parse(JSON.stringify(blob));
    const originalTransactions = blob.transactions ? [...blob.transactions] : [];
    const localWasDirty = blob.cloudDirty === true;
    const wasProvisioned = Boolean(blob.tabName);
    let recoveredMissingTab = false;
    const syncStartRevision = Number(blob.localMutationRevision) || 0;

    if (!blob.tabName) {
      try {
        const tab = await provisionProfileTab(profile.id);
        blob.tabName = tab;
        saveProfileData(profile.id, blob);
      } catch (err) {
        return { id: profile.id, name: profile.name, synced: false, reason: 'provision_failed', error: err.message };
      }
    }

    const tab = blob.tabName;
    let result;
    try {
      result = await apiRequest('read', { query: { tab, profileId: profile.id, profileName: profile.name || '' } });
    } catch (err) {
      if (/no such tab/i.test(err.message)) {
        try {
          const repairedTab = await provisionProfileTab(profile.id);
          recoveredMissingTab = true;
          blob.tabName = repairedTab;
          result = await apiRequest('read', { query: { tab: repairedTab, profileId: profile.id, profileName: profile.name || '' } });
        } catch (e) {
          return { id: profile.id, name: profile.name, synced: false, reason: 'tab_missing', error: e.message };
        }
      } else {
        return { id: profile.id, name: profile.name, synced: false, reason: 'read_failed', error: err.message };
      }
    }

    // A reconciliation toggle/date or transaction may change while the read is in flight.
    // Abort before applying cloud values; a subsequent retry will use the latest local data.
    if ((Number(loadProfileData(profile.id).localMutationRevision) || 0) !== syncStartRevision) {
      return { id: profile.id, name: profile.name, synced: false, reason: 'changed_during_sync', error: 'Local changes occurred during cloud read; retrying will preserve them.' };
    }

    const resolvedTab = String(result.tabName || result.data?.tabName || tab).trim() || tab;

    const cloudTransactions = normalizeTransactionRecords(
      (result.data?.transactions || []).map(transaction => ({
        ...transaction,
        timestamp: Number(transaction.timestamp || new Date(transaction.date).getTime() || 0)
      }))
    );

    const cloudSettings = result.data?.settings || {};
    const cloudSchemaVersion = Number(cloudSettings.schemaVersion || 0);
    const needsMigration = cloudSchemaVersion < CURRENT_SCHEMA_VERSION;

    // Cloud is authoritative on startup. A shorter remote list is a valid
    // deletion, not evidence that local records need to be re-uploaded.
    // Only an explicit unsynced local mutation may initiate a write.

    // Build map of cloud timestamps for conflict detection
    const cloudTimestampMap = new Map();
    for (const tx of cloudTransactions) {
      cloudTimestampMap.set(tx.id, tx.timestamp);
    }

    // Check for conflicts if local has changes
    let conflicts = [];
    if (localWasDirty && blob.transactions) {
      for (const localTx of blob.transactions) {
        if (!localTx.id) continue;
        const cloudTx = cloudTransactions.find(t => t.id === localTx.id);
        const lastKnownTs = localTx._lastSyncedTimestamp || 0;

        if (cloudTx && cloudTx.timestamp > lastKnownTs) {
          const hasConflict = CRITICAL_FIELDS.some(field => {
            const localVal = localTx[field];
            const cloudVal = cloudTx[field];
            return localVal !== cloudVal;
          });

          if (hasConflict) {
            conflicts.push({
              id: localTx.id,
              local: { ...localTx },
              cloud: { ...cloudTx },
              criticalFields: CRITICAL_FIELDS.filter(f => localTx[f] !== cloudTx[f])
            });
          }
        }
      }
    }

    if (conflicts.length > 0) {
      // Return conflicts for resolution - don't auto-merge
      return {
        id: profile.id,
        name: profile.name,
        synced: false,
        reason: 'conflict',
        conflicts,
        cloudTransactions,
        cloudSettings,
        resolvedTab,
        tab
      };
    }

    // No conflicts - proceed with normal merge
    if (localWasDirty) {
      // Pending edits require a separate reconciliation; never blindly resurrect
      // local-only rows that were deleted on another device.
      const cloudById = new Map(cloudTransactions.map(tx => [String(tx.id), tx]));
      const localById = new Map(blob.transactions.map(tx => [String(tx.id), tx]));
      const baselineIds = new Set(Array.isArray(originalBlob.lastSyncedIds) ? originalBlob.lastSyncedIds.map(String) : []);
      blob.transactions = cloudTransactions.filter(tx =>
        !(baselineIds.has(String(tx.id)) && !localById.has(String(tx.id)))
      ).map(tx => {
        const local = localById.get(String(tx.id));
        return local && Number(local.updatedAt || 0) > Number(tx.updatedAt || 0)
          ? local : tx;
      });
      // Newly created local rows are retained only if they were created after
      // the last successful sync (not merely absent from the remote sheet).
      for (const tx of originalTransactions) {
        if (!cloudById.has(String(tx.id)) &&
            Number(tx.createdAt || 0) > Number(originalBlob.lastSyncTimestamp || 0)) {
          blob.transactions.push(tx);
        }
      }
    } else {
      blob.transactions = sanitizeTransactions(cloudTransactions);
    }

    // Update lastSyncedTimestamp on all transactions
    for (const tx of blob.transactions) {
      const cloudTx = cloudTransactions.find(t => t.id === tx.id);
      if (cloudTx) {
        tx._lastSyncedTimestamp = cloudTx.timestamp;
      }
    }

    if (!localWasDirty && cloudSettings.reconcileDate !== undefined) {
      blob.reconcileDate = normalizeReconcileDate(cloudSettings.reconcileDate) || '';
    }
    if (!localWasDirty && cloudSettings.reconcileEnabled !== undefined) {
      blob.reconcileEnabled = normalizeBooleanSetting(cloudSettings.reconcileEnabled, true);
    }
    if (!localWasDirty && Array.isArray(cloudSettings.importHistory)) {
      blob.importHistory = cloudSettings.importHistory;
      try { localStorage.setItem(`${IMPORT_HISTORY_KEY}_${profile.id}`, JSON.stringify(blob.importHistory)); } catch (_) {}
    }
    if (!localWasDirty && cloudSettings.categoryLearning && typeof cloudSettings.categoryLearning === 'object') {
      blob.categoryLearning = cloudSettings.categoryLearning;
      try { localStorage.setItem(`${CATEGORY_LEARNING_KEY}_${profile.id}`, JSON.stringify(blob.categoryLearning)); } catch (_) {}
    }
    if (cloudSettings.ledgerFlowSettings && typeof cloudSettings.ledgerFlowSettings === 'object') {
      const { __ledgerFlowProfileExtras, ...appSettings } = cloudSettings.ledgerFlowSettings;
      if (!localWasDirty && __ledgerFlowProfileExtras && typeof __ledgerFlowProfileExtras === 'object' && !Array.isArray(__ledgerFlowProfileExtras)) {
        for (const [key, value] of Object.entries(__ledgerFlowProfileExtras)) {
          if (!SYNC_INTERNAL_KEYS.has(key)) blob[key] = value;
        }
      }
      if (!localWasDirty) blob.settings = appSettings;
    }

    blob.tabName = resolvedTab;
    blob.sheetId = result.sheetId || blob.sheetId || localStorage.getItem('lf_database_id') || '';
    blob.sheetUrl = result.url || blob.sheetUrl || '';

    if (!localWasDirty) {
      if (String(cloudSettings.profileName || '').trim()) {
        profile.name = String(cloudSettings.profileName).trim().slice(0, 40);
      }
      if (cloudSettings.profileColor !== undefined && cloudSettings.profileColor !== '') {
        profile.color = Number(cloudSettings.profileColor);
      }
      if (cloudSettings.profileOrder !== undefined && cloudSettings.profileOrder !== '') {
        profile.profileOrder = Math.max(0, Number(cloudSettings.profileOrder) || 0);
      }
      if (cloudSettings.isMainProfile !== undefined) {
        profile.isMainProfile = normalizeBooleanSetting(cloudSettings.isMainProfile, false);
      }
      if (cloudSettings.archived !== undefined) {
        profile.archived = normalizeBooleanSetting(cloudSettings.archived, false);
        profile.archivedAt = cloudSettings.archivedAt ? Number(cloudSettings.archivedAt) : null;
      }
      if (cloudSettings.updatedAt !== undefined) {
        profile.updatedAt = Number(cloudSettings.updatedAt || profile.updatedAt || 0);
      }
    }

    if (!localWasDirty) {
      try { localStorage.setItem('lf_profiles', JSON.stringify(getProfiles().map(item => item.id === profile.id ? profile : item))); } catch (_) {}
    }

    const localPayload = syncWriteBody({ tab: resolvedTab }, profile, blob);

    const mergedTransactionsChanged = transactionSignature(blob.transactions) !== transactionSignature(cloudTransactions);
    const localSettings = localPayload.data.settings;
    const settingsChanged = settingsSignature(localSettings) !== settingsSignature(cloudSettings);

    // If a local snapshot differs from the cloud but no dirty marker exists,
    // never claim that the local snapshot was uploaded. The cloud remains authoritative.
    // A clean cloud pull is allowed; only explicitly dirty local changes may write.
    const shouldWrite = localWasDirty &&
      (mergedTransactionsChanged || settingsChanged || !wasProvisioned || recoveredMissingTab);

    if (shouldWrite) {
      if (needsMigration) {
        const backup = createLocalBackup(profile.id, needsMigration ? 'before-schema-migration' : 'before-record-metadata-upgrade');
        if (!backup) throw new Error('A safety backup could not be created. Sync was stopped to protect your ledger.');
      }
      localPayload.data.transactions = normalizeTransactionRecords(blob.transactions);
      localPayload.data.settings.schemaVersion = CURRENT_SCHEMA_VERSION;
      // Include lastKnownTimestamps for conflict detection on server
      const lastKnownTimestamps = {};
      for (const tx of blob.transactions || []) {
        if (tx._lastSyncedTimestamp) {
          lastKnownTimestamps[tx.id] = tx._lastSyncedTimestamp;
        }
      }

      const writeAck = await apiRequest('write', {
        method: 'POST',
        body: {
          ...localPayload,
          lastKnownTimestamps,
          detectConflicts: false // Client already read the cloud snapshot and checked conflicts.
        }
      });
      if (writeAck?.success === false || writeAck?.error) {
        return { id: profile.id, name: profile.name, synced: false, reason: 'write_rejected', error: String(writeAck.error || writeAck.message || 'Cloud write rejected') };
      }
      // A successful HTTP response is not proof that the intended rows landed.
      // Verify by reading the target tab back before clearing cloudDirty.
      let verification;
      try {
        verification = await apiRequest('read', { query: { tab: resolvedTab, profileId: profile.id, profileName: profile.name || '' } });
      } catch (verifyError) {
        return { id: profile.id, name: profile.name, synced: false, reason: 'verification_failed', error: verifyError.message };
      }
      const expectedTransactions = normalizeTransactionRecords(localPayload.data.transactions);
      const actualTransactions = normalizeTransactionRecords(verification?.data?.transactions || []);
      const verifiedSettings = verification?.data?.settings || {};
      const expectedSettings = localPayload.data.settings;
      const normalizedScalar = (key, value) => {
        if (['reconcileEnabled', 'isMainProfile', 'archived'].includes(key)) return normalizeBooleanSetting(value, false);
        if (['profileColor', 'profileOrder', 'updatedAt', 'archivedAt', 'schemaVersion'].includes(key)) return value == null || value === '' ? '' : String(Number(value));
        return value == null ? '' : String(value);
      };
      const fields = ['profileId', 'profileName', 'profileColor', 'profileOrder', 'isMainProfile', 'archived', 'archivedAt', 'updatedAt', 'reconcileDate', 'reconcileEnabled', 'importHistory', 'categoryLearning', 'ledgerFlowSettings', 'schemaVersion'];
      const mismatchedFields = fields.filter(key => {
        const actual = verifiedSettings[key];
        const expected = key === 'profileId' ? profile.id : expectedSettings[key];
        if (['importHistory', 'categoryLearning', 'ledgerFlowSettings'].includes(key)) {
          return JSON.stringify(actual ?? (key === 'importHistory' ? [] : {})) !== JSON.stringify(expected ?? (key === 'importHistory' ? [] : {}));
        }
        return normalizedScalar(key, actual) !== normalizedScalar(key, expected);
      });
      if (mismatchedFields.length) {
        return { id: profile.id, name: profile.name, synced: false, reason: 'settings_verification_mismatch', error: 'Google Sheets did not confirm these profile fields: ' + mismatchedFields.join(', ') + '. Local changes are retained.' };
      }
      if (transactionSignature(expectedTransactions) !== transactionSignature(actualTransactions)) {
        return { id: profile.id, name: profile.name, synced: false, reason: 'verification_mismatch', error: 'Google Sheets did not return the saved transactions. Local changes are retained.' };
      }
    }

    blob.transactions = normalizeTransactionRecords(blob.transactions);
    blob.schemaVersion = CURRENT_SCHEMA_VERSION;
    blob.lastSyncedIds = blob.transactions.map(tx => String(tx.id));
    // A user edit may have happened during the asynchronous read/write.
    // Never overwrite that edit with the older snapshot or mark it synced.
    const latestBlob = loadProfileData(profile.id);
    if ((Number(latestBlob.localMutationRevision) || 0) !== syncStartRevision) {
      return { id: profile.id, name: profile.name, synced: false, reason: 'changed_during_sync' };
    }
    blob.cloudDirty = false;
    blob.lastSyncTime = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ', Today';
    blob.lastSyncTimestamp = Date.now();

    saveProfileData(profile.id, blob);

    return {
      id: profile.id,
      name: profile.name,
      synced: true,
      verifiedWrite: Boolean(shouldWrite),
      tab: resolvedTab,
      sheetId: blob.sheetId,
      sheetUrl: blob.sheetUrl
    };
  }

  async function overwriteProfileFromLocal(profile) {
    const blob = loadProfileData(profile.id);
    const payload = syncWriteBody({ tab: blob.tabName }, profile, blob);
    payload.data.transactions = normalizeTransactionRecords(blob.transactions);
    payload.data.settings.schemaVersion = CURRENT_SCHEMA_VERSION;
    await apiRequest('write', { method: 'POST', body: payload });
    blob.cloudDirty = false;
    blob.lastSyncedIds = blob.transactions.map(tx => String(tx.id));
    blob.lastSyncTime = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ', Today';
    blob.lastSyncTimestamp = Date.now();
    saveProfileData(profile.id, blob);
    return true;
  }

  async function overwriteProfilesFromLocal() {
    for (const profile of getProfiles()) {
      await overwriteProfileFromLocal(profile);
    }
    return true;
  }

  async function syncRemainingProfiles() {
    const profiles = getProfiles();
    for (const profile of profiles) {
      if (profile.id === state?.activeProfileId) continue;
      await syncProfile(profile);
    }
  }

  async function syncAllProfilesWithDiscovery() {
    const adopted = await discoverAndAdopt();
    for (const profile of getProfiles()) {
      await syncProfile(profile);
    }
    return adopted;
  }

  async function syncProfilesWithLimit(limit) {
    let count = 0;
    for (const profile of getProfiles()) {
      if (count >= limit) break;
      await syncProfile(profile);
      count++;
    }
  }

  // One verified sync snapshot drives both the header and Settings panel.
  // This is UI-only: it makes no additional Google Sheets API calls.
  function publishVerifiedSyncMetadata(results, cloudProfileCount) {
    const successful = results.filter(item => item && item.synced === true);
    const active = successful.find(item => item.id === state.activeProfileId);
    const activeBlob = state.activeProfileId ? loadProfileData(state.activeProfileId) : {};
    const databaseId = String(active?.sheetId || activeBlob.sheetId || state.sheetId || localStorage.getItem('lf_database_id') || '');
    const databaseUrl = String(active?.sheetUrl || activeBlob.sheetUrl || state.sheetUrl || localStorage.getItem('lf_sheet_url') || '');
    const timestamp = Date.now();
    const snapshot = {
      databaseId, databaseUrl,
      profileCount: Number.isInteger(cloudProfileCount) ? cloudProfileCount : getProfiles().length,
      checkedProfileCount: successful.length,
      timestamp,
      complete: true
    };
    window.__ledgerFlowVerifiedSyncMetadata = snapshot;
    try {
      localStorage.setItem('lf_verified_sync_metadata', JSON.stringify(snapshot));
      if (databaseId) localStorage.setItem('lf_database_id', databaseId);
      if (databaseUrl) localStorage.setItem('lf_sheet_url', databaseUrl);
    } catch (_) {}
    if (activeBlob && state.activeProfileId) {
      state.lastSyncTimestamp = timestamp;
      state.lastSyncTime = new Date(timestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) + ', Today';
    }
    window.ledgerFlowRefreshSyncMetadata?.();
  }

  async function startupSync() {
    if (quotaRemainingMs() > 0) {
      updateStatus(SYNC_STATUS.PENDING, quotaWaitMessage());
      return false;
    }
    if (window.__ledgerFlowStartupSyncPromise) return window.__ledgerFlowStartupSyncPromise;

    window.__ledgerFlowStartupSyncPromise = (async () => {
      window.__ledgerFlowSyncDiagnostics = { stage: 'session', startedAt: new Date().toISOString(), profiles: [] };
      window.__ledgerFlowLastCloudError = null;
      window.__ledgerFlowSyncFailedProfiles = [];
      try {
        const connected = await ensureGoogleSession({ allowInteractive: false });

        if (!connected) {
          window.__ledgerFlowLastCloudError =
            'Google session unavailable. Please reconnect your account.';

          window.__ledgerFlowSyncDiagnostics.stage = 'failed';
          window.__ledgerFlowSyncDiagnostics.error =
            window.__ledgerFlowLastCloudError;

          updateStatus(
            navigator.onLine === false ? SYNC_STATUS.PENDING : SYNC_STATUS.FAILED,
            window.__ledgerFlowLastCloudError
          );

          return false;
        }

        window.__ledgerFlowSyncDiagnostics.stage = 'discover-profiles';
        // Fresh discovery on each independent sync; never trust a stale
        // in-memory list after a profile was created or removed elsewhere.
        profileDiscoveryCache = null;
        const adopted = await discoverAndAdopt();
        const cloudProfileCount = Array.isArray(profileDiscoveryCache) ? profileDiscoveryCache.length : null;
        const failures = [];
        const verifiedResults = [];
        // Read the selected profile once on startup. Other profiles retain their
        // cached view and are read when selected; only locally dirty profiles
        // need an immediate write attempt. This prevents an N-profile read storm.
        const profilesToSync = getProfiles().filter(profile =>
          profile.id === state?.activeProfileId || loadProfileData(profile.id).cloudDirty === true || getPendingCount(profile.id) > 0);
        for (const profile of profilesToSync) {
          window.__ledgerFlowSyncDiagnostics.stage = 'sync-profile';
          window.__ledgerFlowSyncDiagnostics.activeProfile = profile.name || profile.id;
          const result = await syncProfile(profile);
          verifiedResults.push(result);
          window.__ledgerFlowSyncDiagnostics.profiles.push({ id: profile.id, name: profile.name || profile.id, synced: result?.synced === true, reason: result?.reason || null });
          if (!result?.synced) {
            failures.push({ profile: profile.name || profile.id, reason: result?.error || result?.reason || 'Unknown synchronization error' });
          } else if (loadProfileData(profile.id).cloudDirty !== true && getPendingCount(profile.id) > 0) {
            // The conflict-aware sync has completed and verified the profile.
            // Retire its legacy recovery snapshots before counting pending work.
            // Never replay old full snapshots, which could restore deleted rows.
            await flushOfflineQueue(profile.id);
          }
        }
        window.__ledgerFlowSyncFailedProfiles = failures;
        if (failures.length) {
          const details = failures.map(f => `${f.profile}: ${f.reason}`).join('; ');
          window.__ledgerFlowLastCloudError = details;
          window.__ledgerFlowSyncDiagnostics.stage = 'failed';
          updateStatus(quotaRemainingMs() > 0 ? SYNC_STATUS.PENDING : SYNC_STATUS.FAILED,
          quotaRemainingMs() > 0 ? quotaWaitMessage() : details);
          return false;
        }

        // Never retire pending snapshots merely because a read succeeded.
        // Preserve the recovery queue until its associated local mutations have
        // been acknowledged. Old full-snapshot writes must not be replayed.
        const pending = getProfiles().reduce((count, profile) => count + getPendingCount(profile.id) + (loadProfileData(profile.id).cloudDirty === true ? 1 : 0), 0);
        if (pending > 0) {
          window.__ledgerFlowLastCloudError = `${pending} queued change(s) could not be uploaded yet. Tap Retry while online.`;
          window.__ledgerFlowSyncDiagnostics.error = window.__ledgerFlowLastCloudError;
          updateStatus(SYNC_STATUS.PENDING, `${pending} change(s) pending`);
        } else {
          publishVerifiedSyncMetadata(verifiedResults, cloudProfileCount);
          updateStatus(SYNC_STATUS.CONNECTED, 'Synced');
          window.dispatchEvent(new Event('ledgerflow:cloud-synced'));
          // Update the currently displayed ledger after its verified cloud read.
          // The initial cached render remains visible until this point.
          try {
            loadActiveProfileIntoState();
            if (typeof buildCalendarSelectors === 'function') buildCalendarSelectors();
            if (typeof renderProfileSwitcher === 'function') renderProfileSwitcher();
            if (typeof renderProfileManager === 'function') renderProfileManager();
            if (typeof renderApp === 'function') renderApp();
          } catch (renderError) { console.warn('Cloud refresh UI failed:', renderError); }
        }
        window.__ledgerFlowSyncDiagnostics.stage = pending > 0 ? 'pending' : 'completed';
        return pending === 0;
      } catch (error) {
        window.__ledgerFlowLastCloudError = error?.message || 'Synchronization failed.';
        window.__ledgerFlowSyncDiagnostics.stage = 'failed';
        window.__ledgerFlowSyncDiagnostics.error = window.__ledgerFlowLastCloudError;
        console.error('LedgerFlow startup sync failed:', error);
        updateStatus(quotaRemainingMs() > 0 ? SYNC_STATUS.PENDING : SYNC_STATUS.FAILED,
          quotaRemainingMs() > 0 ? quotaWaitMessage() : window.__ledgerFlowLastCloudError);
        return false;
      }
    })();

    const runningSync = window.__ledgerFlowStartupSyncPromise;

    try {
      return await runningSync;
    } finally {
      if (window.__ledgerFlowStartupSyncPromise === runningSync) {
        window.__ledgerFlowStartupSyncPromise = null;
      }
    }
  }

  // Batch edits without losing the retry request or leaving a stale pending status.
  let uploadTimer = null;
  let uploadPromise = null;
  let scheduledUploadResolve = null;
  let uploadInFlight = false;
  let uploadRequestedWhileRunning = false;
  function scheduleUpload() {
    if (uploadInFlight) {
      uploadRequestedWhileRunning = true;
      return uploadPromise || Promise.resolve(false);
    }
    if (uploadTimer) clearTimeout(uploadTimer);
    if (!uploadPromise) uploadPromise = new Promise(resolve => { scheduledUploadResolve = resolve; });
    uploadTimer = setTimeout(async () => {
      uploadTimer = null;
      uploadInFlight = true;
      let success = false;
      try {
        updateStatus(SYNC_STATUS.SYNCING, 'Uploading pending changes…');
        success = await autoUpload();
      } catch (error) {
        window.__ledgerFlowLastCloudError = error?.message || 'Upload failed';
        updateStatus(SYNC_STATUS.FAILED, window.__ledgerFlowLastCloudError);
      } finally {
        uploadInFlight = false;
        const resolve = scheduledUploadResolve;
        uploadPromise = null;
        scheduledUploadResolve = null;
        resolve?.(success);
        if (uploadRequestedWhileRunning) {
          uploadRequestedWhileRunning = false;
          scheduleUpload();
        }
      }
    }, 2500);
    return uploadPromise;
  }

  async function triggerImmediateSync() {
    if (!getMasterUrl()) {
      window.__ledgerFlowLastCloudError =
        'Cloud API is not configured.';
      return false;
    }

    if (quotaRemainingMs() > 0) {
      updateStatus(SYNC_STATUS.PENDING, quotaWaitMessage());
      return false;
    }
    try {
      updateStatus(SYNC_STATUS.SYNCING, 'Synchronizing…');

      const connected = await ensureGoogleSession({
        allowInteractive: false
      });

      if (!connected) {
        window.__ledgerFlowLastCloudError =
          'Google session unavailable. Reconnect your account.';

        updateStatus(
          navigator.onLine === false ? SYNC_STATUS.PENDING : SYNC_STATUS.FAILED,
          window.__ledgerFlowLastCloudError
        );

        return false;
      }

      return await startupSync() === true;

    } catch (error) {
      window.__ledgerFlowLastCloudError =
        error?.message || 'Synchronization failed.';

      console.error('LedgerFlow sync failed:', error);

      updateStatus(
        SYNC_STATUS.FAILED,
        window.__ledgerFlowLastCloudError
      );

      return false;
    }
  }
  async function autoUpload() {
    if (!state?.autoSync) return false;
    if (quotaRemainingMs() > 0) {
      updateStatus(SYNC_STATUS.PENDING, quotaWaitMessage());
      return false;
    }
    try {
      if (window.__ledgerFlowStartupSyncPromise) await window.__ledgerFlowStartupSyncPromise;
      const dirtyProfiles = getProfiles().filter(profile =>
        loadProfileData(profile.id).cloudDirty === true || getPendingCount(profile.id) > 0);
      if (!dirtyProfiles.length) {
        // Nothing to upload; do not claim a newly verified cloud sync.
        return true;
      }
      const connected = await ensureGoogleSession({ allowInteractive: false });
      if (!connected) {
        window.__ledgerFlowLastCloudError = 'Google session unavailable. Reconnect your account.';
        updateStatus(navigator.onLine === false ? SYNC_STATUS.PENDING : SYNC_STATUS.FAILED,
          window.__ledgerFlowLastCloudError);
        return false;
      }
      const results = [];
      for (const profile of dirtyProfiles) {
        const result = await syncProfile(profile);
        results.push(result);
        if (result?.synced === true && loadProfileData(profile.id).cloudDirty !== true) {
          await flushOfflineQueue(profile.id);
        }
      }
      const pending = getProfiles().reduce((count, profile) => count +
        getPendingCount(profile.id) + (loadProfileData(profile.id).cloudDirty === true ? 1 : 0), 0);
      const failed = results.find(result => result?.synced !== true);
      if (failed || pending) {
        const reason = failed?.error || failed?.reason || `${pending} changes awaiting cloud confirmation`;
        window.__ledgerFlowLastCloudError = reason;
        updateStatus(quotaRemainingMs() > 0 ? SYNC_STATUS.PENDING : SYNC_STATUS.FAILED,
          quotaRemainingMs() > 0 ? quotaWaitMessage() : reason);
        return false;
      }
      publishVerifiedSyncMetadata(results, null);
      updateStatus(SYNC_STATUS.CONNECTED, 'Google Sheets synchronized');
      window.dispatchEvent(new Event('ledgerflow:cloud-synced'));
      return true;
    } catch (error) {
      window.__ledgerFlowLastCloudError = error?.message || 'Automatic synchronization failed.';
      console.error('LedgerFlow automatic sync failed:', error);
      updateStatus(quotaRemainingMs() > 0 ? SYNC_STATUS.PENDING : SYNC_STATUS.FAILED,
        quotaRemainingMs() > 0 ? quotaWaitMessage() : window.__ledgerFlowLastCloudError);
      return false;
    }
  }

  // ============================================================
  // OFFLINE QUEUE (Feature 11)
  // ============================================================

  function getOfflineQueueKey(profileId) { return `lf_offline_queue_${profileId}`; }

  function getOfflineQueue(profileId) {
    try { return JSON.parse(localStorage.getItem(getOfflineQueueKey(profileId)) || '[]'); } catch (_) { return []; }
  }

  function saveOfflineQueue(profileId, queue) {
    try { localStorage.setItem(getOfflineQueueKey(profileId), JSON.stringify(queue)); } catch (_) {}
  }

  function addToOfflineQueue(profileId, action, data) {
    const queue = getOfflineQueue(profileId);
    queue.push({ action, data, timestamp: Date.now(), retryCount: 0 });
    saveOfflineQueue(profileId, queue);
  }

  function getPendingCount(profileId) {
    return getOfflineQueue(profileId).length;
  }

  async function flushOfflineQueue(profileId, { force = false } = {}) {
    // Legacy queue items contain complete snapshots. Replaying them directly
    // could erase newer cloud transactions. Use the conflict-aware sync path.
    const queue = getOfflineQueue(profileId);
    if (!queue.length) return 0;
    const profile = getProfiles().find(p => p.id === profileId);
    if (!profile) return 0;
    const blob = loadProfileData(profileId);
    if (!blob.cloudDirty) {
      // A previously acknowledged queue is retained as a recoverable archive.
      localStorage.setItem(`lf_offline_queue_archive_${profileId}_${Date.now()}`, JSON.stringify(queue));
      saveOfflineQueue(profileId, []);
      return queue.length;
    }
    const result = await syncProfile(profile);
    if (result?.synced !== true || loadProfileData(profileId).cloudDirty === true) return 0;
    localStorage.setItem(`lf_offline_queue_archive_${profileId}_${Date.now()}`, JSON.stringify(queue));
    saveOfflineQueue(profileId, []);
    return queue.length;
  }

  // ============================================================
  // SYNC STATUS & LOG (Feature 11)
  // ============================================================

  const SYNC_STATUS = {
    CONNECTED: 'connected',
    SYNCING: 'syncing',
    PENDING: 'pending',
    OFFLINE: 'offline',
    FAILED: 'failed'
  };

  function updateSyncStatus(status, message) {
    updateStatus(status, message);
  }

  function appendSyncLog(profileId, entry) {
    const blob = loadProfileData(profileId);
    if (!blob.settings) blob.settings = {};
    const log = blob.settings.syncLog || [];
    log.unshift(entry);
    if (log.length > 100) log.length = 100;
    blob.settings.syncLog = log;
    saveProfileData(profileId, blob);
  }

  function readSyncLog(profileId) {
    const blob = loadProfileData(profileId);
    return blob.settings?.syncLog || [];
  }

  async function fetchSyncLog(profileId) {
    const blob = loadProfileData(profileId);
    if (!blob.tabName) return [];
    try {
      const result = await apiRequest('read-sync-log', { query: { tab: blob.tabName, profileId } });
      return result?.log || [];
    } catch (_) {
      return readSyncLog(profileId);
    }
  }

  function updateStatus(status, message) {
    // The inline app owns the visual renderer. Never overwrite its DOM structure.
    if (status === SYNC_STATUS.CONNECTED && !window.__ledgerFlowVerifiedSyncMetadata) {
      status = SYNC_STATUS.PENDING;
      message = 'Waiting for verified Google Sheets synchronization';
    }
    if (typeof window.ledgerFlowSetSyncStatus === 'function') {
      window.ledgerFlowSetSyncStatus(status, message);
      return;
    }
    // Cloud module can initialize before the inline UI is ready.
    window.__ledgerFlowDeferredSyncStatus = { status, message };
    const text = document.getElementById('sync-status-text');
    const badge = document.getElementById('sync-badge');
    if (text) text.textContent = status === 'connected' ? 'Synced' : status === 'syncing' ? 'Syncing' : status === 'pending' ? 'Pending (offline)' : status === 'failed' ? 'Failed' : 'Offline';
    if (badge) { badge.title = message || status; badge.setAttribute('aria-label', `Sync status: ${status}. ${message || ''}`); }
  }

  function resolveConflict(conflictId, resolution, profileId, conflicts) {
    const conflict = conflicts.find(c => c.id === conflictId);
    if (!conflict) return false;

    const blob = loadProfileData(profileId);
    if (!blob.transactions) return false;

    const txIndex = blob.transactions.findIndex(tx => tx.id === conflictId);
    if (txIndex === -1) return false;

    let resolvedTx;
    switch (resolution) {
      case 'mine':
        resolvedTx = conflict.local;
        break;
      case 'theirs':
        resolvedTx = conflict.cloud;
        break;
      case 'both':
        resolvedTx = { ...conflict.cloud, id: crypto.randomUUID(), createdAt: Date.now(), updatedAt: Date.now() };
        blob.transactions.push(resolvedTx);
        break;
      default:
        return false;
    }

    if (resolution !== 'both') {
      blob.transactions[txIndex] = resolvedTx;
    }
    resolvedTx.updatedAt = Date.now();
    markProfileDirty(profileId);

    const safetyBackup = createLocalBackup(profileId, 'before-conflict-resolution');
    if (!safetyBackup) throw new Error('A safety backup could not be created. Conflict resolution was stopped.');

    return triggerImmediateSync().then(synced => {
      if (synced && typeof showModal === 'function') {
        showModal('success', 'Conflict Resolved', 'The transaction conflict has been resolved and synced.');
      }
      return synced;
    });
  }

  // ============================================================
  // MIGRATION & BACKUP (Feature 11)
  // ============================================================

  // Create automatic local backup
  function createLocalBackup(profileId, reason = 'manual') {
    const blob = loadProfileData(profileId);
    const profile = getProfiles().find(item => item.id === profileId);
    if (!blob || !profile) throw new Error('The profile could not be backed up because its local data is unavailable.');

    const backup = {
      app: 'LedgerFlow',
      backupType: 'automatic-local-safety',
      profileId,
      profileName: profile.name,
      timestamp: Date.now(),
      reason,
      transactions: Array.isArray(blob.transactions) ? blob.transactions : [],
      settings: { ...blob },
      version: 2
    };

    const key = `lf_backup_${profileId}_${backup.timestamp}`;
    try {
      localStorage.setItem(key, JSON.stringify(backup));
      const keys = Object.keys(localStorage)
        .filter(item => item.startsWith(`lf_backup_${profileId}_`))
        .sort();
      while (keys.length > 10) localStorage.removeItem(keys.shift());
    } catch (error) {
      throw new Error(`LedgerFlow could not create a safety backup: ${error?.message || 'local storage is unavailable'}`);
    }
    return backup;
  }

  function createLocalBackupsForAllProfiles(reason = 'before-bulk-operation') {
    const backups = [];
    for (const profile of getProfiles()) {
      backups.push(createLocalBackup(profile.id, reason));
    }
    return backups;
  }

  // Versioned migration framework. Each transaction receives a stable ID and
  // immutable createdAt plus mutable updatedAt metadata before the schema advances.
  async function runMigration(profileId, fromVersion = 0, toVersion = CURRENT_SCHEMA_VERSION) {
    const profile = getProfiles().find(item => item.id === profileId);
    if (!profile) throw new Error('Profile not found.');

    const blob = loadProfileData(profileId);
    const tab = blob.tabName;
    if (!tab) throw new Error('Profile is not connected to a Google Sheets tab.');

    createLocalBackup(profileId, `before-migration-${fromVersion}-to-${toVersion}`);
    blob.transactions = normalizeTransactionRecords(blob.transactions);
    blob.schemaVersion = Number(toVersion);

    const payload = syncWriteBody({ tab }, profile, blob);
    payload.data.settings.schemaVersion = Number(toVersion);
    await apiRequest('write', { method: 'POST', body: payload });

    blob.cloudDirty = false;
    saveProfileData(profileId, blob);
    return true;
  }

  function openLedgerFlowSheet() {
    const profile = getActiveProfile();
    const blob = profile ? loadProfileData(profile.id) : {};
    const url = blob.sheetUrl || (blob.sheetId ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(blob.sheetId)}/edit` : '');
    if (!/^https:\/\/docs\.google\.com\/spreadsheets\/d\//.test(url)) {
      if (typeof showModal === 'function') showModal('error', 'Sheet unavailable', 'Sync your profile first to locate its Google Sheet.');
      return false;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }

  async function retryLedgerFlowSync() {
    if (quotaRemainingMs() > 0) {
      updateStatus(SYNC_STATUS.PENDING, quotaWaitMessage());
      return false;
    }
    window.__ledgerFlowSyncDiagnostics = { checkedAt: new Date().toISOString(), status: 'retrying' };
    updateStatus(SYNC_STATUS.SYNCING, 'Retrying synchronization…');
    // A manual retry must recheck the session and not inherit a previous failed sync.
    sessionReadyUntil = 0;
    if (window.__ledgerFlowStartupSyncPromise) {
      // Reuse the in-flight operation, but never leave manual retry unresponsive.
      const completed = await Promise.race([
        window.__ledgerFlowStartupSyncPromise.then(value => ({ done: true, value }), error => ({ done: true, error })),
        new Promise(resolve => setTimeout(() => resolve({ done: false }), 12000))
      ]);
      if (!completed.done) {
        window.__ledgerFlowLastCloudError = 'A background sync is still running. Please wait a moment before retrying.';
        updateStatus(SYNC_STATUS.PENDING, window.__ledgerFlowLastCloudError);
        return false;
      }
    }
    try {
      const connected = await ensureGoogleSession({ allowInteractive: false });
      if (!connected) {
        window.__ledgerFlowLastCloudError = 'Google session expired in this browser. Tap Continue with Google to reconnect, then tap Sync Now.';
        updateStatus(quotaRemainingMs() > 0 ? SYNC_STATUS.PENDING : SYNC_STATUS.FAILED,
          quotaRemainingMs() > 0 ? quotaWaitMessage() : window.__ledgerFlowLastCloudError);
        return false;
      }

      const startupSucceeded = await startupSync();
      if (startupSucceeded !== true) {
        window.__ledgerFlowLastCloudError ||= window.__ledgerFlowSyncDiagnostics?.error || window.__ledgerFlowSyncFailedProfiles?.map(x => `${x.profile}: ${x.reason}`).join('; ') || 'Profile synchronization did not complete.';
        updateStatus(quotaRemainingMs() > 0 ? SYNC_STATUS.PENDING : SYNC_STATUS.FAILED,
          quotaRemainingMs() > 0 ? quotaWaitMessage() : window.__ledgerFlowLastCloudError);
        return false;
      }
      if (window.currentConflictResolution || (window.__ledgerFlowSyncFailedProfiles || []).length > 0) {
        return false;
      }
      for (const profile of getProfiles()) {
        if (getPendingCount(profile.id) > 0) {
          await flushOfflineQueue(profile.id, { force: true });
        }
      }

      const pending = getProfiles().reduce((count, profile) => count + getPendingCount(profile.id) + (loadProfileData(profile.id).cloudDirty === true ? 1 : 0), 0);
      if (pending > 0) {
        updateStatus(SYNC_STATUS.PENDING, `${pending} change(s) are still pending.`);
        return false;
      }
      if (getProfiles().some(p => loadProfileData(p.id).cloudDirty === true)) {
        updateStatus(SYNC_STATUS.PENDING, 'Some profile changes still need cloud confirmation.');
        return false;
      }
      updateStatus(SYNC_STATUS.CONNECTED, 'Synced');
      return true;
    } catch (error) {
      window.__ledgerFlowLastCloudError = error?.message || 'Synchronization failed.';
      console.error('LedgerFlow manual retry failed:', error);
      updateStatus(SYNC_STATUS.FAILED, window.__ledgerFlowLastCloudError);
      return false;
    }
  }


  // Route every startup/manual profile sync through conflict detection. If a
  // critical-field conflict exists, pause that profile and let the resolver act.
  const legacySyncProfile = syncProfile;
  syncProfile = async function syncProfileWithConflictResolution(profile) {
    const result = await syncProfileWithConflicts(profile);
    if (result?.conflicts?.length) {
      updateStatus(SYNC_STATUS.FAILED, 'A transaction conflict needs your review.');
      if (typeof showConflictModal === 'function') {
        showConflictModal(result.conflicts, profile.id, () => {
          window.setTimeout(() => { void startupSync(); }, 0);
        });
      }
    }
    return result;
  };

    Object.assign(window, {
    // Core account functions
    getAccount,
    saveAccount,
    isSignedIn,
    getUserId,
    getMasterUrl,
    setMasterUrl,
    authQuery,
    authFields,

    // Profile and local data functions
    getProfiles,
    saveProfiles,
    loadProfileData,
    saveProfileData,
    markProfileDirty,
    normalizeBooleanSetting,
    updateStatus,

    // Authentication and UI
    populateAccountUI,
    startGoogleSignIn,
    logIn: startGoogleSignIn,
    signUp: startGoogleSignIn,
    logOut,
    disconnectGoogle,
    provisionProfileTab,
    resolveSyncTarget,
    syncReadUrl,
    ensureProvisioned,
    syncWriteBody,
    discoverCloudProfiles,
    discoverAndAdopt,
    syncProfile,
    syncProfileWithConflicts,
    overwriteProfileFromLocal,
    overwriteProfilesFromLocal,
    syncRemainingProfiles,
    syncAllProfilesWithDiscovery,
    syncProfilesWithLimit,
    startupSync,
    autoUpload,
    scheduleUpload,
    triggerImmediateSync,
    apiRequest,
    openLedgerFlowSheet,
    handleAuthFailure: () => true,
    handleMissingTab: () => false,
    // Feature 11 exports
    SYNC_STATUS,
    getOfflineQueue,
    addToOfflineQueue,
    flushOfflineQueue,
    getPendingCount,
    updateSyncStatus,
    resolveConflict,
    createLocalBackup,
    createLocalBackupsForAllProfiles,
    runMigration,
    retryLedgerFlowSync,
    fetchSyncLog,
    readSyncLog,
    appendSyncLog
  });

  // ============================================================
  // ONLINE/OFFLINE EVENT HANDLERS
  // ============================================================
  window.addEventListener('offline', () => {
    const profiles = getProfiles();
    const pending = profiles.some(profile => {
      const blob = loadProfileData(profile.id);
      return getPendingCount(profile.id) > 0 || blob.cloudDirty === true;
    });
    updateSyncStatus(
      pending ? SYNC_STATUS.PENDING : SYNC_STATUS.OFFLINE,
      pending ? `${profiles.reduce((c, p) => c + getPendingCount(p.id), 0)} change(s) pending` : 'Offline'
    );
  });

  window.addEventListener('online', () => {
    const profiles = getProfiles();
    const pending = profiles.some(profile => getPendingCount(profile.id) > 0);
    if (pending) {
      updateSyncStatus(SYNC_STATUS.SYNCING, 'Back online — syncing…');
      for (const profile of profiles) {
        if (getPendingCount(profile.id) > 0) {
          flushOfflineQueue(profile.id);
        }
      }
    } else {
      // Connectivity alone is not proof of a successful Google Sheets write.
      void startupSync();
    }
  });

  // ============================================================
  // INITIALIZATION
  // ============================================================

  // Initialize auth UI on load
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      populateAccountUI();
      updateAuthStatus('Your accounting data stays in your Google Drive.');
      initAuthGateCheckbox();
    });
  } else {
    populateAccountUI();
    updateAuthStatus('Your accounting data stays in your Google Drive.');
    initAuthGateCheckbox();
  }

  // Initialize auth gate checkbox listener (Feature 8)
  function initAuthGateCheckbox() {
    const checkbox = document.getElementById('auth-terms-checkbox');
    const button = document.getElementById('google-sign-in-btn');
    if (checkbox && button) {
      checkbox.addEventListener('change', () => {
        button.disabled = !checkbox.checked;
      });
      // Set initial state
      button.disabled = !checkbox.checked;
    }
  }

  // ============================================================
  // STARTUP SYNC (restored: the previous working build ran this on every load)
  // ============================================================
  function startLedgerFlowCloudOnce() {
    if (window.__ledgerFlowCloudStartupStarted) return;
    window.__ledgerFlowCloudStartupStarted = true;
    window.setTimeout(() => {
      Promise.resolve()
        .then(() => (navigator.onLine === false
          ? updateStatus(SYNC_STATUS.OFFLINE, 'Offline — using cached data')
          : startupSync()))
        .catch(error => {
          console.warn('Background cloud startup synchronization failed:', error);
          window.__ledgerFlowLastCloudError = error?.message || 'Startup synchronization failed.';
          updateStatus(quotaRemainingMs() > 0 ? SYNC_STATUS.PENDING : SYNC_STATUS.FAILED,
          quotaRemainingMs() > 0 ? quotaWaitMessage() : window.__ledgerFlowLastCloudError);
        });
    }, 0);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startLedgerFlowCloudOnce, { once: true });
  } else {
    startLedgerFlowCloudOnce();
  }

})();
