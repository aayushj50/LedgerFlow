(() => {
  'use strict';

  // Publish handlers before initialization; later initialization failures must not
  // leave inline buttons pointing at missing global functions.
  window.startGoogleSignIn = (...args) => startGoogleSignIn(...args);
  window.openLedgerFlowSheet = (...args) => openLedgerFlowSheet(...args);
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
  const originalFetch = window.fetch.bind(window);
  const accountKey = 'lf_google_account';
  const mobileSessionKey = 'lf_mobile_session';
  const isNativeAndroid = Boolean(window.Capacitor?.isNativePlatform?.() && window.Capacitor?.getPlatform?.() === 'android');
  const nativeGoogleAuth = window.Capacitor?.Plugins?.GoogleAuth || null;
  let nativeAuthListenerReady = false;

  // Declare the schema version before any startup or sync path can access it.

  // Available before startup synchronization and profile serialization.
  const CURRENT_SCHEMA_VERSION = 2;
  const SESSION_CACHE_MS = 30000;
  let sessionReadyUntil = 0;
  let sessionCheckPromise = null;
  const provisionPromises = new Map();
  let uploadPromise = null;

  // Register the inline Retry Sync handler immediately. A later startup error
  // must not leave the Settings button pointing at an undefined function.
  window.retryLedgerFlowSync = (...args) => retryLedgerFlowSync(...args);
  window.__ledgerFlowCloudScriptVersion = '44';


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
            return false;
        }

        const result = await response
            .json()
            .catch(() => ({}));

        if (
            !result?.user?.sub ||
            !result?.user?.email
        ) {
            return false;
        }

        saveAccount(result.user);

        populateAccountUI();

        localStorage.setItem(
            'lf_master_url',
            API_PATH
        );

        return true;
    } catch (error) {
        console.warn(
            'Google session refresh failed:',
            error
        );

        return false;
    }
}

  async function requestAuthorizationCode() {
    if (isNativeAndroid && nativeGoogleAuth) {
      setupNativeAuthListener();
      if (!nativeGoogleAuth) throw new Error('Native Google authentication is unavailable in this Android build.');
      const startResponse = await originalFetch(`${API_PATH}?action=mobile-oauth-start`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnUri: 'com.ledgerflow.app://oauth/callback' })
      });
      const startPayload = await startResponse.json().catch(() => ({}));
      if (!startResponse.ok || !startPayload?.authorizationUrl) {
        throw new Error(startPayload?.message || 'Google authorization could not be started.');
      }
      const callbackPromise = waitForNativeAuthCallback();
      await nativeGoogleAuth.open({ url: startPayload.authorizationUrl });
      const callback = await callbackPromise;
      if (callback?.error) throw new Error(callback?.message || 'Google authorization failed.');
      if (!callback?.session) throw new Error('Google authorization was not completed.');
      return { mobileSession: String(callback.session), email: String(callback.email || '') };
    }

    // Do not await before requestCode(): popup browsers require a live user gesture.
    if (!window.google?.accounts?.oauth2) throw new Error('Google sign-in is still loading. Refresh the page and try again.');
    if (!GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID.includes('REPLACE_WITH_')) throw new Error('Google OAuth Client ID is not configured.');
    const account = getAccount();
    const loginHint = account?.email || account?.sub || undefined;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => { if (settled) return; settled = true; fn(value); };
      try {
        const client = google.accounts.oauth2.initCodeClient({
          client_id: GOOGLE_CLIENT_ID, scope: ACCESS_SCOPE, ux_mode: 'popup', include_granted_scopes: true,
          ...(loginHint ? { login_hint: loginHint } : {}),
          callback: response => {
            if (!response || response.error || !response.code) {
              const error = new Error(response?.error_description || response?.error || 'Google authorization was not completed.');
              error.code = response?.error || 'authorization_failed'; finish(reject, error); return;
            }
            finish(resolve, { code: response.code });
          },
          error_callback: error => {
            const result = new Error(error?.type === 'popup_closed' ? 'Google authorization was cancelled.' : 'Google authorization could not be opened.');
            result.code = error?.type || 'authorization_failed'; finish(reject, result);
          }
        });
        client.requestCode();
      } catch (error) { finish(reject, error); }
    });
  }

  async function exchangeAuthorizationCode(code) {
    const response = await originalFetch(`${API_PATH}?action=oauth-exchange`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ code })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.status === 'error') throw new Error(payload?.message || `Google authorization failed (${response.status}).`);
    if (payload?.user) saveAccount(payload.user);
    populateAccountUI();
    return payload;
  }

  async function establishGoogleSession({ interactive = false } = {}) {
    if (interactive) { setAuthBusy(true); updateAuthStatus('Connecting to your Google account…'); }
    try {
      if (!interactive) return await refreshAccountFromServer();
      const authorization = await requestAuthorizationCode();
      if (authorization?.mobileSession) {
        saveMobileSession(authorization.mobileSession);
        const refreshed = await refreshAccountFromServer();
        if (!refreshed) throw new Error('Google account connection could not be verified.');
      } else {
        await exchangeAuthorizationCode(authorization?.code || authorization);
      }
      showAuthGate(false); updateStatus('syncing', 'Updating in background…'); return true;
    } catch (error) {
      if (interactive) { updateAuthStatus(error?.message || 'Google sign-in failed.'); window.__ledgerFlowLastCloudError = error?.message || 'Google sign-in failed.'; }
      return false;
    } finally { if (interactive) setAuthBusy(false); }
  }

  async function startGoogleSignIn() {
    const checkbox = document.getElementById('auth-terms-checkbox');
    if (checkbox && !checkbox.checked && !document.getElementById('auth-gate')?.classList.contains('hidden')) {
      const statusEl = document.getElementById('auth-gate-status');
      if (statusEl) statusEl.textContent = 'Please accept the Terms of Service and Privacy Policy to continue.';
      checkbox.focus();
      return false;
    }
    const connected = await establishGoogleSession({ interactive: true });
    if (connected) { sessionReadyUntil = Date.now() + SESSION_CACHE_MS; window.__ledgerFlowStartupSyncPromise = null; await startupSync(); return true; }
    if (true) {
      showModal('error', 'Google Sign-In Failed', window.__ledgerFlowLastCloudError || 'Google sign-in could not be completed. Please allow pop-ups and try again.');
    }
    return false;
  }

  async function ensureGoogleSession({ allowInteractive = false } = {}) {
    if (isSignedIn() && Date.now() < sessionReadyUntil) {
      return true;
    }

    if (!sessionCheckPromise) {
      sessionCheckPromise =
        establishGoogleSession({
          interactive: false
        })
          .then(connected => {
            if (connected) {
              sessionReadyUntil =
                Date.now() +
                SESSION_CACHE_MS;
            }

            return connected;
          })
          .finally(() => {
            sessionCheckPromise =
              null;
          });
    }

    const connected =
      await sessionCheckPromise;

    if (connected) {
      return true;
    }

    if (!allowInteractive) {
      updateStatus(
        navigator.onLine === false ? 'pending' : 'pending',
        navigator.onLine === false ? 'Waiting for network connection' : 'Google session not ready — use Sync Now to reconnect'
      );

      return false;
    }

    const interactiveConnected =
      await establishGoogleSession({
        interactive: true
      });

    if (interactiveConnected) {
      sessionReadyUntil =
        Date.now() +
        SESSION_CACHE_MS;
    }

    return interactiveConnected;
  }

  function clearLocalWorkspace() {
    const keys = Object.keys(localStorage);
    for (const key of keys) {
      if (key === accountKey || key === 'lf_master_url') continue;
      if (key.startsWith('lf_data_') || [
        'lf_profiles', 'lf_active_profile', 'lf_deleted_profiles', 'lf_uid',
        'lf_database_id', 'lf_sheet_url',
        'accounting_transactions', 'accounting_reconcile_date',
        'accounting_auto_sync', 'accounting_last_sync', 'accounting_last_sync_timestamp'
      ].includes(key)) {
        localStorage.removeItem(key);
      }
    }
  }

  async function logOut() {
    try { await originalFetch(`${API_PATH}?action=logout`, { method: 'POST', credentials: 'same-origin', headers: applyMobileAuthorization(new Headers({ Accept: 'application/json' })) }); } catch (_) {}
    saveMobileSession('');
    saveAccount(null); clearLocalWorkspace(); window.location.reload();
  }

