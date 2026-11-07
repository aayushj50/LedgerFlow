(() => {
  'use strict';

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

  const SESSION_CACHE_MS = 30000;
  let sessionReadyUntil = 0;
  let sessionCheckPromise = null;
  const provisionPromises = new Map();
  let uploadPromise = null;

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
    if (isNativeAndroid) {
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

    await waitForGoogleIdentity();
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
    if (checkbox && !checkbox.checked) {
      const statusEl = document.getElementById('auth-gate-status');
      if (statusEl) statusEl.textContent = 'Please accept the Terms of Service and Privacy Policy to continue.';
      checkbox.focus();
      return false;
    }
    const connected = await establishGoogleSession({ interactive: true });
    if (connected) { await startupSync(); return true; }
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
        'offline',
        getAccount()
          ? 'Using cached data'
          : 'Offline'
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

    const transactions =
      Array.isArray(
        resolvedBlob.transactions
      )
        ? resolvedBlob.transactions
        : Array.isArray(
            state.transactions
          )
          ? state.transactions
          : [];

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

      const connected =
        await ensureGoogleSession();

      if (!connected) {
        updateStatus(
          'offline',
          hasCachedData
            ? 'Using cached data'
            : 'Offline'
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
        if (failedProfileSyncs.length) {
          const activeFailed = failedProfileSyncs.some(result => result.id === state.activeProfileId);
          updateStatus(
            activeFailed ? 'offline' : 'connected',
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
        console.warn(
          'Automatic cloud sync failed:',
          error
        );

        window.__ledgerFlowLastCloudError =
          error?.message ||
          'Cloud synchronization failed.';

        updateStatus(
          'offline',
          hasCachedData
            ? 'Using cached data'
            : 'Cloud unavailable'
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
          updateStatus(
            'offline',
            'Saved locally • Google sync paused'
          );

          return;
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

          await apiRequest(
            'write',
            {
              method:
                'POST',

              body:
                syncWriteBody(
                  {
                    tab:
                      target.tab
                  },
                  profile,
                  blob
                )
            }
          );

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
          console.warn(
            'Automatic upload failed:',
            error
          );

          updateStatus(
            'offline',
            error?.status === 429
              ? 'Cloud busy • retrying later'
              : 'Cloud unavailable'
          );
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
    if (!(await ensureGoogleSession({ allowInteractive: true }))) return;
    updateStatus('syncing', 'Syncing…');
    window.__ledgerFlowLastCloudError = '';
    try {
      await startupSync();
      if (window.__ledgerFlowLastCloudError) throw new Error(window.__ledgerFlowLastCloudError);
      showModal('success', 'Synchronization Successful', 'All LedgerFlow profiles are synchronized with your Google Sheet.');
    } catch (error) {
      console.error('Manual synchronization failed:', error);
      showModal('error', 'Synchronization Failed', error.message || 'Could not synchronize the database.');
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

  function openLedgerFlowSheet() {
    const url = localStorage.getItem('lf_sheet_url');
    if (!url) {
      showModal('info', 'Sheet Not Ready', 'LedgerFlow is still creating your Google Sheet. Try again in a moment.');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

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
    handleMissingTab: () => false
  });

function startLedgerFlowCloudOnce() {
  if (window.__ledgerFlowCloudStartupStarted) {
    return;
  }

  window.__ledgerFlowCloudStartupStarted =
    true;

  setupNativeAuthListener();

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