async function apiRequest(
    action,
    options = {},
    retry = true
) {
    if (!(await ensureGoogleSession())) {
        throw new Error(
            'Google authorization is not currently available.'
        );
    }

    const {
        method = 'GET',
        query = {},
        body
    } = options;

    const params = new URLSearchParams({
        action
    });

    const mergedQuery = {
        ...query
    };

    if (
        action !== 'bootstrap' &&
        !mergedQuery.databaseId
    ) {
        const databaseId =
            localStorage.getItem(
                'lf_database_id'
            ) || '';

        if (databaseId) {
            mergedQuery.databaseId =
                databaseId;
        }
    }

    for (
        const [key, value]
        of Object.entries(mergedQuery)
    ) {
        if (
            value !== undefined &&
            value !== null &&
            value !== ''
        ) {
            params.set(
                key,
                String(value)
            );
        }
    }

    const headers = new Headers(
        options.headers || {}
    );

    headers.set(
        'Accept',
        'application/json'
    );

    applyMobileAuthorization(headers);

    const requestInit = {
        method,
        headers,
        cache: 'no-store',
        credentials: 'same-origin'
    };

    if (body !== undefined) {
        headers.set(
            'Content-Type',
            'application/json'
        );

        requestInit.body =
            JSON.stringify(body);
    }

    const response =
        await originalFetch(
            `${API_PATH}?${params.toString()}`,
            requestInit
        );

    const text =
        await response.text();

    let payload;

    try {
        payload =
            text
                ? JSON.parse(text)
                : {};
    } catch (_) {
        throw new Error(
            `LedgerFlow cloud returned an invalid response (${response.status}).`
        );
    }

    if (
        response.status === 401 &&
        retry
    ) {
        const restored =
            await ensureGoogleSession({
                allowInteractive: false
            });

        if (restored) {
            return apiRequest(
                action,
                options,
                false
            );
        }

        updateStatus(
            'offline',
            getAccount()
                ? 'Using cached data'
                : 'Offline'
        );

        const authError =
            new Error(
                payload?.message ||
                'Google authorization expired.'
            );

        authError.status = 401;

        throw authError;
    }

    if (response.status === 401) {
        const authError =
            new Error(
                payload?.message ||
                'Google authorization expired.'
            );

        authError.status = 401;

        throw authError;
    }

    if (
        !response.ok ||
        payload?.status === 'error'
    ) {
        const error =
            new Error(
                payload?.message ||
                `LedgerFlow cloud request failed (${response.status}).`
            );

        error.status =
            response.status;

        throw error;
    }

    return payload;
}

  async function provisionProfileTab(profileId, { force = false } = {}) {
    const resolvedProfileId =
      profileId ||
      state.activeProfileId;

    const profile =
      resolvedProfileId
        ? getProfiles().find(
            item =>
              item.id ===
              resolvedProfileId
          )
        : getActiveProfile();

    if (
      !profile ||
      !resolvedProfileId
    ) {
      return null;
    }

    const existingBlob =
      loadProfileData(
        resolvedProfileId
      );

    const existingTab =
      String(
        existingBlob.tabName ||
        ''
      ).trim();

    /*
     * A profile that already knows its tab does not need another
     * provisioning request.
     */
    if (existingTab && !force) {
      return existingTab;
    }

    /*
     * Prevent two simultaneous calls from provisioning the same profile.
     */
    if (
      provisionPromises.has(
        resolvedProfileId
      )
    ) {
      return provisionPromises.get(
        resolvedProfileId
      );
    }

    const task =
      (async () => {
        try {
          const result =
            await apiRequest(
              'provision',
              {
                query: {
                  name:
                    String(
                      profile.name ||
                      'Personal'
                    ).slice(
                      0,
                      40
                    ),

                  profileId:
                    resolvedProfileId,

                  existingTab
                }
              }
            );

          const blob =
            loadProfileData(
              resolvedProfileId
            );

          blob.tabName =
            result.tabName ||
            '';

          blob.sheetId =
            result.sheetId ||
            blob.sheetId ||
            '';

          blob.sheetUrl =
            result.url ||
            result.databaseUrl ||
            blob.sheetUrl ||
            '';

          blob.cloudDirty =
            blob.cloudDirty ===
            true;

          saveProfileData(
            resolvedProfileId,
            blob
          );

          if (
            resolvedProfileId ===
            state.activeProfileId
          ) {
            state.tabName =
              blob.tabName;

            state.sheetId =
              blob.sheetId;

            state.sheetUrl =
              blob.sheetUrl;
          }

          if (
            result.databaseUrl ||
            result.url
          ) {
            localStorage.setItem(
              'lf_sheet_url',
              result.databaseUrl ||
              result.url
            );
          }

          if (result.sheetId) {
            localStorage.setItem(
              'lf_database_id',
              result.sheetId
            );
          }

          updateDatabaseStatus(
            result
          );

          return (
            blob.tabName ||
            null
          );
        } catch (error) {
          console.error(
            'Profile provisioning failed:',
            error
          );

          window.__ledgerFlowLastCloudError =
            error?.message ||
            'Profile provisioning failed.';

          updateStatus(
            'offline',
            'Cloud unavailable'
          );

          return null;
        } finally {
          provisionPromises.delete(
            resolvedProfileId
          );
        }
      })();

    provisionPromises.set(
      resolvedProfileId,
      task
    );

    return task;
  }

  function resolveSyncTarget() {
    if (!isSignedIn()) return null;
    return { mode: 'master', url: API_PATH, sheetId: state.sheetId || '', tab: state.tabName || '' };
  }

  function syncReadUrl(target) {
    const params = new URLSearchParams({ action: 'read' });
    if (target?.tab) params.set('tab', target.tab);
    const databaseId = target?.sheetId || localStorage.getItem('lf_database_id') || '';
    if (databaseId) params.set('databaseId', databaseId);
    return `${API_PATH}?${params.toString()}`;
  }

  async function ensureProvisioned(target) {
    if (!target) return false;
    if (!target.tab) target.tab = await provisionProfileTab();
    return !!target.tab;
  }

  function syncWriteBody(
    target,
    profile = null,
    blob = null
  ) {
    const resolvedProfile =
      profile ||
      getProfiles().find(
        item =>
          item.id ===
          state.activeProfileId
      );

    const resolvedBlob =
      blob ||
      (
        resolvedProfile
          ? loadProfileData(
              resolvedProfile.id
            )
          : {}
      );

    const transactions = normalizeTransactionRecords(
      Array.isArray(resolvedBlob.transactions)
        ? resolvedBlob.transactions
        : Array.isArray(state.transactions)
          ? state.transactions
          : []
    );

    const reconcileDate =
      typeof normalizeReconcileDate ===
      'function'
        ? normalizeReconcileDate(
            resolvedBlob.reconcileDate ??
            state.lastCheckedDate
          ) || ''
        : String(
            resolvedBlob.reconcileDate ??
            state.lastCheckedDate ??
            ''
          );

    const reconcileEnabled =
      normalizeBooleanSetting(
        resolvedBlob.reconcileEnabled ??
        state.reconcileEnabled,
        true
      );

    return {
      action:
        'write',

      uid:
        getUserId(),

      profileId:
        resolvedProfile?.id ||
        state.activeProfileId ||
        '',

      data: {
        transactions,

        settings: {
          profileId:
            resolvedProfile?.id ||
            '',

          profileName:
            resolvedProfile?.name ||
            '',

          profileColor:
            resolvedProfile?.color ??
            0,

          profileOrder: Number.isFinite(Number(resolvedProfile?.profileOrder)) ? Number(resolvedProfile.profileOrder) : 0,

          isMainProfile: resolvedProfile?.isMainProfile === true,

          archived:
            resolvedProfile?.archived ===
            true,

          archivedAt:
            resolvedProfile?.archivedAt ||
            '',

          updatedAt:
            Number(
              resolvedProfile?.updatedAt ||
              Date.now()
            ),

          schemaVersion: CURRENT_SCHEMA_VERSION,

          reconcileDate,

          reconcileEnabled,

          importHistory: Array.isArray(resolvedBlob.importHistory) ? resolvedBlob.importHistory : [],

          categoryLearning: resolvedBlob.categoryLearning && typeof resolvedBlob.categoryLearning === 'object' ? resolvedBlob.categoryLearning : {},

          // Persist every profile-level LedgerFlow preference as one JSON object so
          // newly added settings automatically survive cross-device synchronization.
          ledgerFlowSettings: resolvedBlob.settings && typeof resolvedBlob.settings === 'object' ? resolvedBlob.settings : {}
        }
      },

      ...(target?.tab
        ? {
            tab:
              target.tab
          }
        : {
            sheetId:
              target?.sheetId || ''
          })
    };
  }
  async function discoverCloudProfiles() {
    try {
      const result = await apiRequest('profiles');
      updateDatabaseStatus(result);
      return Array.isArray(result.profiles) ? result.profiles : [];
    } catch (error) {
      console.warn('Cloud profile discovery failed:', error);
      return [];
    }
  }

  async function discoverAndAdopt() {
    const cloudProfiles = await discoverCloudProfiles();
    if (cloudProfiles.length && typeof adoptCloudProfiles === 'function') await adoptCloudProfiles(cloudProfiles);
  }

  function transactionSignature(list) {
    return JSON.stringify(
      sanitizeTransactions(
        list ||
        []
      )
        .map(
          tx => ({
            id:
              String(
                tx.id ||
                ''
              ),

            date:
              String(
                tx.date ||
                ''
              ),

            type:
              String(
                tx.type ||
                ''
              ),

            description:
              String(
                tx.description ||
                ''
              ),

            amount:
              Number(
                tx.amount ||
                0
              ),

            timestamp:
              Number(
                tx.timestamp ||
                0
              ),

            category:
              String(
                tx.category ||
                ''
              ),

            tags:
              String(
                tx.tags ||
                ''
              )
          })
        )
        .sort(
          (a, b) =>
            a.id.localeCompare(
              b.id
            )
        )
    );
  }

  function settingsSignature(
    settings = {}
  ) {
    return JSON.stringify({
      profileName:
        String(
          settings.profileName ||
          ''
        ),

      profileColor:
        Number(
          settings.profileColor ||
          0
        ),

      archived:
        normalizeBooleanSetting(
          settings.archived,
          false
        ),

      archivedAt:
        settings.archivedAt
          ? Number(
              settings.archivedAt
            )
          : null,

      updatedAt:
        Number(
          settings.updatedAt ||
          0
        ),

      reconcileDate:
        normalizeReconcileDate(
          settings.reconcileDate
        ) ||
        '',

      reconcileEnabled:
        normalizeBooleanSetting(
          settings.reconcileEnabled,
          true
        )
    });
  }

  async function syncProfile(profile) {
    const originalBlob =
      loadProfileData(
        profile.id
      );

    const alreadyProvisioned =
      !!String(
        originalBlob.tabName ||
        ''
      ).trim();

    let tab =
      alreadyProvisioned
        ? String(
            originalBlob.tabName
          ).trim()
        : await provisionProfileTab(
            profile.id
          );

    if (!tab) {
      return {
        id:
          profile.id,

        name:
          profile.name,

        synced:
          false,

        reason:
          'provision'
      };
    }

    const blob =
      loadProfileData(
        profile.id
      );

    // A successful normal sync is cloud-authoritative for profiles that already
    // have a cloud tab. Only a brand-new/unprovisioned profile uploads its local
    // seed data; explicit backup export has a separate local-to-cloud overwrite.
    let localWasDirty = !alreadyProvisioned || blob.cloudDirty === true;

    let recoveredMissingTab = false;

    try {
      let result;
      try {
        result = await apiRequest(
          'read',
          {
            query: {
              tab,
              profileId: profile.id,
              profileName: profile.name || ''
            }
          }
        );
      } catch (readError) {
        const message = String(readError?.message || '');
        const missingTab = /tab .* not found|was not found|unable to parse range|no existing tab could be matched/i.test(message);
        if (!missingTab) throw readError;

        // Repair stale local tab links without discarding local transactions.
        // The server first checks the permanent profile ID mapping, then safely
        // reuses an unclaimed matching tab or provisions a unique tab.
        const repairedTab = await provisionProfileTab(profile.id, { force: true });
        if (!repairedTab) throw readError;

        tab = repairedTab;
        recoveredMissingTab = true;
        // A newly provisioned replacement tab is empty. Preserve the local
        // snapshot for this one recovery write so the profile is not orphaned.
        localWasDirty = true;
        result = await apiRequest(
          'read',
          {
            query: {
              tab,
              profileId: profile.id,
              profileName: profile.name || ''
            }
          }
        );
      }

      const resolvedTab =
        String(
          result.tabName ||
          result.data?.tabName ||
          tab
        ).trim() || tab;

      const cloudTransactions =
        (
          result.data?.transactions ||
          []
        ).map(
          transaction => ({
            ...transaction,

            timestamp:
              Number(
                transaction.timestamp ||
                new Date(
                  transaction.date
                ).getTime() ||
                0
              )
          })
        );

      const cloudSettings =
        result.data?.settings ||
        {};

      /*
       * A clean local profile always accepts Google Sheets data.
       */
      if (localWasDirty) {
        blob.transactions =
          mergeWithCloud(
            blob.transactions ||
            [],
            cloudTransactions
          );
      } else {
        blob.transactions =
          sanitizeTransactions(
            cloudTransactions
          );
      }

      if (
        !localWasDirty ||
        cloudSettings.reconcileDate !==
        undefined
      ) {
        blob.reconcileDate =
          normalizeReconcileDate(
            cloudSettings.reconcileDate
          ) ||
          '';
      }

      if (
        !localWasDirty ||
        cloudSettings.reconcileEnabled !==
        undefined
      ) {
        blob.reconcileEnabled =
          normalizeBooleanSetting(
            cloudSettings.reconcileEnabled,
            true
          );
      }

      if (Array.isArray(cloudSettings.importHistory)) {
        blob.importHistory = cloudSettings.importHistory;
        try { localStorage.setItem(`${IMPORT_HISTORY_KEY}_${profile.id}`, JSON.stringify(blob.importHistory)); } catch (error) {}
      }
      if (cloudSettings.categoryLearning && typeof cloudSettings.categoryLearning === 'object') {
        blob.categoryLearning = cloudSettings.categoryLearning;
        try { localStorage.setItem(`${CATEGORY_LEARNING_KEY}_${profile.id}`, JSON.stringify(blob.categoryLearning)); } catch (error) {}
      }
      if (cloudSettings.ledgerFlowSettings && typeof cloudSettings.ledgerFlowSettings === 'object') {
        blob.settings = cloudSettings.ledgerFlowSettings;
      }

      blob.tabName =
        resolvedTab;

      blob.sheetId =
        result.sheetId ||
        blob.sheetId ||
        localStorage.getItem(
          'lf_database_id'
        ) ||
        '';

      blob.sheetUrl =
        result.url ||
        blob.sheetUrl ||
        '';

      /*
       * Google Sheets controls profile details when there are no
       * unsynchronized local changes.
       */
      if (!localWasDirty) {
        if (
          String(
            cloudSettings.profileName ||
            ''
          ).trim()
        ) {
          profile.name =
            String(
              cloudSettings.profileName
            )
              .trim()
              .slice(
                0,
                40
              );
        }

        if (
          cloudSettings.profileColor !==
          undefined &&
          cloudSettings.profileColor !==
          ''
        ) {
          profile.color = Number(cloudSettings.profileColor);
        }

        if (cloudSettings.profileOrder !== undefined && cloudSettings.profileOrder !== '') {
          profile.profileOrder = Math.max(0, Number(cloudSettings.profileOrder) || 0);
        }
        if (cloudSettings.isMainProfile !== undefined) {
          profile.isMainProfile = normalizeBooleanSetting(cloudSettings.isMainProfile, false);
        }

        if (
          cloudSettings.archived !==
          undefined
        ) {
          profile.archived =
            normalizeBooleanSetting(
              cloudSettings.archived,
              false
            );

          profile.archivedAt =
            cloudSettings.archivedAt
              ? Number(
                  cloudSettings.archivedAt
                )
              : null;
        }

        if (
          cloudSettings.updatedAt !==
          undefined
        ) {
          profile.updatedAt =
            Number(
              cloudSettings.updatedAt ||
              profile.updatedAt ||
              0
            );
        }
      }

      if (!localWasDirty) {
        try { localStorage.setItem('lf_profiles', JSON.stringify(getProfiles().map(item => item.id === profile.id ? profile : item))); } catch (_) {}
      }

      const localPayload =
        syncWriteBody(
          {
            tab: resolvedTab
          },
          profile,
          blob
        );

      const mergedTransactionsChanged =
        transactionSignature(
          blob.transactions
        ) !==
        transactionSignature(
          cloudTransactions
        );

      const localSettings =
        localPayload.data.settings;

      const settingsChanged =
        settingsSignature(
          localSettings
        ) !==
        settingsSignature(
          cloudSettings
        );

      const shouldWrite =
        localWasDirty &&
        (
          mergedTransactionsChanged ||
          settingsChanged ||
          !alreadyProvisioned ||
          recoveredMissingTab
        );

      /*
       * Startup no longer writes every profile back to Google Sheets.
       */
      if (shouldWrite) {
        await apiRequest(
          'write',
          {
            method:
              'POST',

            body:
              localPayload
          }
        );
      }

      blob.cloudDirty =
        false;

      blob.lastSyncTime =
        new Date()
          .toLocaleTimeString(
            'en-IN',
            {
              hour:
                '2-digit',

              minute:
                '2-digit',

              second:
                '2-digit'
            }
          ) +
        ', Today';

      blob.lastSyncTimestamp =
        Date.now();

      saveProfileData(
        profile.id,
        blob
      );

      return {
        id:
          profile.id,

        name:
          profile.name,

        synced:
          true
      };
    } catch (error) {
      console.warn(
        `Profile sync failed for ${profile.name}:`,
        error
      );

      return {
        id:
          profile.id,

        name:
          profile.name,

        synced:
          false,

        reason:
          error?.message ||
          'Cloud request failed'
      };
    }
  }

  async function overwriteProfileFromLocal(profile) {
    if (!profile?.id) throw new Error('Choose a valid profile to back up to Google Sheets.');

    let tab = await provisionProfileTab(profile.id, { force: true });
    if (!tab) throw new Error(`Could not prepare the Google Sheets tab for ${profile.name || 'this profile'}.`);

    const blob = loadProfileData(profile.id);
    const expectedTransactions = sanitizeTransactions(blob.transactions || []);
    const payload = syncWriteBody({ tab }, profile, blob);

    // Explicit backup is the intentional local -> cloud overwrite operation.
    await apiRequest('write', { method: 'POST', body: payload });

    // Verify the write by reading the profile back; don't report success merely
    // because a request was sent.
    const verification = await apiRequest('read', {
      query: { tab, profileId: profile.id, profileName: profile.name || '' }
    });
    const actualTransactions = sanitizeTransactions(verification.data?.transactions || []);
    if (transactionSignature(actualTransactions) !== transactionSignature(expectedTransactions)) {
      throw new Error(`Google Sheets did not confirm the backup for ${profile.name || 'this profile'}. Your downloaded backup remains available.`);
    }

    blob.tabName = String(verification.tabName || verification.data?.tabName || tab);
    blob.sheetId = verification.sheetId || blob.sheetId || localStorage.getItem('lf_database_id') || '';
    blob.sheetUrl = verification.url || blob.sheetUrl || '';
    blob.cloudDirty = false;
    blob.lastSyncTimestamp = Date.now();
    blob.lastSyncTime = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ', Today';
    saveProfileData(profile.id, blob);
    return { id: profile.id, name: profile.name, synced: true, count: actualTransactions.length };
  }

  async function overwriteProfilesFromLocal() {
    const profiles = getProfiles();
    if (!profiles.length) throw new Error('There are no profiles to back up to Google Sheets.');
    const results = [];
    for (const profile of profiles) {
      results.push(await overwriteProfileFromLocal(profile));
    }
    return results;
  }

  async function syncRemainingProfiles(
    excludeId
  ) {
    const results =
      [];

    /*
     * Archived profiles must also synchronize.
     */
    const profiles =
      getProfiles().filter(
        profile =>
          profile.id !==
          excludeId
      );

    for (
      const profile of profiles
    ) {
      results.push(
        await syncProfile(
          profile
        )
      );
    }

    return results;
  }

  async function syncAllProfilesWithDiscovery(excludeId) {
    await discoverAndAdopt();
    return syncRemainingProfiles(excludeId);
  }

  async function syncProfilesWithLimit(
  profiles,
  concurrency = 2
) {
  const queue =
    Array.isArray(profiles)
      ? [...profiles]
      : [];

  const results =
    [];

  const workerCount =
    Math.max(
      1,
      Math.min(
        Number(concurrency) || 2,
        queue.length || 1
      )
    );

  async function worker() {
    while (
      queue.length > 0
    ) {
      const profile =
        queue.shift();

      if (!profile) {
        continue;
      }

      try {
        const result =
          await syncProfile(
            profile
          );

        results.push(
          result
        );
      } catch (error) {
        console.warn(
          `Profile synchronization failed for ${profile.name}:`,
          error
        );

        results.push({
          id:
            profile.id,

          name:
            profile.name,

          synced:
            false,

          reason:
            error?.message ||
            'Unknown synchronization error'
        });
      }
    }
  }

  await Promise.all(
    Array.from(
      {
        length:
          workerCount
      },
      () =>
        worker()
    )
  );

  return results;
}

async function startupSync() {
  if (
    window.__ledgerFlowStartupSyncPromise
  ) {
    return window.__ledgerFlowStartupSyncPromise;
  }

  window.__ledgerFlowStartupSyncPromise =
    (async () => {
      populateAccountUI();

      const hasCachedData =
        Array.isArray(
          state.transactions
        ) &&
        state.transactions.length >
          0;

      /*
       * Always render local data immediately.
       *
       * Cloud synchronization continues in the background and must never
       * block the application interface.
       */
      try {
        state.selectedYear =
          String(
            new Date().getFullYear()
          );

        state.yearUserSelected =
          false;

        if (
          typeof reportYear !==
          'undefined'
        ) {
          reportYear =
            String(
              new Date().getFullYear()
            );
        }

        if (
          typeof reportYearUserSelected !==
          'undefined'
        ) {
          reportYearUserSelected =
            false;
        }

        if (
          typeof buildCalendarSelectors ===
          'function'
        ) {
          buildCalendarSelectors();
        }

        renderProfileSwitcher();
        renderProfileManager();
        renderApp();
      } catch (error) {
        console.warn(
          'Cached LedgerFlow render failed:',
          error
        );
      }

      /*
       * Give the browser an opportunity to finish displaying the application
       * before beginning network synchronization.
       */
      await new Promise(
        resolve =>
          requestAnimationFrame(
            () => resolve()
          )
      );

      if (navigator.onLine === false) {
        updateStatus('offline', 'Offline — cloud connection unavailable');
        return;
      }
      updateStatus('checking', 'Checking cloud connection…');
      const connected =
        await ensureGoogleSession();

      if (!connected) {
        scheduleCloudRecovery();
        updateStatus(
          navigator.onLine === false ? 'pending' : 'pending',
          navigator.onLine === false ? 'Waiting for network connection' : 'Google session not ready — use Sync Now to reconnect'
        );

        return;
      }

      try {
        updateStatus(
          'syncing',
          'Fetching latest cloud data…'
        );

        const cachedDatabaseId =
          localStorage.getItem(
            'lf_database_id'
          ) ||
          state.sheetId ||
          '';

        let bootstrap =
          null;

        /*
         * Reuse the existing database when available.
         */
        if (
          cachedDatabaseId
        ) {
          bootstrap = {
            id:
              cachedDatabaseId,

            name:
              config.databaseName ||
              'LedgerFlow Database',

            url:
              localStorage.getItem(
                'lf_sheet_url'
              ) ||
              ''
          };
        } else {
          bootstrap =
            await apiRequest(
              'bootstrap',
              {
                method:
                  'POST',

                body: {
                  databaseName:
                    config.databaseName ||
                    'LedgerFlow Database'
                },

                timeoutMs:
                  30000
              }
            );
        }

        if (
          bootstrap?.id
        ) {
          localStorage.setItem(
            'lf_database_id',
            bootstrap.id
          );

          state.sheetId =
            bootstrap.id;
        }

        if (
          bootstrap?.url
        ) {
          localStorage.setItem(
            'lf_sheet_url',
            bootstrap.url
          );
        }

        updateDatabaseStatus(
          bootstrap || {}
        );

        /*
         * Discover profiles already stored in Google Sheets first.
         */
        updateStatus(
          'syncing',
          'Discovering cloud profiles…'
        );

        const cloudProfiles =
          await discoverCloudProfiles();
      
      /*
       * FIRST PRIORITY:
       *
       * Adopt all profiles already stored in Google Sheets before creating
       * anything locally.
       */
      if (
          cloudProfiles.length &&
          typeof adoptCloudProfiles ===
          'function'
      ) {
          await adoptCloudProfiles(
              cloudProfiles
          );
      }
      
      /*
       * Refresh profiles after cloud discovery.
       */
      let profiles =
          getProfiles();
      
      /*
       * Only create the first Personal profile when:
       *
       * 1. Google Sheets contains no profiles.
       * 2. This device contains no profiles.
       *
       * This prevents a second Personal profile from being created when
       * signing into another device.
       */
      if (
          profiles.length === 0 &&
          cloudProfiles.length === 0
      ) {
          const firstProfile = {
              id:
                  crypto.randomUUID(),
      
              name:
                  'Personal',
      
              color:
                  0,
      
              createdAt:
                  Date.now(),
      
              archived:
                  false
          };
      
          const firstProfileData = {
              transactions:
                  [],
      
              reconcileDate:
                  '',
      
              reconcileEnabled:
                  true,
      
              sheetId:
                  '',
      
              sheetUrl:
                  '',
      
              tabName:
                  '',
      
              autoSync:
                  true,
      
              lastSyncTime:
                  null,
      
              lastSyncTimestamp:
                  0
          };
      
          saveProfiles(
              [
                  firstProfile
              ]
          );
      
          saveProfileData(
              firstProfile.id,
              firstProfileData
          );
      
          state.activeProfileId =
              firstProfile.id;
      
          localStorage.setItem(
              'lf_active_profile',
              firstProfile.id
          );
      
          loadActiveProfileIntoState();
      
          profiles =
              getProfiles();
      }
      
      /*
       * If cloud profiles were adopted but this device had no active profile,
       * select the first non-archived profile.
       */
      if (
          profiles.length > 0
      ) {
          const activeProfile =
              profiles.find(
                  profile =>
                      profile.id ===
                      state.activeProfileId
              );
      
          if (!activeProfile) {
              const firstActiveProfile =
                  profiles.find(
                      profile =>
                          profile.archived !==
                          true
                  ) ||
                  profiles[0];
      
              if (
                  firstActiveProfile
              ) {
                  state.activeProfileId =
                      firstActiveProfile.id;
      
                  localStorage.setItem(
                      'lf_active_profile',
                      firstActiveProfile.id
                  );
      
                  loadActiveProfileIntoState();
              }
          }
      }
      
      /*
       * Refresh the complete profile list after cloud discovery.
       * This includes active and archived profiles.
       */
      profiles =
          getProfiles();

        /*
         * Synchronize profiles one at a time.
         *
         * Google Sheets requests can conflict when multiple profile tabs are
         * provisioned and written simultaneously. Sequential synchronization
         * is slower but prevents the application from appearing stuck while
         * concurrent requests wait on each other.
         */
        const profileSyncResults = [];

        for (
          let index = 0;
          index < profiles.length;
          index += 1
        ) {
          const profile = profiles[index];

          updateStatus(
            'syncing',
            `Synchronizing ${index + 1} of ${profiles.length} profiles…`
          );

          let syncResult = null;
          try {
            syncResult = await Promise.race([
              syncProfile(profile),
              new Promise((_, reject) =>
                setTimeout(() => reject(new Error(`Synchronization timed out for ${profile.name}.`)), 90000)
              )
            ]);
          } catch (error) {
            console.warn(`Profile synchronization failed for ${profile.name}:`, error);
            syncResult = {
              id: profile.id,
              name: profile.name,
              synced: false,
              reason: error?.message || 'Synchronization failed'
            };
          }

          profileSyncResults.push(syncResult || {
            id: profile.id,
            name: profile.name,
            synced: false,
            reason: 'No synchronization result was returned'
          });

          if (syncResult?.conflicts?.length) {
            window.__ledgerFlowSyncFailedProfiles = profileSyncResults.filter(result => !result?.synced);
            break;
          }

          // Update the active ledger immediately when its own cloud read finishes.
          // Do not make it wait for unrelated archived or secondary profiles.
          if (profile.id === state.activeProfileId && syncResult?.synced) {
            loadActiveProfileIntoState();
            if (typeof buildCalendarSelectors === 'function') buildCalendarSelectors();
            renderProfileSwitcher();
            renderProfileManager();
            renderApp();
          }

          await new Promise(resolve => setTimeout(resolve, 0));
        }

        const updatedProfiles =
          getProfiles();

        const activeProfile =
          updatedProfiles.find(
            profile =>
              profile.id ===
              state.activeProfileId
          );

        if (
          !activeProfile ||
          activeProfile.archived ===
            true
        ) {
          const firstActiveProfile =
            updatedProfiles.find(
              profile =>
                profile.archived !==
                true
            );

          if (
            firstActiveProfile
          ) {
            state.activeProfileId =
              firstActiveProfile.id;

            localStorage.setItem(
              'lf_active_profile',
              firstActiveProfile.id
            );
          }
        }

        loadActiveProfileIntoState();

        if (
          typeof buildCalendarSelectors ===
          'function'
        ) {
          buildCalendarSelectors();
        }

        renderProfileSwitcher();
        renderProfileManager();
        renderApp();

        state.lastSyncTimestamp =
          Date.now();

        state.lastSyncTime =
          new Date()
            .toLocaleTimeString(
              'en-IN',
              {
                hour:
                  '2-digit',

                minute:
                  '2-digit',

                second:
                  '2-digit'
              }
            ) +
          ', Today';

        saveState();

        const failedProfileSyncs = profileSyncResults.filter(result => !result?.synced);
        window.__ledgerFlowSyncFailedProfiles = failedProfileSyncs;
        // Expose profile-level failures for diagnostics without including transaction data.
        window.__ledgerFlowLastCloudError = failedProfileSyncs.length
          ? failedProfileSyncs.map(result => `${result.name || result.id}: ${result.reason || 'Sync failed'}`).join(' | ')
          : undefined;
        window.__ledgerFlowSyncDiagnostics = {
          checkedAt: new Date().toISOString(),
          status: failedProfileSyncs.length ? 'failed' : 'connected',
          totalProfiles: profiles.length,
          failedProfiles: failedProfileSyncs.map(result => ({ name: result.name, reason: result.reason || 'Sync failed' }))
        };
        if (failedProfileSyncs.length) {
          scheduleCloudRecovery();
          console.warn('LedgerFlow profile sync failed:', failedProfileSyncs.map(result => ({
            profile: result.name || result.id,
            reason: result.reason || 'Sync failed'
          })));
          const activeFailed = failedProfileSyncs.some(result => result.id === state.activeProfileId);
          updateStatus(
            activeFailed ? 'failed' : 'failed',
            activeFailed
              ? 'Active profile sync failed — using cached data'
              : `${profiles.length - failedProfileSyncs.length} profiles synced • ${failedProfileSyncs.length} need retry`
          );
        } else {
          updateStatus('connected', 'Cloud Connected');
        }

        updateDatabaseStatus({
          ...(bootstrap || {}),

          profiles:
            getProfiles(),

          lastSyncTime:
            state.lastSyncTime
        });
      } catch (error) {
        scheduleCloudRecovery();
        console.warn(
          'Automatic cloud sync failed:',
          error
        );

        window.__ledgerFlowLastCloudError =
          error?.message ||
          'Cloud synchronization failed.';
        window.__ledgerFlowSyncDiagnostics = {
          checkedAt: new Date().toISOString(),
          status: 'failed',
          reason: window.__ledgerFlowLastCloudError
        };

        updateStatus(
          navigator.onLine === false ? 'pending' : 'failed',
          error?.message || 'Cloud sync failed — tap Sync to retry'
        );
      }
    })();

  try {
    return await
      window.__ledgerFlowStartupSyncPromise;
  } finally {
    window.__ledgerFlowStartupSyncPromise =
      null;
  }
}

  function markProfileDirty(
    profileId =
      state.activeProfileId
  ) {
    if (!profileId) {
      return;
    }

    const blob =
      loadProfileData(
        profileId
      );

    blob.cloudDirty =
      true;

    saveProfileData(
      profileId,
      blob
    );
  }

// Expose cloud functions to window for inline script access
window.markProfileDirty = markProfileDirty;
window.resolveSyncTarget = resolveSyncTarget;
window.apiRequest = apiRequest;
window.scheduleUpload = scheduleUpload;
window.autoUpload = autoUpload;
window.discoverAndAdopt = discoverAndAdopt;
window.ensureUserWorkspace = ensureUserWorkspace;
window.ensureProvisioned = ensureProvisioned;
window.triggerImmediateSync = triggerImmediateSync;
window.isSignedIn = isSignedIn;
window.getAccount = getAccount;
window.saveAccount = saveAccount;
window.saveProfileData = saveProfileData;
window.loadProfileData = loadProfileData;
window.getProfiles = getProfiles;
window.switchProfile = switchProfile;
window.createLocalBackup = createLocalBackup;
window.normalizeBooleanSetting = normalizeBooleanSetting;
window.updateStatus = updateStatus;
window.safeParseJSON = safeParseJSON;
window.handleMissingTab = handleMissingTab;
window.startLedgerFlowCloudOnce = startLedgerFlowCloudOnce;
window.getMasterUrl = getMasterUrl;
window.setMasterUrl = setMasterUrl;
window.getUserId = getUserId;
window.saveState = saveState;
window.loadActiveProfileIntoState = loadActiveProfileIntoState;
window.populateSyncSettingsUI = populateSyncSettingsUI;
window.renderOptionalFeatures = renderOptionalFeatures;
window.lfRefreshFeaturePanels = lfRefreshFeaturePanels;
window.lfApplyCategoryVisibility = lfApplyCategoryVisibility;
window.initCategories = initCategories;
window.renderApp = renderApp;
window.switchTab = switchTab;
window.populateAccountUI = populateAccountUI;
window.renderProfileSwitcher = renderProfileSwitcher;
window.renderRecentlyDeletedSection = renderRecentlyDeletedSection;
window.renderProfileManager = renderProfileManager;
window.showModal = showModal;
window.updateReconcileUI = updateReconcileUI;
window.toggleReconcileFeature = toggleReconcileFeature;
window.toggleOptionalFeatures = toggleOptionalFeatures;
window.toggleOptionalFeaturesIfClosed = function () {
  const panel = document.getElementById('optional-features-content');
  const button = document.getElementById('optional-features-toggle');
  if (panel && panel.classList.contains('hidden') && typeof window.toggleOptionalFeatures === 'function') {
    window.toggleOptionalFeatures();
  } else if (button?.getAttribute('aria-expanded') === 'false' && typeof window.toggleOptionalFeatures === 'function') {
    window.toggleOptionalFeatures();
  }
};

  async function autoUpload() {
    if (uploadPromise) {
      return uploadPromise;
    }

    uploadPromise =
      (async () => {
        if (!isSignedIn()) {
          return;
        }

        /*
         * Never upload while the startup cloud read is still running.
         */
        if (
          window.__ledgerFlowStartupSyncPromise
        ) {
          try {
            await window.__ledgerFlowStartupSyncPromise;
          } catch (_) {}
        }

        const profile =
          getProfiles().find(
            item =>
              item.id ===
              state.activeProfileId
          );

        if (!profile) {
          return;
        }

        if (
          !(
            await ensureGoogleSession(
              {
                allowInteractive:
                  false
              }
            )
          )
        ) {
          const pendingBlob = loadProfileData(profile.id);
          try {
            addToOfflineQueue(profile.id, {
              action: 'write',
              data: syncWriteBody(
                { tab: pendingBlob.tabName || '' },
                profile,
                pendingBlob
              )
            });
          } catch (queueError) {
            console.error('Could not queue offline LedgerFlow changes:', queueError);
          }

          updateStatus(
            navigator.onLine ? SYNC_STATUS.FAILED : SYNC_STATUS.PENDING,
            navigator.onLine
              ? 'Google session unavailable. Sign in and retry synchronization.'
              : 'Pending (offline): saved locally and waiting for a connection.'
          );

          return;
        }

        const target =
          resolveSyncTarget();

        if (!target) {
          return;
        }

        if (!target.tab) {
          target.tab =
            await provisionProfileTab(
              profile.id
            );
        }

        if (!target.tab) {
          return;
        }

        state.syncPending =
          true;

        updateStatus(
          'syncing',
          'Syncing…'
        );

        try {
          const blob =
            loadProfileData(
              profile.id
            );

          blob.transactions = normalizeTransactionRecords(blob.transactions);
          const payload = syncWriteBody(
            { tab: target.tab },
            profile,
            blob
          );

          await apiRequest(
            'write',
            {
              method:
                'POST',

              body:
                payload
            }
          );

          blob.schemaVersion = CURRENT_SCHEMA_VERSION;
          blob.cloudDirty =
            false;

          blob.lastSyncTime =
            new Date()
              .toLocaleTimeString(
                'en-IN',
                {
                  hour:
                    '2-digit',

                  minute:
                    '2-digit',

                  second:
                    '2-digit'
                }
              ) +
            ', Today';

          blob.lastSyncTimestamp =
            Date.now();

          saveProfileData(
            profile.id,
            blob
          );

          if (
            profile.id ===
            state.activeProfileId
          ) {
            state.lastSyncTime =
              blob.lastSyncTime;

            state.lastSyncTimestamp =
              blob.lastSyncTimestamp;

            saveState();
          }

          updateStatus(
            'connected',
            'Cloud Connected'
          );

          updateDatabaseStatus(
            {
              lastSyncTime:
                blob.lastSyncTime
            }
          );
        } catch (error) {
          console.warn('Automatic upload failed:', error);
          const reason = error?.message || 'Automatic upload failed.';
          try {
            addToOfflineQueue(profile.id, {
              action: 'write',
              data: syncWriteBody({ tab: target.tab }, profile, blob)
            });
          } catch (queueError) {
            console.error('Could not queue failed upload:', queueError);
          }

          if (!navigator.onLine || error?.name === 'TypeError' || error?.status === 429) {
            updateStatus(SYNC_STATUS.PENDING, `Pending (offline): ${reason}`);
          } else {
            updateStatus(SYNC_STATUS.FAILED, reason);
          }
        } finally {
          state.syncPending =
            false;

          renderApp();
        }
      })();

    try {
      return await uploadPromise;
    } finally {
      uploadPromise =
        null;
    }
  }

  function scheduleUpload() {
    markProfileDirty();

    if (
      window.__ledgerFlowUploadTimer
    ) {
      clearTimeout(
        window.__ledgerFlowUploadTimer
      );
    }

    window.__ledgerFlowUploadTimer =
      setTimeout(
        () =>
          void autoUpload(),
        1200
      );
  }

  async function triggerImmediateSync() {
    if (!(await ensureGoogleSession({ allowInteractive: true }))) {
      showModal('error', 'Google Connection Required', window.__ledgerFlowLastCloudError || 'Reconnect your Google account in Settings and try again.');
      return;
    }
    updateStatus('syncing', 'Syncing…');
    window.__ledgerFlowLastCloudError = '';
    try {
      window.__ledgerFlowStartupSyncPromise = null;
      await startupSync();
      if (window.__ledgerFlowLastCloudError) throw new Error(window.__ledgerFlowLastCloudError);
      showModal('success', 'Synchronization Successful', 'All LedgerFlow profiles are synchronized with your Google Sheet.');
    } catch (error) {
      console.error('Manual synchronization failed:', error);
      showModal('error', 'Synchronization Failed', /invalid authentication credentials|oauth 2 access token|authorization expired|google authorization required/i.test(error?.message || '') ? 'Google access has expired or been revoked. Go to Settings → Google Account → Continue with Google to reconnect, then tap Sync Now. Your local data has not been deleted.' : (error.message || 'Could not synchronize the database.'));
    }
  }

  function updateDatabaseStatus(result = {}) {
    const name = document.getElementById('sheet-name-status');
    const count = document.getElementById('sheet-profile-count');
    const last = document.getElementById('sheet-last-sync');
    if (name) name.textContent = result.name || config.databaseName || 'LedgerFlow Database';
    if (count && Array.isArray(result.profiles)) count.textContent = String(result.profiles.length);
    if (last && (result.lastSyncTime || state?.lastSyncTime)) last.textContent = result.lastSyncTime || state.lastSyncTime;
    const diag = document.getElementById('diag-status');
    if (diag) diag.textContent = 'Automatic Google Sheets Database';
    const diagTime = document.getElementById('diag-time');
    if (diagTime && (result.lastSyncTime || state?.lastSyncTime)) diagTime.textContent = result.lastSyncTime || state.lastSyncTime;
  }

  async function openLedgerFlowSheet() {
    // A stored sheet URL is not evidence of an authenticated LedgerFlow session.
    const verified = await refreshAccountFromServer();
    if (!verified) {
      showModal('info', 'Sign in required', 'Continue with Google before opening your LedgerFlow spreadsheet.', 'Continue with Google', () => window.startGoogleSignIn());
      return false;
    }
    const cachedUrl = localStorage.getItem('lf_sheet_url') || state?.sheetUrl || '';
    const cachedId = localStorage.getItem('lf_database_id') || state?.sheetId || '';
    let url = '';
    try {
      if (cachedUrl) {
        const parsed = new URL(cachedUrl);
        if (parsed.protocol === 'https:' && ['docs.google.com', 'drive.google.com'].includes(parsed.hostname)) url = parsed.href;
      }
      if (!url && /^[a-zA-Z0-9_-]{20,}$/.test(cachedId)) {
        url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(cachedId)}/edit`;
      }
    } catch (_) {}
    if (!url) {
      showModal('info', 'Sheet not ready', 'Synchronize your Google account to discover the spreadsheet.');
      return false;
    }
    try {
      if (window.Capacitor?.Plugins?.ExternalBrowser?.open) {
        await window.Capacitor.Plugins.ExternalBrowser.open({ url });
      } else {
        // Opening after the session request can be popup-blocked; navigation is reliable.
        window.location.assign(url);
      }
      return true;
    } catch (error) {
      showModal('error', 'Cannot open sheet', error?.message || 'Unable to open Google Sheets.');
      return false;
    }
  }

  // Inline HTML onclick handlers execute in the global scope.
  // Expose the actions explicitly; otherwise taps silently throw ReferenceError.
  window.startGoogleSignIn = startGoogleSignIn;
  window.openLedgerFlowSheet = openLedgerFlowSheet;

  // ============================================================
// FEATURE 11: SYNC STATUS, OFFLINE QUEUE, CONFLICT HANDLING, SYNC LOG
// ============================================================

const SYNC_STATUS = {
  CONNECTED: 'connected',
  SYNCING: 'syncing',
  PENDING: 'pending',
  FAILED: 'failed',
  OFFLINE: 'offline'
};

const CRITICAL_FIELDS = ['amount', 'type', 'date'];
const NON_CRITICAL_FIELDS = ['description', 'category', 'tags', 'notes', 'attachments'];
function normalizeTransactionRecords(records) {
  const now = Date.now();
  const source = typeof sanitizeTransactions === 'function'
    ? sanitizeTransactions(records)
    : (Array.isArray(records) ? records : []);

  return source.map(transaction => {
    const tx = transaction && typeof transaction === 'object' ? transaction : {};
    const timestamp = Number(tx.updatedAt || tx.timestamp || tx.createdAt || now);
    return {
      ...tx,
      id: String(tx.id || crypto.randomUUID()),
      createdAt: Number(tx.createdAt || timestamp),
      updatedAt: Number(tx.updatedAt || timestamp),
      timestamp,
      category: String(tx.category || ''),
      tags: String(tx.tags || '')
    };
  });
}

// Offline queue key prefix
const OFFLINE_QUEUE_PREFIX = 'lf_offline_queue_';

function getOfflineQueueKey(profileId) {
  return OFFLINE_QUEUE_PREFIX + profileId;
}

function getOfflineQueue(profileId) {
  try {
    return JSON.parse(localStorage.getItem(getOfflineQueueKey(profileId)) || '[]');
  } catch (_) {
    return [];
  }
}

function saveOfflineQueue(profileId, queue) {
  try {
    localStorage.setItem(getOfflineQueueKey(profileId), JSON.stringify(queue));
  } catch (_) {}
}

function addToOfflineQueue(profileId, operation) {
  const queue = getOfflineQueue(profileId);
  const entry = {
    ...operation,
    timestamp: Date.now(),
    retryCount: 0
  };

  // A write is a full profile snapshot. Keep only the newest queued snapshot
  // so an older offline write can never overwrite newer local edits.
  if (entry.action === 'write') {
    const previousWrite = queue.findIndex(item => item.action === 'write');
    if (previousWrite >= 0) queue.splice(previousWrite, 1);
  }
  queue.push(entry);
  saveOfflineQueue(profileId, queue);
}

async function flushOfflineQueue(profileId, { force = false } = {}) {
  if (!isSignedIn()) return;
  const queue = getOfflineQueue(profileId);
  if (!queue.length) return;

  const connected = await ensureGoogleSession({ allowInteractive: false });
  if (!connected) return;

  const profile = getProfiles().find(p => p.id === profileId);
  if (!profile) return;

  const target = resolveSyncTarget();
  if (!target || !target.tab) return;

  const remaining = [];
  let lastError = '';
  for (const originalOperation of queue) {
    const op = force ? { ...originalOperation, retryCount: 0 } : originalOperation;
    if (op.retryCount >= 5) {
      // Max retries exceeded, keep in queue but don't retry automatically
      remaining.push(op);
      continue;
    }
    try {
      if (op.action === 'write') {
        // Reconcile against the current cloud snapshot before writing. This
        // keeps conflict detection active when replaying offline changes.
        const result = await syncProfile(profile);
        if (!result?.synced) {
          throw new Error(result?.reason || 'The pending profile changes still need attention.');
        }
      }
      // Success - don't re-add to queue
    } catch (err) {
      lastError = err?.message || 'Queued change could not be synchronized.';
      remaining.push({ ...op, retryCount: Number(op.retryCount || 0) + 1, lastError });
    }
  }
  saveOfflineQueue(profileId, remaining);

  if (remaining.length === 0) {
    updateStatus(SYNC_STATUS.CONNECTED, 'Synced');
  } else if (!navigator.onLine) {
    updateStatus(SYNC_STATUS.PENDING, `${remaining.length} change(s) pending offline`);
  } else if (lastError) {
    updateStatus(SYNC_STATUS.FAILED, lastError);
  }
}

function getPendingCount(profileId) {
  return getOfflineQueue(profileId).length;
}

function updateSyncStatus(status, message) {
  updateStatus(status, message);
}

// Enhanced syncProfile with conflict detection
async function syncProfileWithConflicts(profile) {
  const originalBlob = loadProfileData(profile.id);
  const alreadyProvisioned = !!String(originalBlob.tabName || '').trim();

  let tab = alreadyProvisioned
    ? String(originalBlob.tabName).trim()
    : await provisionProfileTab(profile.id);

  if (!tab) {
    return { id: profile.id, name: profile.name, synced: false, reason: 'provision' };
  }

  const blob = loadProfileData(profile.id);
  const originalTransactions = Array.isArray(blob.transactions) ? blob.transactions : [];
  blob.transactions = normalizeTransactionRecords(originalTransactions);
  const localMetadataChanged = originalTransactions.some((tx, index) =>
    !tx?.id || !tx?.createdAt || !tx?.updatedAt || tx.id !== blob.transactions[index]?.id
  );
  let localWasDirty = !alreadyProvisioned || blob.cloudDirty === true;
  let recoveredMissingTab = false;

  try {
    let result;
    try {
      result = await apiRequest('read', {
        query: { tab, profileId: profile.id, profileName: profile.name || '' }
      });
    } catch (readError) {
      const message = String(readError?.message || '');
      const missingTab = /tab .* not found|was not found|unable to parse range|no existing tab could be matched/i.test(message);
      if (!missingTab) throw readError;

      const repairedTab = await provisionProfileTab(profile.id, { force: true });
      if (!repairedTab) throw readError;

      tab = repairedTab;
      recoveredMissingTab = true;
      localWasDirty = true;
      result = await apiRequest('read', {
        query: { tab, profileId: profile.id, profileName: profile.name || '' }
      });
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

    if (!localWasDirty || cloudSettings.reconcileDate !== undefined) {
      blob.reconcileDate = normalizeReconcileDate(cloudSettings.reconcileDate) || '';
    }
    if (!localWasDirty || cloudSettings.reconcileEnabled !== undefined) {
      blob.reconcileEnabled = normalizeBooleanSetting(cloudSettings.reconcileEnabled, true);
    }
    if (Array.isArray(cloudSettings.importHistory)) {
      blob.importHistory = cloudSettings.importHistory;
      try { localStorage.setItem(`${IMPORT_HISTORY_KEY}_${profile.id}`, JSON.stringify(blob.importHistory)); } catch (_) {}
    }
    if (cloudSettings.categoryLearning && typeof cloudSettings.categoryLearning === 'object') {
      blob.categoryLearning = cloudSettings.categoryLearning;
      try { localStorage.setItem(`${CATEGORY_LEARNING_KEY}_${profile.id}`, JSON.stringify(blob.categoryLearning)); } catch (_) {}
    }
    if (cloudSettings.ledgerFlowSettings && typeof cloudSettings.ledgerFlowSettings === 'object') {
      blob.settings = cloudSettings.ledgerFlowSettings;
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

    const shouldWrite = localWasDirty &&
      (mergedTransactionsChanged || settingsChanged || !alreadyProvisioned || recoveredMissingTab);

    if (shouldWrite) {
      if (needsMigration || localMetadataChanged) {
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

      await apiRequest('write', {
        method: 'POST',
        body: {
          ...localPayload,
          lastKnownTimestamps,
          detectConflicts: true
        }
      });
    }

    blob.transactions = normalizeTransactionRecords(blob.transactions);
    blob.schemaVersion = CURRENT_SCHEMA_VERSION;
    blob.lastSyncedIds = blob.transactions.map(tx => String(tx.id));
    blob.cloudDirty = false;
    blob.lastSyncTime = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ', Today';
    blob.lastSyncTimestamp = Date.now();

    saveProfileData(profile.id, blob);

    return {
      id: profile.id,
      name: profile.name,
      synced: true
    };
  } catch (error) {
    console.warn(`Profile sync failed for ${profile.name}:`, error);
    const reason = error?.message || 'Cloud request failed';
    if (localWasDirty && !/safety backup/i.test(reason)) {
      try {
        addToOfflineQueue(profile.id, {
          action: 'write',
          data: syncWriteBody({ tab }, profile, blob)
        });
      } catch (queueError) {
        console.error('Could not queue pending LedgerFlow changes:', queueError);
      }
    }
    if (!navigator.onLine || error?.name === 'TypeError') {
      updateSyncStatus(SYNC_STATUS.PENDING, `Pending (offline): ${reason}`);
    } else {
      updateSyncStatus(SYNC_STATUS.FAILED, reason);
    }
    return {
      id: profile.id,
      name: profile.name,
      synced: false,
      reason
    };
  }
}

// Resolve a conflict with user's choice
async function resolveConflict(profileId, conflict, resolution) {
  // resolution: 'local' | 'cloud' | 'both'
  const profile = getProfiles().find(p => p.id === profileId);
  if (!profile) throw new Error('Profile not found');

  const blob = loadProfileData(profileId);
  const tab = blob.tabName;
  if (!tab) throw new Error('Profile not provisioned');
  const safetyBackup = createLocalBackup(profileId, 'before-conflict-resolution');
  if (!safetyBackup) throw new Error('A safety backup could not be created. Conflict resolution was cancelled.');

  // Read current cloud data
  const result = await apiRequest('read', {
    query: { tab, profileId: profile.id, profileName: profile.name || '' }
  });

  const cloudTransactions = (result.data?.transactions || []).map(t => ({
    ...t,
    timestamp: Number(t.timestamp || new Date(t.date).getTime() || 0)
  }));

  // Find the cloud transaction
  const cloudTx = cloudTransactions.find(t => t.id === conflict.id);
  const localTx = conflict.local;

  let resolvedTx;
  if (resolution === 'local') {
    resolvedTx = { ...localTx, timestamp: Date.now() };
  } else if (resolution === 'cloud') {
    resolvedTx = { ...cloudTx, timestamp: Date.now() };
  } else if (resolution === 'both') {
    // Create a new transaction with merged data (local critical fields, cloud others)
    resolvedTx = {
      id: crypto.randomUUID(),
      date: localTx.date,
      type: localTx.type,
      amount: localTx.amount,
      description: `${localTx.description} [merged]`,
      timestamp: Date.now()
    };
    // The original cloud version remains in cloudTransactions; the new local
    // version is appended below when the final merged list is constructed.
  } else {
    throw new Error('Invalid resolution');
  }

  // Keep Both must preserve the original cloud record and add a second
  // transaction carrying the local version under its own stable ID.
  const mergedTransactions = resolution === 'both'
    ? [...cloudTransactions, resolvedTx]
    : cloudTransactions.map(tx => tx.id === conflict.id ? resolvedTx : tx);

  // Write resolved data
  const payload = syncWriteBody({ tab }, profile, {
    ...blob,
    transactions: mergedTransactions
  });

  const writeResult = await apiRequest('resolve-conflict', {
    method: 'POST',
    body: {
      tab,
      profileId: profile.id,
      conflictId: conflict.id,
      resolution,
      resolvedTransaction: resolution === 'both' ? resolvedTx : (resolution === 'local' ? localTx : cloudTx)
    }
  });

  if (writeResult.status === 'success') {
    // Update local blob
    blob.transactions = mergedTransactions;
    blob.cloudDirty = false;
    blob.lastSyncTime = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ', Today';
    blob.lastSyncTimestamp = Date.now();
    saveProfileData(profileId, blob);

    // Update _lastSyncedTimestamp
    for (const tx of blob.transactions) {
      if (tx.id === conflict.id || (resolution === 'both' && tx.id === resolvedTx.id)) {
        tx._lastSyncedTimestamp = Date.now();
      }
    }
    saveProfileData(profileId, blob);
  }

  return writeResult;
}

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

async function retryLedgerFlowSync() {
  window.__ledgerFlowSyncDiagnostics = { checkedAt: new Date().toISOString(), status: 'retrying' };
  updateStatus(SYNC_STATUS.SYNCING, 'Retrying synchronization…');
  // A manual retry must recheck the session and not inherit a previous failed sync.
  sessionReadyUntil = 0;
  window.__ledgerFlowStartupSyncPromise = null;
  try {
    const connected = await ensureGoogleSession({ allowInteractive: true });
    if (!connected) {
      window.__ledgerFlowLastCloudError = 'Google session unavailable. Please sign in again to restore cloud access.';
      updateStatus(SYNC_STATUS.FAILED, window.__ledgerFlowLastCloudError);
      return false;
    }

    await startupSync();
    if (window.currentConflictResolution || (window.__ledgerFlowSyncFailedProfiles || []).length > 0) {
      return false;
    }
    for (const profile of getProfiles()) {
      if (getPendingCount(profile.id) > 0) {
        await flushOfflineQueue(profile.id, { force: true });
      }
    }

    const pending = getProfiles().reduce((count, profile) => count + getPendingCount(profile.id), 0);
    if (pending > 0) {
      updateStatus(SYNC_STATUS.PENDING, `${pending} change(s) are still pending.`);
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
  getAccount,
  saveAccount,
  isSignedIn,
  getUserId,
  getMasterUrl,
  setMasterUrl,
  authQuery,
  authFields,
  populateAccountUI,
  startGoogleSignIn,
  logIn: startGoogleSignIn,
  signUp: startGoogleSignIn,
  logOut,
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
  retryLedgerFlowSync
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
    pending
      ? 'Pending (offline): local changes will sync when online.'
      : 'Offline. No unsynchronized changes are waiting.'
  );
});

// Startup-only retry: never restart sync on tab focus/visibility changes.
let cloudRecoveryTimer = null;
let cloudRecoveryAttempts = 0;
function scheduleCloudRecovery() {
  if (cloudRecoveryTimer || cloudRecoveryAttempts >= 5 || navigator.onLine === false) return;
  const delay = Math.min(30000, 1500 * Math.pow(2, cloudRecoveryAttempts++));
  cloudRecoveryTimer = window.setTimeout(async () => {
    cloudRecoveryTimer = null;
    if (navigator.onLine === false) return;
    // Do not race an already running startup sync.
    if (window.__ledgerFlowStartupSyncPromise) { scheduleCloudRecovery(); return; }
    try {
      await startupSync();
      if (window.__ledgerFlowSyncDiagnostics?.status === 'failed' ||
          (window.__ledgerFlowSyncFailedProfiles || []).length) scheduleCloudRecovery();
      else cloudRecoveryAttempts = 0;
    } catch (error) {
      console.warn('Startup cloud retry failed:', error);
      scheduleCloudRecovery();
    }
  }, delay);
}
function startLedgerFlowCloudOnce() {
  if (window.__ledgerFlowCloudStartupStarted) {
    return;
  }

  window.__ledgerFlowCloudStartupStarted =
    true;

  setupNativeAuthListener();

  updateStatus(navigator.onLine === false ? 'offline' : 'checking',
    navigator.onLine === false ? 'Offline — cloud connection unavailable' : 'Checking cloud connection…');

  populateAccountUI();

  showAuthGate(
    false
  );

  /*
   * Never wait for the browser's complete window load event.
   *
   * External Google scripts, fonts, cached resources, or a slow network
   * resource can delay the load event. The application interface is already
   * available because this file is loaded at the bottom of index.html.
   */
  window.setTimeout(
    () => {
      Promise.resolve()
        .then(
          () =>
            startupSync()
        )
        .catch(
          error => {
            console.warn(
              'Background cloud startup synchronization failed:',
              error
            );

            updateStatus(
              'offline',
              Array.isArray(
                state?.transactions
              ) &&
              state.transactions.length
                ? 'Using cached data'
                : 'Offline'
            );
          }
        );
    },
    0
  );
}

if (
  document.readyState ===
  'loading'
) {
  document.addEventListener(
    'DOMContentLoaded',
    startLedgerFlowCloudOnce,
    {
      once:
        true
    }
  );
} else {
  startLedgerFlowCloudOnce();
}

})();
