
        // Application State
        // Default categories (editable)
        const DEFAULT_CATEGORIES = [
            { name: 'Food', color: '#ef4444' },
            { name: 'Groceries', color: '#f97316' },
            { name: 'Rent', color: '#eab308' },
            { name: 'Utilities', color: '#84cc16' },
            { name: 'Transport', color: '#22c55e' },
            { name: 'Shopping', color: '#06b6d4' },
            { name: 'Health', color: '#3b82f6' },
            { name: 'Education', color: '#8b5cf6' },
            { name: 'Entertainment', color: '#d946ef' },
            { name: 'Salary', color: '#059669' },
            { name: 'Investment', color: '#0d9488' },
            { name: 'Transfer', color: '#64748b' },
            { name: 'Other', color: '#94a3b8' }
        ];

        let state = {
            transactions: [],
            currency: '₹',
            typeFilter: 'all',
            selectedMonth: String(new Date().getMonth()),
            selectedYear: String(new Date().getFullYear()),
            yearUserSelected: false,
            searchQuery: '',
            lastCheckedDate: '',
            reconcileEnabled: true,
            showUncheckedOnly: false,
            sheetId: '',
            sheetUrl: '',
            tabName: '',
            autoSync: true,
            syncPending: false,
            lastSyncTime: null,
            lastSyncTimestamp: 0,
            // Category state (per profile)
            categories: [],
            categoryAutoMode: 'manual', // 'manual' | 'suggest' | 'automatic'
            activeProfileId: null,
            filterFromDate: '',
            filterToDate: '',
            selectedTx: []
        };

        // Reports filter state (independent from dashboard filters)
        let reportMonth = String(new Date().getMonth());
        let reportYear = String(new Date().getFullYear());
        let reportYearUserSelected = false;
        let reportFilterMode = 'month'; // 'month' or 'range'
        let reportFromDate = '';
        let reportToDate = '';

        let reportsRatioChart = null;
        let reportPrimaryChart = null;
        let reportSecondaryChart = null;
        let activeReportType = 'overview';
        let deferredPrompt = null;
        let editingId = null;
        let uploadTimer = null;

        // Transaction-table sort state (view preference, not profile data).
        // Default = chronological: newest date first, latest entry on top.
        let currentSort = { key: 'date', dir: 'desc' };

        // Click a column header to sort by it; clicking again flips direction.
        function setSort(key) {
            if (currentSort.key === key) {
                currentSort.dir = currentSort.dir === 'desc' ? 'asc' : 'desc';
            } else {
                currentSort.key = key;
                // Descending feels right for date/amount/status; ascending for text.
                currentSort.dir = (key === 'description' || key === 'type') ? 'asc' : 'desc';
            }
            renderApp();
        }

        // Comparator used for the transaction table. Primary key comes from
        // currentSort; equal rows fall back to newest-entry-first so the most
        // recent record on the same date always sits on top (per request).
        function compareForDisplay(a, b) {
            const { key, dir } = currentSort;
            let primary = 0;
            switch (key) {
                case 'date': primary = new Date(a.date) - new Date(b.date); break;
                case 'amount': primary = (a.amount || 0) - (b.amount || 0); break;
                case 'type': primary = String(a.type).localeCompare(String(b.type)); break;
                case 'status': {
                    const av = (a.date <= (state.lastCheckedDate || '')) ? 1 : 0; // Verified
                    const bv = (b.date <= (state.lastCheckedDate || '')) ? 1 : 0;
                    primary = av - bv;
                    break;
                }
                case 'description': primary = String(a.description).localeCompare(String(b.description)); break;
            }
            if (primary !== 0) return dir === 'asc' ? primary : -primary;
            const dateDiff = new Date(b.date) - new Date(a.date);
            if (dateDiff !== 0) return dateDiff;
            return (b.timestamp || 0) - (a.timestamp || 0); // same date → latest first
        }

        // Paint the active sort arrow in the table header.
        function updateSortIndicators() {
            document.querySelectorAll('[data-sort]').forEach(th => {
                const arrow = th.querySelector('.sort-arrow');
                const active = th.dataset.sort === currentSort.key;
                th.classList.toggle('active-sort', active);
                if (arrow) arrow.textContent = active ? (currentSort.dir === 'asc' ? '↑' : '↓') : '⇅';
            });
        }

        // ── Mobile dd-mm-yyyy date overlays ─────────────────────────────
        const MOBILE_DATE_QUERY = window.matchMedia('(max-width: 639px)');

        // yyyy-mm-dd → dd-mm-yyyy (falls back to the raw string if unparseable).
        function formatDateDDMMYYYY(dateStr) {
            if (!dateStr) return '';
            const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
            return m ? m[3] + '-' + m[2] + '-' + m[1] : dateStr;
        }

        // On phones, hide each date input's native (often blank) value text and
        // paint an overlay span with the value as dd-mm-yyyy. On desktop this is
        // a no-op — native rendering already shows the value clearly.
        function applyDateValueOverlays() {
            const isMobile = MOBILE_DATE_QUERY.matches;
            ['tx-date', 'filter-from-date', 'filter-to-date', 'report-filter-from-date', 'report-filter-to-date'].forEach(id => {
                const input = document.getElementById(id);
                if (!input || !input.parentElement) return;
                if (!isMobile) {
                    input.classList.remove('lf-overlay-on');
                    const old = input.parentElement.querySelector('.lf-date-overlay');
                    if (old) old.remove();
                    return;
                }
                input.classList.add('lf-overlay-on');
                let overlay = input.parentElement.querySelector('.lf-date-overlay');
                if (!overlay) {
                    overlay = document.createElement('span');
                    overlay.className = 'lf-date-overlay';
                    input.parentElement.insertBefore(overlay, input.nextSibling);
                }
                const value = input.value;
                overlay.textContent = value ? formatDateDDMMYYYY(value) : 'dd-mm-yyyy';
                overlay.classList.toggle('lf-empty', !value);
            });
        }

        // Calculate next day formatted string
        function getNextDayFormatted(dateStr) {
            if (!dateStr) return 'Any Date';
            const date = new Date(dateStr);
            date.setDate(date.getDate() + 1);
            return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        }

        // Fresh profiles start with zero transactions — no built-in/demo
        // entries. (Migrated legacy single-ledger data still comes through
        // the `legacyTx` path in migrateLegacyData; this only feeds brand-new
        // installs where nothing exists yet.)
        function getSeedData() {
            return [];
        }

        // ==========================================================
        // PROFILE STORAGE LAYER
        // Each profile owns its own data blob (transactions, settings,
        // and its sync link — a tabName or legacy sheetId) under 'lf_data_<id>'.
        // ==========================================================

        const PROFILE_COLORS = ['#059669', '#2563eb', '#d97706', '#dc2626', '#7c3aed', '#0891b2'];

        function getProfiles() {
            try {
                const profiles = JSON.parse(
                    localStorage.getItem('lf_profiles') || '[]'
                );

                return Array.isArray(profiles)
                    ? profiles.map(profile => ({
                        ...profile,
                        archived: profile.archived === true,
                        archivedAt: profile.archivedAt || null,
                        profileOrder: Number.isFinite(Number(profile.profileOrder)) ? Number(profile.profileOrder) : Number.MAX_SAFE_INTEGER,
                        isMainProfile: profile.isMainProfile === true
                    }))
                    : [];
            } catch (e) {
                return [];
            }
        }

        function getActiveProfiles() {
            return getProfiles().filter(profile => profile.archived !== true).sort((a, b) => {
                const ao = Number.isFinite(Number(a.profileOrder)) ? Number(a.profileOrder) : Number.MAX_SAFE_INTEGER;
                const bo = Number.isFinite(Number(b.profileOrder)) ? Number(b.profileOrder) : Number.MAX_SAFE_INTEGER;
                return ao - bo || String(a.name || '').localeCompare(String(b.name || ''));
            });
        }

        function getMainProfileId() {
            const profiles = getProfiles().filter(profile => profile.archived !== true);
            return profiles.find(profile => profile.isMainProfile === true)?.id || profiles[0]?.id || '';
        }

        async function persistProfileManagerMetadata() {
            const profiles = getProfiles();
            const orderedActive = profiles.filter(profile => profile.archived !== true)
                .sort((a, b) => profileOrderValue(a) - profileOrderValue(b));
            const orderedArchived = profiles.filter(profile => profile.archived === true)
                .sort((a, b) => profileOrderValue(a) - profileOrderValue(b));
            const orderedAll = [...orderedActive, ...orderedArchived];
            const orderById = new Map(orderedAll.map((profile, index) => [profile.id, index]));
            profiles.forEach(profile => {
                if (orderById.has(profile.id)) profile.profileOrder = orderById.get(profile.id);
                profile.isMainProfile = profile.id === getMainProfileId();
                profile.updatedAt = Date.now();
                const blob = loadProfileData(profile.id);
                blob.cloudDirty = true;
                saveProfileData(profile.id, blob);
            });
            saveProfiles(profiles);
            renderProfileManager();
            // Only explicit profile-manager edits write metadata to Sheets. Normal startup sync remains read-first.
            if (typeof window.startupSync === 'function') {
                try { await window.startupSync(); }
                catch (error) { console.warn('Profile metadata sync will retry later:', error); }
            }
        }

        async function setMainProfile(profileId) {
            const profiles = getProfiles();
            if (!profiles.some(profile => profile.id === profileId && profile.archived !== true)) return;
            profiles.forEach(profile => { profile.isMainProfile = profile.id === profileId; });
            saveProfiles(profiles);
            await persistProfileManagerMetadata();
        }

        let profileDragId = null;
        let profilePointerTargetId = null;
        let profilePointerDragging = false;
        function profileOrderValue(profile) {
            const value = Number(profile.profileOrder);
            return Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
        }
        function handleProfileDragStart(event, profileId) {
            profileDragId = profileId;
            event.dataTransfer?.setData('text/plain', profileId);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        }
        function handleProfileDragOver(event) {
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
            const targetRow = event.currentTarget?.closest('[data-profile-id]');
            const sourceId = profileDragId || event.dataTransfer?.getData('text/plain');
            const sourceRow = sourceId ? document.querySelector(`[data-profile-id="${CSS.escape(sourceId)}"]`) : null;
            if (!targetRow || !sourceRow || targetRow === sourceRow || targetRow.parentElement !== sourceRow.parentElement) return;
            const source = getProfiles().find(profile => profile.id === sourceId);
            const target = getProfiles().find(profile => profile.id === targetRow.dataset.profileId);
            if (!source || !target || (source.archived === true) !== (target.archived === true)) return;
            const rect = targetRow.getBoundingClientRect();
            const insertAfter = event.clientY > rect.top + rect.height / 2;
            if (insertAfter ? sourceRow.nextElementSibling === targetRow : targetRow.nextElementSibling === sourceRow) return;
            animateProfileListMutation(targetRow.parentElement, () => {
                if (insertAfter) targetRow.after(sourceRow);
                else targetRow.parentElement.insertBefore(sourceRow, targetRow);
            });
        }
        async function handleProfileDrop(event, targetId) {
            event.preventDefault();
            const sourceId = profileDragId || event.dataTransfer?.getData('text/plain');
            profileDragId = null;
            if (!sourceId || sourceId === targetId) return;

            const profiles = getProfiles();
            const source = profiles.find(profile => profile.id === sourceId);
            const target = profiles.find(profile => profile.id === targetId);
            if (!source || !target || (source.archived === true) !== (target.archived === true)) return;

            const sourceRow = document.querySelector(`[data-profile-id="${CSS.escape(sourceId)}"]`);
            const orderedIds = sourceRow?.parentElement
                ? Array.from(sourceRow.parentElement.querySelectorAll(':scope > [data-profile-id]'), row => row.dataset.profileId)
                : [];
            const group = profiles.filter(profile => (profile.archived === true) === (source.archived === true));
            const orderMap = new Map(orderedIds.map((id, index) => [id, index]));
            group.sort((a, b) => (orderMap.get(a.id) ?? profileOrderValue(a)) - (orderMap.get(b.id) ?? profileOrderValue(b)));
            const otherGroup = profiles
                .filter(profile => (profile.archived === true) !== (source.archived === true))
                .sort((a, b) => profileOrderValue(a) - profileOrderValue(b));
            const ordered = source.archived === true ? [...otherGroup, ...group] : [...group, ...otherGroup];
            ordered.forEach((profile, index) => { profile.profileOrder = index; profile.updatedAt = Date.now(); });
            saveProfiles(profiles);
            await persistProfileManagerMetadata();
        }

        function animateProfileListMutation(container, mutate) {
            if (!container) { mutate(); return; }
            const before = new Map(Array.from(container.querySelectorAll('[data-profile-id]'), row => [row, row.getBoundingClientRect()]));
            mutate();
            for (const [row, previous] of before) {
                if (!row.isConnected) continue;
                const next = row.getBoundingClientRect();
                const dx = previous.left - next.left;
                const dy = previous.top - next.top;
                if (!dx && !dy) continue;
                row.style.transition = 'none';
                row.style.transform = `translate(${dx}px, ${dy}px)`;
                row.getBoundingClientRect();
                row.style.transition = 'transform 220ms cubic-bezier(.2,.8,.2,1), box-shadow 180ms ease, opacity 180ms ease';
                row.style.transform = '';
                row.addEventListener('transitionend', () => { row.style.transition = ''; }, { once: true });
            }
        }

        let profilePointerHandle = null;
        let profilePointerId = null;
        let profilePointerStartOrder = [];
        let profilePointerContainer = null;
        let profilePointerMoved = false;

        function beginProfilePointerDrag(event, profileId, handle) {
            if (event.button !== 0 || profilePointerDragging) return;
            event.preventDefault();
            const row = handle.closest('[data-profile-id]');
            if (!row || !row.parentElement) return;

            profileDragId = profileId;
            profilePointerId = event.pointerId;
            profilePointerTargetId = profileId;
            profilePointerDragging = true;
            profilePointerHandle = handle;
            profilePointerContainer = row.parentElement;
            profilePointerStartOrder = Array.from(
                profilePointerContainer.querySelectorAll(':scope > [data-profile-id]'),
                item => item.dataset.profileId
            );
            profilePointerMoved = false;

            try { handle.setPointerCapture(event.pointerId); } catch (_) {}
            row.classList.add('lf-profile-dragging');
            row.style.zIndex = '10';
            row.style.position = 'relative';
            row.style.pointerEvents = 'none';
            row.style.boxShadow = '0 14px 32px rgba(16,185,129,.28)';
            row.style.borderColor = 'rgba(16,185,129,.95)';
            handle.classList.add('cursor-grabbing');
            document.body.classList.add('lf-profile-reordering');
        }

        function moveProfilePointerDrag(event) {
            if (!profilePointerDragging || event.pointerId !== profilePointerId) return;
            event.preventDefault();

            const sourceRow = document.querySelector(`[data-profile-id="${CSS.escape(profileDragId || '')}"]`);
            const container = profilePointerContainer;
            if (!sourceRow || !container || !container.isConnected) return;

            const profiles = getProfiles();
            const source = profiles.find(profile => profile.id === profileDragId);
            if (!source) return;

            // Use geometry instead of elementFromPoint: it remains reliable when the
            // pointer is outside the first/last row and when mobile captures the pointer.
            const siblings = Array.from(
                container.querySelectorAll(':scope > [data-profile-id]')
            ).filter(row => row !== sourceRow);
            let insertBefore = null;
            for (const candidate of siblings) {
                const rect = candidate.getBoundingClientRect();
                if (event.clientY < rect.top + rect.height / 2) {
                    insertBefore = candidate;
                    break;
                }
            }

            const currentNext = sourceRow.nextElementSibling;
            if ((insertBefore && currentNext === insertBefore) || (!insertBefore && currentNext === null)) return;

            animateProfileListMutation(container, () => {
                container.insertBefore(sourceRow, insertBefore);
            });
            profilePointerMoved = true;
            profilePointerTargetId = sourceRow.nextElementSibling?.dataset.profileId || '__last__';
        }

        async function endProfilePointerDrag(event) {
            if (!profilePointerDragging || (event.pointerId !== undefined && event.pointerId !== profilePointerId)) return;
            event.preventDefault();

            const sourceId = profileDragId;
            const sourceRow = sourceId
                ? document.querySelector(`[data-profile-id="${CSS.escape(sourceId)}"]`)
                : null;
            const container = profilePointerContainer;
            const endOrder = container
                ? Array.from(container.querySelectorAll(':scope > [data-profile-id]'), row => row.dataset.profileId)
                : [];
            const wasMoved = profilePointerStartOrder.length === endOrder.length &&
                profilePointerStartOrder.some((id, index) => id !== endOrder[index]);
            const handle = profilePointerHandle;

            profilePointerDragging = false;
            profilePointerId = null;
            profilePointerTargetId = null;
            profilePointerHandle = null;
            profilePointerContainer = null;
            profilePointerStartOrder = [];
            profilePointerMoved = false;
            profileDragId = null;
            document.body.classList.remove('lf-profile-reordering');

            if (sourceRow) {
                sourceRow.classList.remove('lf-profile-dragging');
                sourceRow.style.zIndex = '';
                sourceRow.style.position = '';
                sourceRow.style.pointerEvents = '';
                sourceRow.style.transform = '';
                sourceRow.style.boxShadow = '';
                sourceRow.style.borderColor = '';
            }
            if (handle) handle.classList.remove('cursor-grabbing');
            document.querySelectorAll('[data-profile-id]').forEach(row => { row.style.zIndex = ''; });
            if (!wasMoved || !sourceRow) return;

            const profiles = getProfiles();
            const archived = profiles.find(profile => profile.id === sourceId)?.archived === true;
            const orderedIds = endOrder;
            const group = profiles.filter(profile => (profile.archived === true) === archived);
            const orderMap = new Map(orderedIds.map((id, index) => [id, index]));
            group.sort((a, b) => (orderMap.get(a.id) ?? profileOrderValue(a)) - (orderMap.get(b.id) ?? profileOrderValue(b)));
            const otherGroup = profiles
                .filter(profile => (profile.archived === true) !== archived)
                .sort((a, b) => profileOrderValue(a) - profileOrderValue(b));
            const ordered = archived ? [...otherGroup, ...group] : [...group, ...otherGroup];
            const now = Date.now();
            ordered.forEach((profile, index) => { profile.profileOrder = index; profile.updatedAt = now; });
            saveProfiles(ordered);
            await persistProfileManagerMetadata();
        }

        document.addEventListener('pointermove', moveProfilePointerDrag, { passive: false });
        document.addEventListener('pointerup', endProfilePointerDrag, { passive: false });
        document.addEventListener('pointercancel', endProfilePointerDrag, { passive: false });

        function getArchivedProfiles() {
            return getProfiles().filter(profile => profile.archived === true)
                .sort((a, b) => profileOrderValue(a) - profileOrderValue(b));
        }

        function isProfileArchived(profileId) {
            const profile = getProfiles().find(
                profile => profile.id === profileId
            );

            return !!(profile && profile.archived === true);
        }

        function saveProfiles(
            profiles
        ) {
            const normalized =
                profiles.map(
                    profile => ({
                        ...profile,
        
                        archived:
                            profile.archived ===
                            true,
        
                        archivedAt:
                            profile.archivedAt ||
                            null,
        
                        updatedAt:
                            Number(
                                profile.updatedAt ||
                                Date.now()
                            )
                    })
                );
        
            localStorage.setItem(
                'lf_profiles',
                JSON.stringify(
                    normalized
                )
            );
        }

        function getActiveProfile() {
            return getProfiles().find(p => p.id === state.activeProfileId) || null;
        }

        function profileStorageKey(id) { return 'lf_data_' + id; }

        function loadProfileData(id) {
            try { return JSON.parse(localStorage.getItem(profileStorageKey(id)) || '{}'); } catch (e) { return {}; }
        }

        function saveProfileData(id, data) {
            localStorage.setItem(profileStorageKey(id), JSON.stringify(data));
        }

        // ---- Master URL (one deployment powers every profile) ----
        function getMasterUrl() {
            return (localStorage.getItem('lf_master_url') || '').trim();
        }

        function setMasterUrl(url) {
            localStorage.setItem('lf_master_url', (url || '').trim());
        }

        // ---- Namespace id (per-browser or per-account) ----
        // The 8-char prefix that namespaces every tab in the master sheet
        // (<uid>__<profileName>). Public (anonymous) users each get a random
        // private code, so nobody else ever sees their data. When signed in
        // the namespace is the account's uid, so every device signed in to
        // the same account shares one workspace and syncs automatically — no
        // codes to copy. See the account helpers below.
        function getUserId() {
            let uid = localStorage.getItem('lf_uid') || '';
            if (!uid || !/^[A-Za-z0-9]{8}$/.test(uid)) {
                const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
                const bytes = crypto.getRandomValues(new Uint8Array(8));
                uid = Array.from(bytes, b => chars[b % chars.length]).join('');
                localStorage.setItem('lf_uid', uid);
            }
            return uid;
        }

        // ---- Account (login credentials) ----
        // Signing up / logging in with an email & password gives the user a
        // stable workspace uid shared by every device that signs in. Public
        // (anonymous) users have no account and keep their per-browser uid.
        function getAccount() {
            try {
                const acc = JSON.parse(localStorage.getItem('lf_account') || 'null');
                if (acc && acc.email && acc.uid && acc.token) return acc;
            } catch (e) {}
            return null;
        }

        function saveAccount(acc) {
            if (acc && acc.email && acc.uid && acc.token) {
                localStorage.setItem('lf_account', JSON.stringify({ email: acc.email, uid: acc.uid, token: acc.token }));
                localStorage.setItem('lf_uid', acc.uid); // the account uid becomes the namespace
            } else {
                localStorage.removeItem('lf_account');
            }
        }

        function isSignedIn() { return !!getAccount(); }

        // Query-string fragment appended to every sync request when signed in.
        // The backend verifies the token and scopes the request to the
        // account's own namespace. Empty for anonymous users.
        function authQuery() {
            const acc = getAccount();
            return acc ? `&email=${encodeURIComponent(acc.email)}&token=${encodeURIComponent(acc.token)}` : '';
        }

        // POST-body credentials for write requests when signed in.
        function authFields() {
            const acc = getAccount();
            return acc ? { email: acc.email, token: acc.token } : {};
        }

        // Does this device still point at any legacy (unprefixed) tab?
        function hasLegacyLinks() {
            const p = getProfiles();
            for (const prof of p) {
                const t = loadProfileData(prof.id).tabName || '';
                if (t && !/^[A-Za-z0-9]{8}__/.test(t)) return true;
            }
            if (state.tabName && !/^[A-Za-z0-9]{8}__/.test(state.tabName)) return true;
            return false;
        }

        // Before any discovery/adoption, make sure this device's tabs live
        // under its uid namespace. Devices that still hold links to legacy
        // unprefixed tabs claim them (migrate them into the namespace) so
        // their existing data keeps syncing under the new scheme.
        async function ensureUserWorkspace() {
            const uid = getUserId();
            if (!getMasterUrl()) return true;
            if (hasLegacyLinks()) {
                const legacy = [];
                for (const p of getProfiles()) {
                    const t = loadProfileData(p.id).tabName || '';
                    if (t && !/^[A-Za-z0-9]{8}__/.test(t)) legacy.push(t);
                }
                if (state.tabName && !/^[A-Za-z0-9]{8}__/.test(state.tabName)) legacy.push(state.tabName);
                if (legacy.length) {
                    try {
                        await fetch(`${getMasterUrl()}?action=claim&uid=${uid}&legacy=${encodeURIComponent(legacy.join(','))}${authQuery()}`);
                    } catch (err) { console.warn('Legacy tab claim failed:', err); }
                }
            }
            return true;
        }

        // Snapshot the active profile's slice of state into its data blob
        function saveState() {
            if (!state.activeProfileId) return;

            state.reconcileEnabled =
                normalizeBooleanSetting(
                    state.reconcileEnabled,
                    true
                );

            const existingProfileData =
                loadProfileData(
                    state.activeProfileId
                );

            // Build settings object with all feature settings
            const settings = {
                ...(existingProfileData.settings || {}),
                featureCategories: existingProfileData.settings?.featureCategories !== false,
                featureBudgets: existingProfileData.settings?.featureBudgets === true,
                featureRecurring: existingProfileData.settings?.featureRecurring === true,
                featureAttachments: existingProfileData.settings?.featureAttachments === true,
                featureGoals: existingProfileData.settings?.featureGoals === true,
                categoryAutoMode: state.categoryAutoMode,
                categories: state.categories
            };

            saveProfileData(
                state.activeProfileId,
                {
                    ...existingProfileData,

                    transactions:
                        state.transactions,

                    reconcileDate:
                        state.lastCheckedDate,

                    reconcileEnabled:
                        state.reconcileEnabled,

                    sheetId:
                        state.sheetId,

                    sheetUrl:
                        state.sheetUrl,

                    tabName:
                        state.tabName,

                    autoSync:
                        state.autoSync,

                    lastSyncTime:
                        state.lastSyncTime,

                    lastSyncTimestamp:
                        state.lastSyncTimestamp,

                    cloudDirty:
                        existingProfileData.cloudDirty ===
                        true,

                    importHistory: getImportHistory(state.activeProfileId),

                    categoryLearning: getCategoryLearning(state.activeProfileId),

                    settings: settings
                }
            );
        }

        // Load the active profile's data blob into state
        function loadActiveProfileIntoState() {
            const data = state.activeProfileId ? loadProfileData(state.activeProfileId) : {};
            const settings = data.settings || {};
            state.transactions = sanitizeTransactions(data.transactions || []);
            state.lastCheckedDate = normalizeReconcileDate(data.reconcileDate) || '';
            state.reconcileEnabled = normalizeBooleanSetting(
                data.reconcileEnabled,
                true
            );
            state.sheetId = data.sheetId || '';
            state.sheetUrl = data.sheetUrl || '';
            state.tabName = data.tabName || '';
            state.autoSync = data.autoSync !== false; // default true
            state.lastSyncTime = data.lastSyncTime || null;
            state.lastSyncTimestamp = data.lastSyncTimestamp || 0;
            state.syncPending = false;
            // Category state
            state.categories = settings.categories && Array.isArray(settings.categories) && settings.categories.length > 0
                ? settings.categories
                : DEFAULT_CATEGORIES.map(c => ({ ...c }));
            state.categoryAutoMode = settings.categoryAutoMode || 'manual';
            populateSyncSettingsUI();
            initCategories();
        }

        // One-time migration: turn any existing single-ledger data into a
        // default 'Personal' profile, then drop the legacy keys.
        function migrateLegacyData() {
            /*
             * Do nothing when the profile system has already been initialized.
             */
            if (localStorage.getItem('lf_profiles')) {
                return false;
            }
        
            /*
             * IMPORTANT:
             *
             * A completely new device must NOT automatically create a Personal
             * profile. The device may already have profiles stored in Google Sheets,
             * and startup cloud discovery must happen before creating a new profile.
             *
             * Only migrate when genuine legacy LedgerFlow data exists.
             */
            const legacyTx =
                localStorage.getItem(
                    'accounting_transactions'
                );
        
            const legacyReconcileDate =
                localStorage.getItem(
                    'accounting_reconcile_date'
                );
        
            const legacyAutoSync =
                localStorage.getItem(
                    'accounting_auto_sync'
                );
        
            const legacyLastSync =
                localStorage.getItem(
                    'accounting_last_sync'
                );
        
            const legacyLastSyncTimestamp =
                localStorage.getItem(
                    'accounting_last_sync_timestamp'
                );
        
            const hasLegacyData =
                legacyTx !== null ||
                legacyReconcileDate !== null ||
                legacyAutoSync !== null ||
                legacyLastSync !== null ||
                legacyLastSyncTimestamp !== null;
        
            /*
             * Fresh device:
             *
             * Do not create Personal yet. Cloud startup synchronization will first
             * discover and adopt the profiles already stored in Google Sheets.
             */
            if (!hasLegacyData) {
                return false;
            }
        
            let transactions = [];
        
            if (legacyTx) {
                try {
                    transactions =
                        JSON.parse(
                            legacyTx
                        );
                } catch (error) {
                    console.warn(
                        'Could not parse legacy transactions:',
                        error
                    );
        
                    transactions = [];
                }
            }
        
            const defaultProfile = {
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
        
            const data = {
                transactions:
                    Array.isArray(
                        transactions
                    )
                        ? transactions
                        : [],
        
                reconcileDate:
                    legacyReconcileDate ||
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
                    legacyAutoSync !==
                    'false',
        
                lastSyncTime:
                    legacyLastSync ||
                    null,
        
                lastSyncTimestamp:
                    parseInt(
                        legacyLastSyncTimestamp ||
                        '0',
                        10
                    )
            };
        
            saveProfiles(
                [
                    defaultProfile
                ]
            );
        
            saveProfileData(
                defaultProfile.id,
                data
            );
        
            localStorage.setItem(
                'lf_active_profile',
                defaultProfile.id
            );
        
            [
                'accounting_transactions',
                'accounting_reconcile_date',
                'accounting_auto_sync',
                'accounting_last_sync',
                'accounting_last_sync_timestamp'
            ].forEach(
                key =>
                    localStorage.removeItem(
                        key
                    )
            );
        
            return true;
        }

        // Keep the settings form fields in sync with the active profile
        function populateSyncSettingsUI() {
            const masterUrlInput = document.getElementById('master-url-input');
            if (masterUrlInput) masterUrlInput.value = getMasterUrl();
            const autoSyncCheck = document.getElementById('auto-sync-check');
            if (autoSyncCheck) autoSyncCheck.checked = state.autoSync;
            populateAccountUI();
            renderProfileSwitcher();
            renderOptionalFeatures();
            lfRefreshFeaturePanels();
        }

        // Render optional features toggles in Settings
        function renderOptionalFeatures() {
            const container = document.getElementById('optional-features-list');
            if (!container) return;

            const blob = loadProfileData(state.activeProfileId);
            const settings = blob.settings || {};

            const features = [
                { key: 'featureCategories', label: 'Categories', desc: 'Organise transactions with categories. Enables auto-categorisation.' },
                { key: 'featureBudgets', label: 'Budgets', desc: 'Track monthly budget limits against transaction spending.' },
                { key: 'featureRecurring', label: 'Recurring Transactions', desc: 'Set up recurring transaction templates and review due items.' },
                { key: 'featureAttachments', label: 'Attachments & Notes', desc: 'Add notes to transactions. File attachments are not yet supported.' },
                { key: 'featureGoals', label: 'Savings Goals', desc: 'Track savings targets and saved amounts.' }
            ];

            container.innerHTML = features.map(f => {
                const enabled = f.key==='featureCategories' ? settings[f.key] !== false : settings[f.key] === true;
                return `
                    <div class="flex items-center justify-between gap-4 p-4 rounded-xl border border-slate-100 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/50 transition-colors">
                        <div class="min-w-0">
                            <h4 class="font-semibold text-slate-900 dark:text-white">${f.label}</h4>
                            <p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">${f.desc}</p>
                        </div>
                        <button type="button" role="switch" data-feature-key="${f.key}" aria-checked="${enabled}"
                            onclick="toggleOptionalFeature('${f.key}')"
                            class="lf-toggle-switch shrink-0 w-12 h-7 rounded-full relative transition-colors ${enabled ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-600'}"
                            aria-label="${enabled ? 'Disable' : 'Enable'} ${f.label}">
                            <span class="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-5' : ''}"></span>
                        </button>
                    </div>
                `;
            }).join('');
        }

        function toggleOptionalFeature(key) {
            const blob = loadProfileData(state.activeProfileId);
            if (!blob.settings) blob.settings = {};

            const currentlyEnabled = key==='featureCategories' ? blob.settings[key] !== false : blob.settings[key] === true;
            blob.settings[key] = !currentlyEnabled;

            // If enabling categories, initialize default categories
            if (key === 'featureCategories' && !currentlyEnabled) {
                blob.settings.categories = Array.isArray(blob.settings.categories) ? blob.settings.categories : DEFAULT_CATEGORIES.map(c => ({ ...c }));
                blob.settings.categoryAutoMode = 'manual';
            }

            saveProfileData(state.activeProfileId, blob);
            markProfileDirty(state.activeProfileId);
            const toggle=document.querySelector('#optional-features-list [data-feature-key="'+key+'"]');
            if(toggle){toggle.setAttribute('aria-checked',String(!currentlyEnabled));toggle.classList.toggle('bg-emerald-600',!currentlyEnabled);toggle.classList.toggle('bg-slate-600',currentlyEnabled);}
            // Reload state and UI
            renderOptionalFeatures();
            lfApplyCategoryVisibility();
            renderApp();
            lfRefreshFeaturePanels();
            initCategories();
        }

        // Lightweight, offline feature workspaces. Saved per profile without external AI.
        function lfFeatureData(){const b=loadProfileData(state.activeProfileId);return b;}
        function lfFeatureEntries(field){const b=lfFeatureData();return Array.isArray(b['lf_'+field])?b['lf_'+field]:[];}
        function lfFeatureMoney(n){return '₹'+Number(n||0).toLocaleString('en-IN',{maximumFractionDigits:2});}
        function lfFeatureSpent(category){const now=new Date();return state.transactions.filter(t=>{const d=new Date(t.date);return d.getFullYear()===now.getFullYear()&&d.getMonth()===now.getMonth()&&(!category||t.category===category)&&(t.type==='out'||t.type==='expense'||t.type==='payment'||Number(t.amount)<0);}).reduce((sum,t)=>sum+Math.abs(Number(t.amount)||0),0);}
        function lfRefreshFeaturePanels(){
            const container=document.getElementById('lf-feature-workspaces');if(!container)return;
            const b=lfFeatureData(),st=b.settings||{};
            const feature=[['featureBudgets','Budgets','budget'],['featureRecurring','Recurring Transactions','recurring'],['featureAttachments','Transaction Notes','notes'],['featureGoals','Savings Goals','goals']];
            const enabledFeatures=feature.filter(f=>st[f[0]]===true);
            document.getElementById('lf-feature-empty')?.classList.toggle('hidden',enabledFeatures.length>0);
            container.innerHTML=enabledFeatures.map(([key,title,field])=>{
                const entries=lfFeatureEntries(field);
                const form=field==='budget'?`<select id="lf-feature-category" class="lf-feature-control"><option value="">Overall spending</option>${state.categories.map(c=>`<option value="${escapeHTML(c.name)}">${escapeHTML(c.name)}</option>`).join('')}</select><input id="lf-feature-input-budget" class="lf-feature-control" type="number" min="1" step="0.01" placeholder="Monthly limit ₹">`:field==='recurring'?`<input id="lf-feature-name" class="lf-feature-control" placeholder="Description"><input id="lf-feature-input-recurring" class="lf-feature-control" type="number" min="0.01" step="0.01" placeholder="Amount ₹"><select id="lf-feature-frequency" class="lf-feature-control"><option value="monthly">Monthly</option><option value="weekly">Weekly</option></select><input id="lf-feature-next" class="lf-feature-control" type="date">`:field==='notes'?`<select id="lf-feature-tx" class="lf-feature-control"><option value="">Select transaction</option>${state.transactions.map(t=>`<option value="${escapeHTML(String(t.id))}">${escapeHTML(t.description||'Transaction')} · ${lfFeatureMoney(t.amount)}</option>`).join('')}</select><input id="lf-feature-input-notes" class="lf-feature-control" placeholder="Transaction note">`:`<input id="lf-feature-name" class="lf-feature-control" placeholder="Goal name"><input id="lf-feature-input-goals" class="lf-feature-control" type="number" min="1" step="0.01" placeholder="Target ₹"><input id="lf-feature-saved" class="lf-feature-control" type="number" min="0" step="0.01" placeholder="Already saved ₹">`;
                const rows=entries.map((raw,i)=>{const e=typeof raw==='object'&&raw!==null?raw:{name:String(raw),amount:Number(raw)||0};let details='';if(field==='budget'){const spent=lfFeatureSpent(e.category);const pct=e.amount?Math.min(100,spent/e.amount*100):0;details=`<div class="lf-feature-small">${lfFeatureMoney(spent)} / ${lfFeatureMoney(e.amount)} spent this month · ${Math.round(pct)}%</div><progress value="${pct}" max="100" style="width:100%"></progress>`;}else if(field==='goals'){details=`<div class="lf-feature-small">${lfFeatureMoney(e.saved)} of ${lfFeatureMoney(e.amount)} · ${Math.round(100*(e.saved||0)/(e.amount||1))}%</div><progress value="${Math.min(100,100*(e.saved||0)/(e.amount||1))}" max="100" style="width:100%"></progress><button type="button" onclick="lfContributeGoal(${i})">Add savings</button>`;}else if(field==='recurring'){details=`<div class="lf-feature-small">${lfFeatureMoney(e.amount)} · ${escapeHTML(e.frequency||'monthly')} · Next ${escapeHTML(e.next||'date not set')}</div><button type="button" onclick="lfPostRecurring(${i})">Record transaction</button>`;}else if(field==='notes'){const tx=state.transactions.find(t=>String(t.id)===String(e.tx));details=`<div class="lf-feature-small">${escapeHTML(tx?.description||'Transaction unavailable')}</div>`;}return `<div class="lf-feature-entry"><div><strong>${escapeHTML(e.name||e.category||'Overall budget')}</strong>${details}</div><button type="button" onclick="lfDeleteFeatureItem('${field}',${i})">Delete</button></div>`;}).join('');
                return `<section class="lf-feature-workspace lf-card p-5 rounded-2xl border border-slate-700"><h3 class="font-bold text-lg mb-3">${title}</h3><div class="lf-feature-form">${form}<button type="button" class="lf-feature-add" onclick="lfAddFeatureItem('${field}')">Add</button></div><div class="mt-3">${rows||'<p class="lf-feature-small">No entries yet.</p>'}</div></section>`;
            }).join('');
        }
        function lfAddFeatureItem(field){
            const val=document.getElementById('lf-feature-input-'+field)?.value?.trim();if(!val)return;
            const name=document.getElementById('lf-feature-name')?.value?.trim();const b=lfFeatureData(),k='lf_'+field;
            b[k]=Array.isArray(b[k])?b[k]:[];
            let e;
            if(field==='budget')e={name:'Monthly budget',category:document.getElementById('lf-feature-category')?.value||'',amount:Number(val)};
            if(field==='recurring')e={name:name||'Recurring payment',amount:Number(val),frequency:document.getElementById('lf-feature-frequency')?.value||'monthly',next:document.getElementById('lf-feature-next')?.value||''};
            if(field==='notes'){const tx=document.getElementById('lf-feature-tx')?.value;if(!tx){alert('Select a transaction first');return;}e={name:val,tx};}
            if(field==='goals')e={name:name||'Savings goal',amount:Number(val),saved:Number(document.getElementById('lf-feature-saved')?.value)||0};
            if(field!=='notes'&&(!Number.isFinite(e.amount)||e.amount<=0)){alert('Enter a valid positive amount');return;}
            b[k].push(e);saveProfileData(state.activeProfileId,b);markProfileDirty(state.activeProfileId);lfRefreshFeaturePanels();
        }
        function lfDeleteFeatureItem(field,index){const b=lfFeatureData(),k='lf_'+field;if(!Array.isArray(b[k]))return;b[k].splice(index,1);saveProfileData(state.activeProfileId,b);markProfileDirty(state.activeProfileId);lfRefreshFeaturePanels();}
        function lfContributeGoal(i){const amount=Number(prompt('Amount to add to savings ₹'));if(!Number.isFinite(amount)||amount<=0)return;const b=lfFeatureData();const e=b.lf_goals?.[i];if(!e)return;e.saved=(Number(e.saved)||0)+amount;saveProfileData(state.activeProfileId,b);markProfileDirty(state.activeProfileId);lfRefreshFeaturePanels();}
        function lfPostRecurring(i){const e=lfFeatureEntries('recurring')[i];if(!e)return;const desc=document.getElementById('tx-description');const amount=document.getElementById('tx-amount');if(desc)desc.value=e.name;if(amount)amount.value=e.amount;document.getElementById('tx-description')?.scrollIntoView({behavior:'smooth',block:'center'});alert('Recurring template copied to the transaction form. Review and save the transaction.');}
        // Background sync timer removed — sync only happens on local changes
        // (autoUpload via scheduleUpload) or manual sync (triggerImmediateSync).

        // ---- Header profile switcher ----

        function renderProfileSwitcher() {
            const active = getActiveProfile();
            const avatarEl = document.getElementById('profile-avatar');
            const nameEl = document.getElementById('profile-name');
            if (avatarEl) {
                avatarEl.textContent = (active && active.name ? active.name.charAt(0) : 'P').toUpperCase();
                avatarEl.style.background = active ? PROFILE_COLORS[active.color % PROFILE_COLORS.length] : '#64748b';
            }
            if (nameEl) nameEl.textContent = active ? active.name : 'Profile';
            const mobileAvatar = document.getElementById('mobile-profile-avatar');
            const mobileName = document.getElementById('mobile-profile-name');
            if (mobileAvatar) {
                mobileAvatar.textContent = (active && active.name ? active.name.charAt(0) : 'P').toUpperCase();
                mobileAvatar.style.background = active ? PROFILE_COLORS[active.color % PROFILE_COLORS.length] : '#64748b';
            }
            if (mobileName) mobileName.textContent = active ? active.name : 'Profile';

            populateProfileList(document.getElementById('profile-menu-list'));
            populateProfileList(document.getElementById('mobile-profile-popover-list'));
            populateProfileList(document.getElementById('mobile-profile-direct-list'));
            const mobileMenuProfile = getActiveProfile();
            const mobileMenuName = document.getElementById('mobile-menu-profile-name');
            const mobileMenuAvatar = document.getElementById('mobile-menu-profile-avatar');
            if (mobileMenuProfile && mobileMenuName && mobileMenuAvatar) {
                mobileMenuName.textContent = mobileMenuProfile.name || 'Personal';
                mobileMenuAvatar.textContent = (mobileMenuProfile.name || 'P').trim().charAt(0).toUpperCase();
                mobileMenuAvatar.style.background = mobileMenuProfile.color || '#059669';
            }
        }

        // Net balance across a profile's full transaction history (all-time,
        // matches the dashboard's "All Time" card): received minus paid.
        function profileNetBalance(blob) {
            let balance = 0;
            const txs = Array.isArray(blob.transactions) ? blob.transactions : [];
            for (const tx of txs) {
                balance += tx.type === 'Receive' ? Number(tx.amount || 0) : -Number(tx.amount || 0);
            }
            return balance;
        }

        // Compact signed amount for the switcher rows: "+₹1,234.00" / "-₹1,234.00",
        // plain "₹0.00" when the profile has no balance.
        function formatNetBalance(amount) {
            const abs = Math.abs(amount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            if (amount === 0) return state.currency + abs;
            return (amount > 0 ? '+' : '-') + state.currency + abs;
        }

        // Shared builder for both the desktop dropdown and the mobile menu
        function populateProfileList(list) {
            if (!list) return;

            list.innerHTML = '';

            getActiveProfiles().forEach(p => {
                const isActive = p.id === state.activeProfileId;
                const bal = profileNetBalance(
                    loadProfileData(p.id)
                );

                const btn = document.createElement('button');

                btn.type = 'button';

                btn.onclick = () => {
                    closeProfileMenu();
                    closeMobileMenu();
                    closeMobileProfileMenu();
                    switchProfile(p.id);
                };

                btn.className =
                    "w-full flex items-center gap-2.5 px-3 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors" +
                    (
                        isActive
                            ? " bg-emerald-50/60 dark:bg-emerald-950/30"
                            : ""
                    );

                const avatar = document.createElement('span');

                avatar.className =
                    "w-6 h-6 rounded-full text-white flex items-center justify-center text-[10px] font-bold flex-shrink-0";

                avatar.style.background =
                    PROFILE_COLORS[
                        p.color % PROFILE_COLORS.length
                    ];

                avatar.textContent =
                    (p.name || '?').charAt(0).toUpperCase();

                const label = document.createElement('span');

                label.className =
                    "text-xs font-semibold text-slate-700 dark:text-slate-200 truncate flex-1";

                label.textContent = p.name;

                const balance = document.createElement('span');

                balance.className =
                    "text-[10px] font-bold whitespace-nowrap flex-shrink-0 " +
                    (
                        bal > 0
                            ? "text-emerald-600 dark:text-emerald-400"
                            : (
                                bal < 0
                                    ? "text-rose-600 dark:text-rose-400"
                                    : "text-slate-400 dark:text-slate-500"
                            )
                    );

                balance.textContent =
                    formatNetBalance(bal);

                const badge = document.createElement('span');

                badge.className =
                    "text-[10px] font-bold " +
                    (
                        isActive
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-slate-400"
                    );

                badge.textContent =
                    isActive ? '●' : '';

                btn.appendChild(avatar);
                btn.appendChild(label);
                btn.appendChild(balance);
                btn.appendChild(badge);

                list.appendChild(btn);
            });
        }

        // Desktop profile switcher is a true floating popover. Keeping it fixed
        // prevents the header/tab bar from growing when the profile list opens.
        function positionProfileMenu() {
            const btn = document.getElementById('profile-menu-btn');
            const menu = document.getElementById('profile-menu');
            if (!btn || !menu) return;
            // Keep the desktop popover out of the header DOM so it can never expand the tab/header bar.
            if (menu.parentElement !== document.body) document.body.appendChild(menu);
            menu.style.position = 'fixed';
            menu.style.zIndex = '999';
            const rect = btn.getBoundingClientRect();
            const gap = 10;
            const width = Math.min(224, window.innerWidth - 16);
            const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
            menu.style.width = width + 'px';
            menu.style.left = left + 'px';
            menu.style.top = Math.min(window.innerHeight - 16, rect.bottom + gap) + 'px';
        }

        function toggleProfileMenu(event) {
            if (event) { event.preventDefault(); event.stopPropagation(); }
            const menu = document.getElementById('profile-menu');
            if (!menu) return;
            const opening = menu.classList.contains('hidden');
            closeMobileMenu();
            closeMobileProfileMenu();
            if (opening) {
                menu.classList.remove('hidden');
                positionProfileMenu();
            } else {
                menu.classList.add('hidden');
            }
        }

        function closeProfileMenu() {
            const menu = document.getElementById('profile-menu');
            if (menu) menu.classList.add('hidden');
        }

        function openMobileProfileFromMenu(event) {
            if (event) { event.preventDefault(); event.stopPropagation(); }
            closeMobileMenu();
            const menu = document.getElementById('mobile-profile-menu');
            const anchor = document.getElementById('hamburger-btn');
            if (!menu) return;
            menu.classList.remove('hidden');
            menu.style.position = 'fixed';
            menu.style.zIndex = '999';
            if (anchor) {
                const rect = anchor.getBoundingClientRect();
                const width = Math.min(320, window.innerWidth - 16);
                menu.style.width = width + 'px';
                menu.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width)) + 'px';
                menu.style.top = Math.min(window.innerHeight - 16, rect.bottom + 10) + 'px';
            }
        }

        function positionMobileProfileMenu() {
            const btn = document.getElementById('mobile-profile-menu-btn');
            const menu = document.getElementById('mobile-profile-menu');
            if (!btn || !menu) return;
            const rect = btn.getBoundingClientRect();
            const width = Math.min(320, window.innerWidth - 16);
            const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
            menu.style.width = width + 'px';
            menu.style.left = left + 'px';
            menu.style.top = Math.min(window.innerHeight - 24, rect.bottom + 10) + 'px';
        }

        function toggleMobileProfileMenu(event) {
            openMobileProfileFromMenu(event);
        }

        function closeMobileProfileMenu() {
            const menu = document.getElementById('mobile-profile-menu');
            if (menu) menu.classList.add('hidden');
        }

        // Mobile hamburger menu
        function toggleMobileMenu(event) {
            event.stopPropagation();
            const menu = document.getElementById('mobile-menu');
            if (!menu) return;
            menu.classList.toggle('open');
            closeProfileMenu();
            closeMobileProfileMenu();
        }

        function closeMobileMenu() {
            const menu = document.getElementById('mobile-menu');
            if (menu) menu.classList.remove('open');
        }

        function switchProfile(id) {
            if (id === state.activeProfileId) {
                closeProfileMenu();
                return;
            }

            const target =
                getProfiles().find(
                    p => p.id === id
                );

            if (
                !target ||
                target.archived === true
            ) {
                return;
            }

            saveState();
            state.activeProfileId = id;
            localStorage.setItem('lf_active_profile', id);
            loadActiveProfileIntoState();

            // Reset per-view filters for the freshly-loaded profile
            const now = new Date();
            state.selectedMonth = String(now.getMonth());
            state.selectedYear = String(now.getFullYear());
            state.yearUserSelected = false;
            state.typeFilter = 'all';
            state.searchQuery = '';
            state.showUncheckedOnly = false;
            state.filterFromDate = '';
            state.filterToDate = '';

            const searchInput = document.getElementById('search-tx');
            if (searchInput) searchInput.value = '';
            const clearBtn = document.getElementById('search-clear-btn');
            if (clearBtn) clearBtn.classList.add('hidden');
            const reconcileInput = document.getElementById('reconcile-date');
            if (reconcileInput) reconcileInput.value = state.lastCheckedDate;
            updateReconcileUI();

            buildCalendarSelectors();
            renderProfileManager();
            renderApp();
            switchTab('dashboard');
            showModal('success', 'Profile Switched', 'Now viewing "' + target.name + '".');
        }

        function scrollToProfileManager() {
            const el = document.getElementById('profile-manager');
            if (!el) return;

            const content = document.getElementById('profile-manager-content');
            if (content && content.classList.contains('profile-manager-collapsed')) {
                content.classList.remove('profile-manager-collapsed');
                const toggle = document.getElementById('profile-manager-toggle');
                if (toggle) toggle.setAttribute('aria-expanded', 'true');
                const chevron = document.getElementById('profile-manager-chevron');
                if (chevron) chevron.style.transform = 'rotate(180deg)';
            }

            renderProfileManager();

            requestAnimationFrame(() => {
                const top = el.getBoundingClientRect().top + window.scrollY - 12;
                window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
            });
        }

        function openProfileManagerInSettings() {
            const wasAlreadyOnSettings = currentTab === 'settings';
            switchTab('settings');

            // On phones the tab transition lasts 300ms. Scrolling before the
            // incoming Settings panel has finished entering measures the wrong layout.
            const delay = wasAlreadyOnSettings ? 40 : (window.innerWidth < 768 ? 360 : 60);
            window.setTimeout(scrollToProfileManager, delay);
        }

        function toggleWebhookCode() {
            const container = document.getElementById("webhook-container");
            const button = document.getElementById("toggle-webhook-btn");

            if (container.classList.contains("hidden")) {
                container.classList.remove("hidden");
                button.textContent = "Hide Code";
            } else {
                container.classList.add("hidden");
                button.textContent = "Show Code";
            }
        }

                // Toggle dark mode for the current session only.
        // Theme is never persisted or synchronized with Google Sheets.
        function toggleDarkMode() {
            const root = document.documentElement;
            const isDark = root.classList.toggle('dark');
            try { localStorage.setItem('lf_theme', isDark ? 'dark' : 'light'); } catch (_) {}
            root.style.backgroundColor = isDark ? '#0b1220' : '#eef7f5';
            root.style.colorScheme = isDark ? 'dark' : 'light';
            const themeMeta = document.querySelector('meta[name=\"theme-color\"]');
            if (themeMeta) themeMeta.setAttribute('content', isDark ? '#0b1220' : '#eef7f5');

            const preservedScrollX = window.scrollX;
            const preservedScrollY = window.scrollY;

            renderApp();

            requestAnimationFrame(() => {
                window.scrollTo({
                    left: preservedScrollX,
                    top: preservedScrollY,
                    behavior: 'auto'
                });
            });

            // Spin the theme icon once on every flip.
            const tbtn = document.getElementById('theme-toggle-btn');
            if (tbtn) {
                tbtn.classList.remove('lf-spin');
                void tbtn.offsetWidth;
                tbtn.classList.add('lf-spin');
            }
        }

        function handleYearChange(value) {
            state.selectedYear = String(value ?? '');
            state.yearUserSelected = true;
            renderApp();
        }

        function handleReportMonthChange(value) {
            reportMonth = String(value ?? '');
            reportYearUserSelected = false;
            if (reportMonth === 'all') reportYear = '';
            reportFilterMode = 'month';
            syncReportFilterUI();
            renderReportsAnalytics();
        }

        function handleReportYearChange(value) {
            reportYear = String(value ?? '');
            reportYearUserSelected = true;
            reportFilterMode = 'month';
            syncReportFilterUI();
            renderReportsAnalytics();
        }

        function handleReportFromDateChange(value) {
            reportFromDate = String(value ?? '').trim();
            reportFilterMode = 'range';
            syncReportFilterUI();
            renderReportsAnalytics();
        }

        function handleReportToDateChange(value) {
            reportToDate = String(value ?? '').trim();
            reportFilterMode = 'range';
            syncReportFilterUI();
            renderReportsAnalytics();
        }

        function syncReportFilterUI() {
            const monthYear = document.getElementById('report-month-year-filter');
            const range = document.getElementById('report-date-range-filter');
            const label = document.getElementById('report-filter-mode-text');
            const month = document.getElementById('report-filter-month');
            const year = document.getElementById('report-filter-year');
            const from = document.getElementById('report-filter-from-date');
            const to = document.getElementById('report-filter-to-date');
            const isRange = reportFilterMode === 'range';
            monthYear?.classList.toggle('hidden', isRange);
            range?.classList.toggle('hidden', !isRange);
            if (label) label.textContent = isRange ? 'Month View' : 'Date Range';
            if (month && month.value !== reportMonth) month.value = reportMonth;
            if (year && year.value !== reportYear) year.value = reportYear;
            if (from && from.value !== reportFromDate) from.value = reportFromDate;
            if (to && to.value !== reportToDate) to.value = reportToDate;
            window.refreshLedgerFlowPeriodSelects?.();
        }

        // Build dynamic calendar selectors with "All Years" option
        function buildCalendarSelectors() {
            const currentYear = new Date().getFullYear();
            const transactionYears = state.transactions
                .map(tx => new Date(tx.date).getFullYear())
                .filter(Number.isFinite);
            const earliestYear = transactionYears.length
                ? Math.min(...transactionYears)
                : currentYear;
            // Always show the current year first, followed by every previous
            // calendar year down to the earliest year represented in the ledger.
            // This keeps years available even when there are no transactions in
            // those years yet, while avoiding irrelevant future years.
            const firstYear = Math.min(currentYear, 2000);
            const years = [];
            for (let year = currentYear; year >= firstYear; year--) years.push(year);

            // Dashboard year selector
            const yearSelector = document.getElementById('filter-year');
            if (yearSelector) {
                yearSelector.innerHTML = '';
                const allOpt = document.createElement('option');
                allOpt.value = '';
                allOpt.innerText = 'All Years';
                yearSelector.appendChild(allOpt);
                years.forEach(year => {
                    const opt = document.createElement('option');
                    opt.value = year;
                    opt.innerText = year;
                    yearSelector.appendChild(opt);
                });
            }

            // Reports year selector
            const reportYearSelector = document.getElementById('report-filter-year');
            if (reportYearSelector) {
                reportYearSelector.innerHTML = '';
                const allOpt = document.createElement('option');
                allOpt.value = '';
                allOpt.innerText = 'All Years';
                reportYearSelector.appendChild(allOpt);
                years.forEach(year => {
                    const opt = document.createElement('option');
                    opt.value = year;
                    opt.innerText = year;
                    reportYearSelector.appendChild(opt);
                });
            }

            // The default is always the actual current calendar year. A previous
            // year is used only after the user explicitly selects it. This avoids
            // stale 2025/previous-session values becoming the default next year.
            const now = new Date();
            const currentYearValue = String(now.getFullYear());
            const availableYears = new Set(years.map(String));

            if (!state.yearUserSelected && state.selectedMonth !== 'all') {
                state.selectedYear = currentYearValue;
                state.yearUserSelected = false;
            } else if (state.selectedYear !== '' && !availableYears.has(String(state.selectedYear)) && state.selectedMonth !== 'all') {
                state.selectedYear = currentYearValue;
                state.yearUserSelected = false;
            }
            if (reportMonth === '') reportMonth = String(now.getMonth());
            if (reportMonth === 'all') {
                reportYear = '';
                reportYearUserSelected = true;
            } else if (!reportYearUserSelected || (reportYear !== '' && !availableYears.has(String(reportYear)))) {
                reportYear = currentYearValue;
                reportYearUserSelected = false;
            }

            const filterMonth = document.getElementById('filter-month');
            if (filterMonth) filterMonth.value = state.selectedMonth;
            if (yearSelector) yearSelector.value = state.selectedYear;

            // Keep the default type filter visually selected from the first render.
            ['all', 'receive', 'payment'].forEach(t => {
                const btn = document.getElementById('filter-type-' + t);
                if (!btn) return;
                const isActive = state.typeFilter.toLowerCase() === t;
                btn.classList.toggle('active-pill', isActive);
                btn.setAttribute('aria-pressed', String(isActive));
            });

            syncReportFilterUI();

        }

        // Reports are the only screen that needs Chart.js. Deferring this dependency
        // avoids downloading/parsing it on dashboard-only sessions while retaining a
        // graceful text/KPI-only fallback if the CDN is unavailable.
        let chartJsLoadPromise = null;
        function ensureChartJs() {
            if (typeof window.Chart !== 'undefined') return Promise.resolve(true);
            if (chartJsLoadPromise) return chartJsLoadPromise;
            chartJsLoadPromise = new Promise(resolve => {
                const script = document.createElement('script');
                script.src = 'https://cdn.jsdelivr.net/npm/chart.js';
                script.crossOrigin = 'anonymous';
                script.async = true;
                script.onload = () => resolve(typeof window.Chart !== 'undefined');
                script.onerror = () => resolve(false);
                document.head.appendChild(script);
            });
            return chartJsLoadPromise;
        }

        // Switch application panels with a directional mobile slide transition.
        let currentTab = 'dashboard';
        let tabTransitionInProgress = false;

        function switchTab(tabId, direction = null) {
            const validTabs = ['dashboard', 'reports', 'features', 'settings'];
            if (!validTabs.includes(tabId)) tabId = 'dashboard';

            const previousTab = currentTab;
            if (previousTab === tabId) return;

            const previousIndex = validTabs.indexOf(previousTab);
            const nextIndex = validTabs.indexOf(tabId);
            const resolvedDirection = direction || (nextIndex > previousIndex ? 'left' : 'right');
            const useMobileAnimation = window.innerWidth < 768 && previousIndex !== -1;

            const previousPanel = document.getElementById('panel-' + previousTab);
            const nextPanel = document.getElementById('panel-' + tabId);

            currentTab = tabId;

            validTabs.forEach(t => {
                const panel = document.getElementById('panel-' + t);
                const tabBtn = document.getElementById('tab-' + t);
                if (panel && (!useMobileAnimation || (t !== previousTab && t !== tabId))) panel.classList.toggle('hidden', t !== tabId);
                if (tabBtn) {
                    tabBtn.className = t === tabId
                        ? "border-b-2 border-transparent text-emerald-600 dark:text-emerald-400 py-4 px-1 text-sm font-semibold flex items-center space-x-2 transition-all lf-tab-active"
                        : "border-b-2 border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300 py-4 px-1 text-sm font-semibold flex items-center space-x-2 transition-all";
                }
            });

            if (useMobileAnimation && previousPanel && nextPanel) {
                tabTransitionInProgress = true;
                const outClass = resolvedDirection === 'left' ? 'lf-slide-out-left' : 'lf-slide-out-right';
                const inClass = resolvedDirection === 'left' ? 'lf-slide-in-right' : 'lf-slide-in-left';

                previousPanel.classList.remove('hidden', 'lf-slide-out-left', 'lf-slide-out-right', 'lf-slide-in-left', 'lf-slide-in-right');
                nextPanel.classList.remove('hidden', 'lf-slide-out-left', 'lf-slide-out-right', 'lf-slide-in-left', 'lf-slide-in-right');
                previousPanel.classList.add(outClass);
                nextPanel.classList.add(inClass);

                window.setTimeout(() => {
                    previousPanel.classList.remove(outClass);
                    previousPanel.classList.add('hidden');
                    nextPanel.classList.remove(inClass);
                    tabTransitionInProgress = false;
                }, 300);
            }

            if (tabId === 'reports') {
                ensureChartJs().then(() => {
                    requestAnimationFrame(() => requestAnimationFrame(renderReportsAnalytics));
                });
            } else if (tabId === 'features') {
                lfRefreshFeaturePanels();
            } else if (tabId === 'settings') {
                // Render settings panel content when settings tab is shown
                populateSyncSettingsUI();
                renderProfileManager();
                renderRecentlyDeletedSection();
            }
        }

        (function addMobileTabSlideStyles() {
            const style = document.createElement('style');
            style.textContent = `
                @media (max-width: 767px) {
                    #main-workspace {
                        position: relative;
                        overflow-x: hidden;
                        isolation: isolate;
                    }
                    #main-workspace.lf-swipe-active {
                        overflow: hidden;
                    }
                    .lf-swipe-panel-moving {
                        will-change: transform;
                        backface-visibility: hidden;
                    }
                    .lf-swipe-overlay {
                        position: absolute !important;
                        display: block !important;
                        margin: 0 !important;
                        pointer-events: none !important;
                    }
                }
            `;
            document.head.appendChild(style);
        })();

        // Mobile horizontal swipe navigation.
        // The gesture handler is intentionally scoped to the workspace and never
        // cancels a vertical gesture, so normal page scrolling always remains available.
        (function enableMobileTabSwipe() {
            // Android WebView has its own touch/scroll pipeline. Do not intercept
            // native gestures here: a custom non-passive touchmove listener can
            // leave the WebView's scroll gesture cancelled and make the app feel frozen.
            // The website keeps the interactive drag-to-switch tab behaviour.
            // Use the same swipe engine on the website and in the Android WebView.
            // `touch-action: pan-y` keeps vertical scrolling native while allowing
            // the panel to visually follow deliberate horizontal drags.

            const tabOrder = ['dashboard', 'reports', 'settings'];
            let startX = 0;
            let startY = 0;
            let deltaX = 0;
            let tracking = false;
            let dragging = false;
            let ignored = false;
            let activePanel = null;

            const shouldIgnoreSwipe = (target) => {
                if (target?.closest(
                    'input, textarea, select, button, a, [role="button"], canvas, [data-no-tab-swipe], #custom-modal, #export-modal, #mobile-menu, .lf-mobile-detail-modal'
                )) return true;

                // Let horizontally scrollable report tables/cards consume the
                // gesture instead of interpreting it as app-tab navigation.
                let node = target instanceof Element ? target : null;
                while (node && node !== workspace) {
                    const style = window.getComputedStyle(node);
                    const canScrollHorizontally =
                        /(auto|scroll|overlay)/.test(style.overflowX) &&
                        node.scrollWidth > node.clientWidth + 2;
                    if (canScrollHorizontally) return true;
                    node = node.parentElement;
                }
                return false;
            };

            const reset = () => {
                if (activePanel) {
                    activePanel.classList.remove('lf-swipe-panel-moving');
                    activePanel.style.removeProperty('transform');
                    activePanel.style.removeProperty('transition');
                }
                document.getElementById('main-workspace')?.classList.remove('lf-swipe-active');
                startX = 0;
                startY = 0;
                deltaX = 0;
                tracking = false;
                dragging = false;
                ignored = false;
                activePanel = null;
            };

            const workspace = document.getElementById('main-workspace');
            if (!workspace) return;
            workspace.style.touchAction = 'pan-y';

            workspace.addEventListener('touchstart', (event) => {
                if (window.innerWidth >= 768 || event.touches.length !== 1 || tabTransitionInProgress) return;
                tracking = true;
                dragging = false;
                ignored = shouldIgnoreSwipe(event.target);
                startX = event.touches[0].clientX;
                startY = event.touches[0].clientY;
                deltaX = 0;
                activePanel = document.getElementById('panel-' + currentTab);
            }, { passive: true });

            workspace.addEventListener('touchmove', (event) => {
                if (!tracking || ignored || !activePanel || window.innerWidth >= 768) return;
                const touch = event.touches[0];
                const dx = touch.clientX - startX;
                const dy = touch.clientY - startY;
                const absX = Math.abs(dx);
                const absY = Math.abs(dy);

                if (!dragging) {
                    // Do not decide until the gesture has moved enough to establish intent.
                    if (Math.max(absX, absY) < 12) return;

                    // Vertical or near-diagonal movement is normal page scrolling.
                    // Once ignored, this gesture is never intercepted.
                    if (absY >= absX || absX < absY * 1.35) {
                        ignored = true;
                        return;
                    }

                    dragging = true;
                    activePanel.classList.add('lf-swipe-panel-moving');
                    workspace.classList.add('lf-swipe-active');
                }

                const index = tabOrder.indexOf(currentTab);
                const canMove = (dx < 0 && index < tabOrder.length - 1) || (dx > 0 && index > 0);
                deltaX = canMove ? dx : dx * 0.18;
                activePanel.style.transform = `translate3d(${deltaX}px, 0, 0)`;

                // Never call preventDefault here. Android WebView can otherwise cancel
                // its scroll gesture pipeline and leave the app feeling frozen.
            }, { passive: false });

            workspace.addEventListener('touchend', () => {
                if (!tracking || ignored || !dragging || !activePanel) {
                    reset();
                    return;
                }

                const width = window.innerWidth || 1;
                const threshold = Math.max(72, width * 0.22);
                const index = tabOrder.indexOf(currentTab);
                const nextIndex = index + (deltaX < 0 ? 1 : -1);
                const shouldSwitch = Math.abs(deltaX) >= threshold && nextIndex >= 0 && nextIndex < tabOrder.length;
                const direction = deltaX < 0 ? -1 : 1;
                tabTransitionInProgress = true;
                activePanel.style.transition = 'transform 220ms cubic-bezier(.22,.8,.25,1)';

                if (!shouldSwitch) {
                    activePanel.style.transform = 'translate3d(0, 0, 0)';
                    window.setTimeout(() => {
                        tabTransitionInProgress = false;
                        reset();
                    }, 230);
                    return;
                }

                activePanel.style.transform = `translate3d(${direction * width}px, 0, 0)`;
                const nextTab = tabOrder[nextIndex];
                window.setTimeout(() => {
                    activePanel.style.removeProperty('transform');
                    activePanel.style.removeProperty('transition');
                    activePanel.classList.add('hidden');
                    currentTab = nextTab;
                    tabOrder.forEach((t) => {
                        const panel = document.getElementById('panel-' + t);
                        const tabBtn = document.getElementById('tab-' + t);
                        if (panel) panel.classList.toggle('hidden', t !== nextTab);
                        if (tabBtn) tabBtn.className = t === nextTab
                            ? 'border-b-2 border-transparent text-emerald-600 dark:text-emerald-400 py-4 px-1 text-sm font-semibold flex items-center space-x-2 transition-all lf-tab-active'
                            : 'border-b-2 border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300 py-4 px-1 text-sm font-semibold flex items-center space-x-2 transition-all';
                    });
                    if (nextTab === 'reports') requestAnimationFrame(() => requestAnimationFrame(renderReportsAnalytics));
                    tabTransitionInProgress = false;
                    reset();
                }, 230);
            }, { passive: true });

            workspace.addEventListener('touchcancel', () => {
                if (activePanel) activePanel.style.transform = 'translate3d(0, 0, 0)';
                window.setTimeout(reset, 0);
            }, { passive: true });
        })();

        // Show all time data - Dashboard
        function showAllTimeData() {
            const filterMonth = document.getElementById('filter-month');
            const filterYear = document.getElementById('filter-year');
            const monthYearFilter = document.getElementById('month-year-filter');
            const dateRangeFilter = document.getElementById('date-range-filter');
            const filterModeText = document.getElementById('filter-mode-text');
            const isCurrentlyAllTime = state.selectedMonth === 'all' && state.selectedYear === '';

            monthYearFilter?.classList.remove('hidden');
            dateRangeFilter?.classList.add('hidden');
            if (filterModeText) filterModeText.innerText = 'Date Range';

            if (isCurrentlyAllTime) {
                const now = new Date();
                state.selectedMonth = String(now.getMonth());
                state.selectedYear = String(now.getFullYear());
                state.yearUserSelected = false;
            } else {
                state.selectedMonth = 'all';
                state.selectedYear = '';
                state.yearUserSelected = true;
            }

            if (filterMonth) filterMonth.value = state.selectedMonth;
            if (filterYear) filterYear.value = state.selectedYear;
            renderApp();
            window.refreshLedgerFlowPeriodSelects?.();
        }

        // Show all time data - Reports
        function showReportAllTimeData() {
            // Reports have their own filter state. Never read or mutate the
            // dashboard selectors here; otherwise a dashboard month selection
            // can overwrite the report's All Time selection during renderApp().
            const isCurrentlyAllTime = reportFilterMode === 'month' && reportMonth === 'all' && reportYear === '';
            const now = new Date();
            reportFilterMode = 'month';
            if (isCurrentlyAllTime) {
                reportMonth = String(now.getMonth());
                reportYear = String(now.getFullYear());
                reportYearUserSelected = false;
            } else {
                reportMonth = 'all';
                reportYear = '';
                reportYearUserSelected = true;
            }
            syncReportFilterUI();
            window.refreshLedgerFlowPeriodSelects?.();
            renderReportsAnalytics();
        }

        // Handle search input and show/hide clear button
        function handleSearchInput() {
            const searchInput = document.getElementById('search-tx');
            const clearBtn = document.getElementById('search-clear-btn');

            if (searchInput && clearBtn) {
                if (searchInput.value.trim().length > 0) {
                    clearBtn.classList.remove('hidden');
                } else {
                    clearBtn.classList.add('hidden');
                }
            }

            renderApp();
        }

        // Clear search field
        function clearSearch() {
            const searchInput = document.getElementById('search-tx');
            const clearBtn = document.getElementById('search-clear-btn');

            if (searchInput) {
                searchInput.value = '';
                searchInput.focus();
            }
            if (clearBtn) {
                clearBtn.classList.add('hidden');
            }

            renderApp();
        }

        // Scroll to top function
        function scrollToTop() {
            window.scrollTo({
                top: 0,
                behavior: 'smooth'
            });
        }

        // Toggle filter mode (month view vs date range) - now it just switches
        function toggleFilterMode() {
            const monthYearFilter = document.getElementById('month-year-filter');
            const dateRangeFilter = document.getElementById('date-range-filter');
            const filterModeText = document.getElementById('filter-mode-text');

            const isCurrentlyMonth = !monthYearFilter.classList.contains('hidden');

            if (isCurrentlyMonth) {
                // Switch to date range
                monthYearFilter.classList.add('hidden');
                dateRangeFilter.classList.remove('hidden');
                if (filterModeText) filterModeText.innerText = 'Month View';
            } else {
                // Switch to month view
                monthYearFilter.classList.remove('hidden');
                dateRangeFilter.classList.add('hidden');
                if (filterModeText) filterModeText.innerText = 'Date Range';
            }
            renderApp();
        }

        // Toggle report filter mode
        function toggleReportFilterMode() {
            reportFilterMode = reportFilterMode === 'range' ? 'month' : 'range';
            syncReportFilterUI();
            renderReportsAnalytics();
        }

        // Scroll handler for showing/hiding scroll-to-top button
        window.addEventListener('scroll', function() {
            const scrollToTopBtn = document.getElementById('scroll-to-top-btn');
            const scrollTop = window.pageYOffset || document.documentElement.scrollTop;

            // Show scroll-to-top button when scrolled down more than 300px
            if (scrollTop > 300) {
                scrollToTopBtn.classList.add('lf-scroll-visible');
            } else {
                scrollToTopBtn.classList.remove('lf-scroll-visible');
            }
        });

        // Close the profile dropdown on outside click / Escape
        document.addEventListener('click', (e) => {
            const menu = document.getElementById('profile-menu');
            const btn = document.getElementById('profile-menu-btn');
            if (menu && btn && !menu.contains(e.target) && !btn.contains(e.target)) {
                menu.classList.add('hidden');
            }
            const mobileProfileMenu = document.getElementById('mobile-profile-menu');
            const mobileProfileBtn = document.getElementById('mobile-profile-menu-btn');
            if (mobileProfileMenu && mobileProfileBtn && !mobileProfileMenu.contains(e.target) && !mobileProfileBtn.contains(e.target)) {
                mobileProfileMenu.classList.add('hidden');
            }
            const mobMenu = document.getElementById('mobile-menu');
            const mobBtn = document.getElementById('hamburger-btn');
            if (mobMenu && mobBtn && !mobMenu.contains(e.target) && !mobBtn.contains(e.target)) {
                mobMenu.classList.remove('open');
            }
        });
        window.addEventListener('resize', () => {
            const menu = document.getElementById('profile-menu');
            if (menu && !menu.classList.contains('hidden')) positionProfileMenu();
            const mobileMenu = document.getElementById('mobile-profile-menu');
            if (mobileMenu && !mobileMenu.classList.contains('hidden')) positionMobileProfileMenu();
        });
        window.addEventListener('scroll', () => {
            const menu = document.getElementById('profile-menu');
            if (menu && !menu.classList.contains('hidden')) positionProfileMenu();
        }, true);
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { closeProfileMenu(); closeMobileMenu(); closeMobileProfileMenu(); }
        });

        // Toggle type UI in form
        function toggleTypeUI(type) {
            const rxBtn = document.getElementById('type-receive-label');
            const pmBtn = document.getElementById('type-payment-label');
            const dateWrapper = document.getElementById('tx-date-wrapper');
            const descInput = document.getElementById('tx-description');
            const amountWrapper = document.getElementById('tx-amount-wrapper');

            if (rxBtn && pmBtn) {
                const submitBtn = document.getElementById('form-submit-btn');
                if (submitBtn) {
                    submitBtn.classList.remove('lf-success-btn', 'lf-danger-btn');
                    submitBtn.classList.add(type === 'Payment' ? 'lf-danger-btn' : 'lf-success-btn');
                }
                const importBtn = document.getElementById('import-transactions-btn');
                if (importBtn) {
                    importBtn.classList.remove('text-emerald-700','dark:text-emerald-300','text-rose-700','dark:text-rose-300','hover:shadow-lg');
                    importBtn.classList.add(type === 'Payment' ? 'text-rose-700' : 'text-emerald-700');
                    importBtn.classList.add(type === 'Payment' ? 'dark:text-rose-300' : 'dark:text-emerald-300');
                    importBtn.style.boxShadow = type === 'Payment' ? '0 0 24px rgba(244,63,94,.16)' : '0 0 24px rgba(5,150,105,.14)';
                }
                rxBtn.className = "lf-type-btn border-2 border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 rounded-xl px-4 py-3 flex items-center justify-center gap-2 cursor-pointer font-semibold transition-all text-sm";
                pmBtn.className = "lf-type-btn border-2 border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 rounded-xl px-4 py-3 flex items-center justify-center gap-2 cursor-pointer font-semibold transition-all text-sm";
                
                if (type === 'Receive') {
                    rxBtn.className = "lf-type-btn is-active-receive border-2 border-emerald-500 bg-emerald-50 text-emerald-800 rounded-xl px-4 py-3 flex items-center justify-center gap-2 cursor-pointer font-semibold transition-all text-sm ";
                    
                    // Switch input borders & focus rings to Emerald (Green)
                    [dateWrapper, amountWrapper].forEach(el => {
                        if (el) {
                            el.classList.remove('border-rose-500', 'focus-within:ring-rose-500', 'focus-within:border-rose-500');
                            el.classList.add('border-emerald-500', 'focus-within:ring-emerald-500', 'focus-within:border-emerald-500');
                        }
                    });
                    if (descInput) {
                        descInput.classList.remove('border-rose-500', 'focus:ring-rose-500', 'focus:border-rose-500');
                        descInput.classList.add('border-emerald-500', 'focus:ring-emerald-500', 'focus:border-emerald-500');
                    }
                } else {
                    pmBtn.className = "lf-type-btn is-active-payment border-2 border-rose-500 bg-rose-50 text-rose-800 rounded-xl px-4 py-3 flex items-center justify-center gap-2 cursor-pointer font-semibold transition-all text-sm ";
                    
                    // Switch input borders & focus rings to Rose (Red)
                    [dateWrapper, amountWrapper].forEach(el => {
                        if (el) {
                            el.classList.remove('border-emerald-500', 'focus-within:ring-emerald-500', 'focus-within:border-emerald-500');
                            el.classList.add('border-rose-500', 'focus-within:ring-rose-500', 'focus-within:border-rose-500');
                        }
                    });
                    if (descInput) {
                        descInput.classList.remove('border-emerald-500', 'focus:ring-emerald-500', 'focus:border-emerald-500');
                        descInput.classList.add('border-rose-500', 'focus:ring-rose-500', 'focus:border-rose-500');
                    }
                }
            }
        }

        // Switch table type filters
        function changeTypeFilter(type) {
            state.typeFilter = type;
            ['all', 'receive', 'payment'].forEach(t => {
                const btn = document.getElementById('filter-type-' + t);
                if (!btn) return;
                const isActive = state.typeFilter.toLowerCase() === t;
                btn.classList.toggle('active-pill', isActive);
                btn.setAttribute('aria-pressed', String(isActive));
            });
            renderApp();
        }

        // Toggle unchecked/pending filter — THIS WAS THE MISSING FUNCTION
        function toggleUncheckedFilter() {
            if (state.reconcileEnabled === false) return;
            state.showUncheckedOnly = !state.showUncheckedOnly;
            const btn = document.getElementById('unchecked-filter-btn');
            const dot = document.getElementById('unchecked-dot');
            const text = document.getElementById('unchecked-text');

            if (state.showUncheckedOnly) {
                if (btn) btn.className = "lf-toggle w-full sm:w-auto flex items-center justify-center space-x-2 border-2 border-amber-500 bg-amber-50 dark:bg-amber-950/30 px-4 py-1.5 rounded-xl text-xs font-bold text-amber-700 dark:text-amber-400 transition-all";
                if (dot) dot.className = "w-2.5 h-2.5 rounded-full bg-amber-500 animate-pulse";
                if (text) text.innerText = "Pending Only";
            } else {
                if (btn) btn.className = "lf-toggle w-full sm:w-auto flex items-center justify-center space-x-2 border-2 border-slate-200 dark:border-slate-700 px-4 py-1.5 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:border-amber-500 hover:bg-amber-50/20 transition-all";
                if (dot) dot.className = "w-2.5 h-2.5 rounded-full bg-slate-400";
                if (text) text.innerText = "All Records";
            }
            renderApp();
        }

        // Dynamic status badge updates
        function updateStatus(status, textString) {
            const badge = document.getElementById('sync-badge');
            const dot = document.getElementById('sync-dot');
            const text = document.getElementById('sync-status-text');
            if (!badge || !dot || !text) return;

            if (status === 'connected') {
                badge.className = "cursor-pointer flex items-center space-x-1.5 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/40 px-3 py-1.5 rounded-lg text-xs font-semibold";
                dot.className = "w-2 h-2 rounded-full bg-emerald-500";
            } else if (status === 'syncing') {
                badge.className = "cursor-pointer flex items-center space-x-1.5 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800/40 px-3 py-1.5 rounded-lg text-xs font-semibold";
                dot.className = "w-2 h-2 rounded-full bg-amber-500 animate-spin";
            } else if (status === 'pending') {
                badge.className = "cursor-pointer flex items-center space-x-1.5 bg-sky-50 dark:bg-sky-950/30 text-sky-700 dark:text-sky-400 border border-sky-200 dark:border-sky-800/40 px-3 py-1.5 rounded-lg text-xs font-semibold";
                dot.className = "w-2 h-2 rounded-full bg-sky-500";
            } else if (status === 'failed') {
                badge.className = "cursor-pointer flex items-center space-x-1.5 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-400 border border-rose-200 dark:border-rose-800/40 px-3 py-1.5 rounded-lg text-xs font-semibold";
                dot.className = "w-2 h-2 rounded-full bg-rose-500 animate-pulse";
            } else if (status === 'offline') {
                badge.className = "cursor-pointer flex items-center space-x-1.5 bg-slate-50 dark:bg-slate-950/30 text-slate-700 dark:text-slate-400 border border-slate-200 dark:border-slate-800/40 px-3 py-1.5 rounded-lg text-xs font-semibold";
                dot.className = "w-2 h-2 rounded-full bg-slate-500";
            }
            const displayStatus = status === 'connected'
                ? 'Synced'
                : status === 'syncing'
                    ? 'Syncing'
                    : status === 'pending'
                        ? 'Pending (offline)'
                        : status === 'failed'
                            ? 'Failed'
                            : 'Offline';
            text.innerText = displayStatus;
            badge.title = textString || displayStatus;
            badge.setAttribute('aria-label', `Sync status: ${displayStatus}. ${textString || ''}`);
            const statusReason = document.getElementById('sync-status-reason');
            if (statusReason) statusReason.textContent = textString || displayStatus;

            // Keep the mobile menu's sync row in step with the header badge.
            const mDot = document.getElementById('mobile-sync-dot');
            const mText = document.getElementById('mobile-sync-text');
            if (mDot) mDot.className = dot.className;
            if (mText) mText.innerText = displayStatus;
        }

        // Offline-First Merging Logic
        // A row that is COMPLETELY empty (no id/date/description, amount 0) is
        // a blank sheet row parsed by the backend, not a real record. Drop it
        // so it never renders as "Invalid Date / ₹0.00". The next write
        // rewrites the sheet without it, self-healing the cloud.
        function isBlankRowTx(tx) {
            if (!tx || typeof tx !== 'object') return true;
            return !String(tx.id || '').trim()
                && !String(tx.date || '').trim()
                && !String(tx.description || '').trim()
                && Number(tx.amount || 0) === 0;
        }

        function sanitizeTransactions(list) {
            return Array.isArray(list) ? list.filter(tx => !isBlankRowTx(tx)) : [];
        }

        function mergeWithCloud(localList, cloudList) {
            cloudList = sanitizeTransactions(cloudList);
            localList = sanitizeTransactions(localList);
            const mergedMap = new Map();
            cloudList.forEach(tx => mergedMap.set(tx.id, tx));
            localList.forEach(localTx => {
                if (mergedMap.has(localTx.id)) {
                    const cloudTx = mergedMap.get(localTx.id);
                    if ((localTx.timestamp || 0) > (cloudTx.timestamp || 0)) {
                        mergedMap.set(localTx.id, localTx);
                    }
                } else {
                    // A local transaction that's missing from the cloud snapshot
                    // is kept unconditionally. Dropping it would lose records the
                    // user still has: legacy transactions migrated without a
                    // `timestamp`, or a cloud store that was replaced / reset
                    // (new sheet, restored backup pointing elsewhere). Cloud
                    // writes are idempotent by id, so re-pushing a local-only
                    // row is always safe.
                    mergedMap.set(localTx.id, localTx);
                }
            });
            return Array.from(mergedMap.values());
        }

        // Local YYYY-MM-DD for a Date — avoids the UTC day-skew that
        // toISOString() introduces for evening-timezone users.
        function toDateStr(d) {
            const pad = n => String(n).padStart(2, '0');
            return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
        }

        // Normalize a reconcile-date value to yyyy-MM-dd (Google Sheets may return
        // a full ISO datetime like "2026-08-07T18:30:00.000Z" which type="date" rejects).
        // A Date cell serializes to UTC, so slicing the first 10 chars shifts the
        // day back for any timezone east of UTC — and because the shifted value
        // gets written back to the sheet, every sync marches the date one day
        // earlier (in the app AND the sheet). Convert to the LOCAL calendar date
        // instead so a UTC-serialized midnight round-trips to the date the user set.
        function normalizeBooleanSetting(value, fallback = true) {
            if (typeof value === 'boolean') return value;
            const v = String(value ?? '').trim().toLowerCase();
            if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
            if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
            return fallback;
        }

        function normalizeReconcileDate(val) {
            if (!val) return '';
            const s = String(val);
            if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; // bare date → keep as-is
            const d = new Date(s);
            if (!isNaN(d.getTime())) return toDateStr(d); // ISO datetime → local date
            return s.length >= 10 ? s.slice(0, 10) : s;
        }

        // Safe parse JSON
        async function safeParseJSON(response) {
            const text = await response.text();
            try {
                return JSON.parse(text);
            } catch (e) {
                if (text.trim().startsWith('<!DOCTYPE') || text.trim().startsWith('<html')) {
                    throw new Error('Your Google Sheets Web App returned HTML instead of JSON. Ensure it is deployed with "Who has access" set to "Anyone".');
                }
                throw new Error('The cloud response is not valid JSON.');
            }
        }

        // ==========================================================
        // SYNC ROUTING — Master URL only
        // One Apps Script Web App URL ("master") powers all profiles.
        // Each profile blob stores the tabName of its own tab in the
        // master sheet (v3) — or a legacy sheetId (v2) — provisioned
        // on demand by the backend.
        // Precedence: tab in master sheet (v3) > legacy v2 sheetId >
        // auto-provision > not configured.
        // ==========================================================

        function resolveSyncTarget() {
            const masterUrl = getMasterUrl();
            if (!masterUrl) return null;
            // 1. Profile linked to a tab in the master sheet (v3).
            if (state.tabName && masterUrl) return { mode: 'master', url: masterUrl, sheetId: '', tab: state.tabName };
            // 2. Legacy v2 profile with its own separate spreadsheet.
            if (state.sheetId && masterUrl) return { mode: 'master', url: masterUrl, sheetId: state.sheetId, tab: '' };
            // 3. Nothing yet → master mode; provision on demand for the active profile.
            return { mode: 'master', url: masterUrl, sheetId: '', tab: state.tabName || '' };
        }

        // Create (on demand) the profile's tab in the master spreadsheet
        // via the master backend, persist tabName/sheetUrl to the blob, and
        // refresh in-memory state when provisioning the active profile.
        async function provisionProfileTab(profileId) {
            const masterUrl = getMasterUrl();

            if (!masterUrl) {
                return null;
            }

            const resolvedProfileId =
                profileId ||
                state.activeProfileId;

            const profile =
                resolvedProfileId
                    ? getProfiles().find(
                        p =>
                            p.id ===
                            resolvedProfileId
                    )
                    : getActiveProfile();

            if (
                !profile ||
                !resolvedProfileId
            ) {
                return null;
            }

            const profileName =
                (
                    profile.name ||
                    'LedgerFlow'
                ).slice(0, 40);

            const existingBlob =
                loadProfileData(
                    resolvedProfileId
                );

            const existingTab =
                existingBlob.tabName ||
                '';

            try {
                const params =
                    new URLSearchParams({
                        action: 'provision',
                        name: profileName,
                        profileId:
                            resolvedProfileId,
                        existingTab,
                        uid:
                            getUserId()
                    });

                const auth =
                    authQuery();

                const response =
                    await fetch(
                        `${masterUrl}?${params.toString()}${auth}`
                    );

                const result =
                    await safeParseJSON(
                        response
                    );

                if (
                    handleAuthFailure(
                        result
                    )
                ) {
                    return null;
                }

                if (
                    !result ||
                    result.status !==
                        'success' ||
                    !result.tabName
                ) {
                    throw new Error(
                        result?.message ||
                        'Tab provisioning failed.'
                    );
                }

                const blob =
                    loadProfileData(
                        resolvedProfileId
                    );

                blob.tabName =
                    result.tabName;

                blob.sheetId = '';

                blob.sheetUrl =
                    result.url || '';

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

                    state.sheetUrl =
                        blob.sheetUrl;

                    state.sheetId =
                        '';
                }

                return blob.tabName;
            } catch (err) {
                console.warn(
                    'Tab provisioning failed:',
                    err
                );

                return null;
            }
        }

        // Read URL for a resolved target (appends tab or sheetId).
        function syncReadUrl(target) {
            return target.tab
                ? `${target.url}?action=read&tab=${encodeURIComponent(target.tab)}&uid=${getUserId()}${authQuery()}`
                : `${target.url}?action=read&sheetId=${encodeURIComponent(target.sheetId)}`;
        }

        // No tab or sheetId yet → provision a tab lazily. Returns true once
        // the target has a usable route (a provisioned tab or legacy sheetId).
        async function ensureProvisioned(target) {
            if (!target.tab && !target.sheetId) {
                target.tab = await provisionProfileTab(state.activeProfileId);
                target.tab = state.tabName;
            }
            return !!target.tab || !!target.sheetId;
        }

                // Write payload for a resolved target (adds tab or sheetId).
        // Only transactions and reconciliation settings are synchronized.
        // Theme is intentionally excluded because it is device-local.
        function syncWriteBody(target) {
            const body = {
                action: "write",
                uid: getUserId(),
                data: {
                    transactions: state.transactions,
                    settings: {
                        reconcileDate: normalizeReconcileDate(state.lastCheckedDate) || "",
                        reconcileEnabled: normalizeBooleanSetting(
                            state.reconcileEnabled,
                            true
                        )
                    }
                }
            };

            Object.assign(body, authFields());

            if (target.tab) {
                body.tab = target.tab;
            } else {
                body.sheetId = target.sheetId;
            }

            return body;
        }

        // ----------------------------------------------------------
        // SYNC ALL PROFILES
        // Each profile owns its own tab in the master sheet, so a sync
        // must cover every profile — not just the one currently open.
        // syncProfile() reads → merges → writes ONE profile from its own
        // data blob (works for the active profile too, but the entry
        // points below keep their existing active-profile flow and only
        // sweep the REMAINING profiles to avoid double-syncing).
        // ----------------------------------------------------------
        async function syncProfile(profile) {
            const masterUrl =
                getMasterUrl();

            if (!masterUrl) {
                return {
                    id: profile.id,
                    name: profile.name,
                    synced: false,
                    reason: 'no-url'
                };
            }

            /*
             * Always resolve the profile's tab through its permanent ID.
             *
             * A profile name can change and an old name can later be reused
             * by another profile, so tab ownership must never depend only
             * on the profile name.
             */
            const provisioned =
                await provisionProfileTab(
                    profile.id
                );

            if (!provisioned) {
                return {
                    id: profile.id,
                    name: profile.name,
                    synced: false,
                    reason: 'provision'
                };
            }

            const blob =
                loadProfileData(
                    profile.id
                );

            let tab =
                blob.tabName || '';

            let sheet =
                blob.sheetId || '';

            try {
                const readUrl = tab
                    ? `${masterUrl}?action=read&tab=${encodeURIComponent(tab)}&uid=${getUserId()}${authQuery()}`
                    : `${masterUrl}?action=read&sheetId=${encodeURIComponent(sheet)}`;
                const response = await fetch(readUrl);
                const result = await safeParseJSON(response);
                if (!result || result.status !== "success" || !result.data) {
                    // The account token was rotated out by another device (or
                    // revoked): drop the account so the app falls back to its
                    // isolated anonymous workspace instead of failing every sync.
                    if (handleAuthFailure(result)) return { id: profile.id, name: profile.name, synced: false, reason: 'auth' };
                    // The backend reports this profile's tab is gone (deleted or
                    // renamed on another device). Drop the stale link so the next
                    // sync re-provisions under its CURRENT name — the backend no
                    // longer auto-creates tabs on read, so this never resurrects
                    // a tab the user deleted.
                    if (tab && !sheet && result && /no such tab/i.test(result.message || '')) {
                        blob.tabName = '';
                        blob.sheetUrl = '';
                        saveProfileData(profile.id, blob);
                    }
                    throw new Error(result?.message || "Invalid response from Google Sheets.");
                }

                const cloudList = (result.data.transactions || []).map(tx => ({ ...tx, timestamp: tx.timestamp || new Date(tx.date).getTime() }));
                if (result.data.settings && result.data.settings.reconcileDate) {
                    blob.reconcileDate = normalizeReconcileDate(result.data.settings.reconcileDate);
                }
                if (result.data.settings && result.data.settings.reconcileEnabled !== undefined && result.data.settings.reconcileEnabled !== '') {
                    blob.reconcileEnabled = normalizeBooleanSetting(result.data.settings.reconcileEnabled, blob.reconcileEnabled !== false);
                }
                const merged = mergeWithCloud(blob.transactions || [], cloudList);
                blob.transactions = merged;

                                const body = {
                    action: "write",
                    uid: getUserId(),
                    data: {
                        transactions: merged,
                        settings: {
                            reconcileDate: normalizeReconcileDate(blob.reconcileDate) || "",
                            reconcileEnabled: blob.reconcileEnabled !== false
                        }
                    }
                };

                Object.assign(body, authFields());

                if (tab) {
                    body.tab = tab;
                } else {
                    body.sheetId = sheet;
                }

                await fetch(masterUrl, {
                    method: 'POST',
                    mode: 'no-cors',
                    cache: 'no-cache',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(body)
                });

                blob.lastSyncTime = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ', Today';
                saveProfileData(profile.id, blob);
                return { id: profile.id, name: profile.name, synced: true, count: merged.length };
            } catch (err) {
                console.warn("Sync failed for profile", profile.name, err);
                return { id: profile.id, name: profile.name, synced: false, reason: 'network' };
            }
        }

        // Sync every profile except the one already handled by the active
        // profile's sync flow. Failures are reported per profile and never
        // throw, so one bad profile can't block the others.
        async function syncRemainingProfiles(excludeId) {
            const results = [];

            for (
                const p of getProfiles()
                    .filter(
                        profile =>
                            profile.id !== excludeId &&
                            profile.archived !== true
                    )
            ) {
                results.push(
                    await syncProfile(p)
                );
            }

            return results;
        }

        // If the backend reports the ACTIVE profile's tab no longer exists
        // (deleted or renamed on another device), drop the stale in-memory
        // link so the next sync re-provisions it under its current name.
        // Never resurrects the old tab — the backend no longer creates tabs
        // on read.
        function handleMissingTab(result) {
            if (result && result.status === 'error' && /no such tab/i.test(result.message || '')) {
                state.tabName = '';
                state.sheetUrl = '';
                state.sheetId = '';
                saveState();
                // Drop the stored link too so the next sync self-heals instead
                // of repeatedly hitting the dead tab.
                const blob = loadProfileData(state.activeProfileId);
                if (blob && blob.tabName) {
                    blob.tabName = '';
                    blob.sheetUrl = '';
                    saveProfileData(state.activeProfileId, blob);
                }
                return true;
            }
            return false;
        }

        // ----------------------------------------------------------
        // CROSS-DEVICE PROFILE DISCOVERY
        // Profiles are stored as tabs in the master sheet, but each device
        // only knows the profiles in its own localStorage. Ask the backend
        // which profile tabs exist and adopt any that are missing locally,
        // so a profile created on one device shows up on the others.
        // ----------------------------------------------------------
        async function discoverCloudProfiles() {
            const masterUrl = getMasterUrl();
            if (!masterUrl) return [];
            try {
                const response = await fetch(`${masterUrl}?action=profiles&uid=${getUserId()}${authQuery()}`);
                const result = await safeParseJSON(response);
                if (!result || result.status !== 'success' || !Array.isArray(result.profiles)) {
                    handleAuthFailure(result);
                    return [];
                }
                return result.profiles;
            } catch (err) {
                return [];
            }
        }

        // Discover + adopt cloud profiles without syncing data. Run this
        // BEFORE reading the active profile so a profile created or renamed
        // on another device is adopted (and the active profile's tab link is
        // updated) before this device tries to read from it.
        async function discoverAndAdopt() {
            const cloudProfiles = await discoverCloudProfiles();
            if (cloudProfiles.length) await adoptCloudProfiles(cloudProfiles);
        }

        // Link every cloud tab to a local profile. Matching is by profile
        // NAME first, then by the tab a profile is linked to, so a tab
        // renamed on another device (backend reports renamedFrom) is adopted
        // into the local profile still pointing at the OLD tab name — never
        // duplicated. Also handles the reverse: a local rename that failed to
        // reach the cloud (name changed, tab unchanged) is reconciled without
        // losing the rename intent. Only ever adds or re-links — it never
        // deletes local profiles.
async function adoptCloudProfiles(
    cloudProfiles
) {
    const profiles =
        getProfiles();

    const localById =
        new Map(
            profiles.map(
                profile => [
                    profile.id,
                    profile
                ]
            )
        );

    const cloudIds =
        new Set();

    const matchedLocalIds =
        new Set();

    let profilesChanged =
        false;

    for (
        const cloudProfile of cloudProfiles
    ) {
        if (
            !cloudProfile ||
            !cloudProfile.id
        ) {
            continue;
        }

        const cloudId =
            String(
                cloudProfile.id
            );

        cloudIds.add(
            cloudId
        );

        const cloudTabName = String(
            cloudProfile.tab ||
            cloudProfile.name ||
            ''
        ).trim();

        let localProfile = localById.get(cloudId);

        // Older devices can have a device-local UUID for the same Personal
        // profile. Match by its canonical cloud tab first, then by name, so
        // startup does not create a duplicate and sync the wrong ledger.
        if (!localProfile) {
            localProfile = profiles.find(profile => {
                if (matchedLocalIds.has(profile.id)) return false;
                const localTab = String(loadProfileData(profile.id).tabName || '').trim();
                return !!cloudTabName && localTab.toLowerCase() === cloudTabName.toLowerCase();
            }) || null;
        }

        if (!localProfile) {
            const cloudName = String(cloudProfile.name || '').trim().toLowerCase();
            localProfile = profiles.find(profile =>
                !matchedLocalIds.has(profile.id) &&
                String(profile.name || '').trim().toLowerCase() === cloudName
            ) || null;
        }

        if (localProfile) {
            localById.set(cloudId, localProfile);
            matchedLocalIds.add(localProfile.id);
        }

        if (!localProfile) {
            localProfile = {
                id:
                    cloudId,

                name:
                    String(
                        cloudProfile.name ||
                        cloudProfile.tab ||
                        'Profile'
                    ).slice(
                        0,
                        40
                    ),

                color:
                    Number(
                        cloudProfile.color ??
                        0
                    ),

                createdAt:
                    Date.now(),

                archived:
                    cloudProfile.archived ===
                    true,

                archivedAt:
                    cloudProfile.archivedAt
                        ? Number(
                            cloudProfile.archivedAt
                        )
                        : null,

                updatedAt:
                    Number(
                        cloudProfile.updatedAt ||
                        Date.now()
                    )
            };

            profiles.push(localProfile);
            localById.set(cloudId, localProfile);
            matchedLocalIds.add(localProfile.id);
            profilesChanged = true;
                } else {
                    const localUpdatedAt =
                        Number(
                            localProfile.updatedAt ||
                            0
                        );
        
                    const cloudUpdatedAt =
                        Number(
                            cloudProfile.updatedAt ||
                            0
                        );
        
                    /*
                     * Archive status is always authoritative from Google Sheets.
                     *
                     * This is intentionally outside the updatedAt comparison because
                     * a new device can create or migrate a local profile with a newer
                     * local timestamp before cloud discovery finishes.
                     *
                     * In that situation, the old logic skipped this entire block and
                     * incorrectly left an archived cloud profile as active locally.
                     */
                    if (
                        Object.prototype.hasOwnProperty.call(
                            cloudProfile,
                            'archived'
                        )
                    ) {
                        const cloudArchived =
                            cloudProfile.archived ===
                            true;
        
                        const cloudArchivedAt =
                            cloudProfile.archivedAt
                                ? Number(
                                    cloudProfile.archivedAt
                                )
                                : null;
        
                        if (
                            localProfile.archived !==
                            cloudArchived
                        ) {
                            localProfile.archived =
                                cloudArchived;
        
                            profilesChanged =
                                true;
                        }
        
                        if (
                            localProfile.archivedAt !==
                            cloudArchivedAt
                        ) {
                            localProfile.archivedAt =
                                cloudArchivedAt;
        
                            profilesChanged =
                                true;
                        }
                    }
        
                    /*
                     * Other profile properties continue to use timestamps to prevent
                     * an older cloud record from overwriting a newer local rename or
                     * colour change.
                     */
                    if (
                        cloudUpdatedAt >=
                        localUpdatedAt
                    ) {
                        const cloudName =
                            String(
                                cloudProfile.name ||
                                localProfile.name
                            ).slice(
                                0,
                                40
                            );
        
                        const cloudColor =
                            Number(
                                cloudProfile.color ??
                                localProfile.color ??
                                0
                            );
        
                        if (
                            localProfile.name !==
                            cloudName
                        ) {
                            localProfile.name =
                                cloudName;
        
                            profilesChanged =
                                true;
                        }
        
                        if (
                            localProfile.color !==
                            cloudColor
                        ) {
                            localProfile.color =
                                cloudColor;
        
                            profilesChanged =
                                true;
                        }
        
                        if (
                            cloudUpdatedAt >
                            localUpdatedAt
                        ) {
                            localProfile.updatedAt =
                                cloudUpdatedAt;
        
                            profilesChanged =
                                true;
                        }
                    }
                }

        const localProfileId = localProfile.id;
        const blob = loadProfileData(localProfileId);
        const canonicalTab = String(
            cloudProfile.tab ||
            cloudProfile.name ||
            blob.tabName ||
            ''
        ).trim();

        blob.tabName = canonicalTab;
        blob.sheetId = cloudProfile.sheetId || blob.sheetId || '';
        blob.sheetUrl = cloudProfile.url || blob.sheetUrl || '';
        saveProfileData(localProfileId, blob);

        if (localProfileId === state.activeProfileId) {
            state.tabName = canonicalTab;
            state.sheetId = blob.sheetId || '';
            state.sheetUrl = blob.sheetUrl || '';
        }
    }

    /*
     * Remove stale, previously synced local profiles that no longer exist in
     * the authoritative cloud profile list. A cached tab name such as "Test"
     * may refer to a sheet that was deleted or renamed on another device; if
     * left behind, syncProfile repeatedly reads that missing tab and causes
     * the active-profile sync warning.
     *
     * Preserve profiles with unsynced local edits (cloudDirty), and preserve
     * profiles without a tab link because they may be newly created locally
     * and still need provisioning.
     */
    const cloudTabKeys = new Set(
        cloudProfiles.flatMap(profile => [profile.tab, profile.name])
            .map(value => String(value || '').trim().toLowerCase())
            .filter(Boolean)
    );
    const staleProfiles = profiles.filter(profile => {
        if (matchedLocalIds.has(profile.id) || cloudIds.has(String(profile.id))) {
            return false;
        }

        const blob = loadProfileData(profile.id);
        if (blob.cloudDirty === true) return false;

        const cachedTab = String(blob.tabName || '').trim();
        if (!cachedTab) return false;

        return !cloudTabKeys.has(cachedTab.toLowerCase()) &&
            !cloudTabKeys.has(String(profile.name || '').trim().toLowerCase());
    });

    if (staleProfiles.length) {
        const staleIds = new Set(staleProfiles.map(profile => profile.id));
        for (const profile of staleProfiles) {
            try {
                localStorage.removeItem(profileStorageKey(profile.id));
            } catch (error) {
                console.warn('Could not remove stale cached profile data:', error);
            }
        }

        const remainingProfiles = profiles.filter(profile => !staleIds.has(profile.id));
        profiles.splice(0, profiles.length, ...remainingProfiles);
        profilesChanged = true;

        if (staleIds.has(state.activeProfileId)) {
            const replacement = remainingProfiles.find(profile => profile.archived !== true) || remainingProfiles[0] || null;
            state.activeProfileId = replacement ? replacement.id : '';
            if (replacement) {
                localStorage.setItem('lf_active_profile', replacement.id);
            } else {
                localStorage.removeItem('lf_active_profile');
            }
        }
    }

    if (profilesChanged) {
        saveProfiles(
            profiles
        );
    }

    return {
        profiles,
        cloudIds
    };
}

        // Discover cloud profiles, adopt any new ones, then sweep every profile
        // (the newly adopted ones included) so their data is pulled in.
        async function syncAllProfilesWithDiscovery(excludeId) {
            const cloudProfiles = await discoverCloudProfiles();
            if (cloudProfiles.length) await adoptCloudProfiles(cloudProfiles);
            return syncRemainingProfiles(excludeId);
        }

    // Legacy startup sync implementation.
    // Cloud startup synchronization is handled exclusively by js/auto-cloud.js.
    async function legacyStartupSync() {
        updateStatus('syncing', 'Syncing...');

        state.selectedYear = String(new Date().getFullYear());
        state.yearUserSelected = false;
        reportYear = String(new Date().getFullYear());
        reportYearUserSelected = false;
        buildCalendarSelectors();
        renderApp();

            // Force set reconcile date after initial render
            setTimeout(() => {
                const reconcileInput = document.getElementById("reconcile-date");
                if (reconcileInput && state.lastCheckedDate) {
                    reconcileInput.value = state.lastCheckedDate;
                }
            }, 100);

            const target = resolveSyncTarget();
            if (!target) { updateStatus('offline', 'Offline'); return; }
            await ensureUserWorkspace();
            await discoverAndAdopt();
            
            // Ensure the active profile has its own dedicated tab provisioned before syncing
            if (!state.tabName) {
                await provisionProfileTab(state.activeProfileId);
            }

            const target2 = resolveSyncTarget();
            if (!target2) { updateStatus('offline', 'Offline'); return; }
            if (!await ensureProvisioned(target2)) { updateStatus('offline', 'Offline'); return; }

            try {
                const response = await fetch(syncReadUrl(target2));
                const result = await safeParseJSON(response);
                if (!result || result.status !== "success" || !result.data) {
                    handleMissingTab(result);
                    throw new Error(result?.message || "Invalid response from Google Sheets.");
                }

                const cloudTransactions = result.data.transactions || [];
                const cloudSettings = result.data.settings || {};
                state.transactions = mergeWithCloud(state.transactions, cloudTransactions.map(tx => ({ ...tx, timestamp: tx.timestamp || new Date(tx.date).getTime() })));
                state.lastSyncTimestamp = Date.now();
                saveState();

                if (cloudSettings.reconcileDate) {
                    state.lastCheckedDate = normalizeReconcileDate(cloudSettings.reconcileDate);
                }
                if (cloudSettings.reconcileEnabled !== undefined && cloudSettings.reconcileEnabled !== '') {
                    state.reconcileEnabled = normalizeBooleanSetting(cloudSettings.reconcileEnabled, state.reconcileEnabled !== false);
                }
                saveState();

                state.lastSyncTime = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ', Today';
                saveState();
                // Every other profile also gets synced to its own tab.
                await syncAllProfilesWithDiscovery(state.activeProfileId);
                updateStatus('connected', 'Cloud Connected');
                renderApp();

                // Force update reconcile date input after cloud sync completes
                setTimeout(() => {
                    const reconcileInput = document.getElementById("reconcile-date");
                    if (reconcileInput && state.lastCheckedDate) {
                        reconcileInput.value = state.lastCheckedDate;
                    }
                }, 100);
            } catch (err) {
                console.warn("Startup cloud sync failed:", err);
                updateStatus('offline', 'Offline');
            }
        }

        // Auto upload
  async function autoUpload() {
    if (!isSignedIn()) {
      return;
    }

    if (
      !(
        await ensureGoogleSession({
          allowInteractive:
            false
        })
      )
    ) {
      updateStatus(
        'offline',
        'Saved locally • Google sync paused'
      );

      return;
    }

    const activeProfile =
      getProfiles().find(
        profile =>
          profile.id ===
          state.activeProfileId
      );

    if (!activeProfile) {
      return;
    }

    /*
     * Always read Google Sheets first before uploading.
     */
    await syncProfile(
      activeProfile
    );

    updateStatus(
      'connected',
      'Cloud Connected'
    );
  }

        // Manual Sync
        async function triggerImmediateSync() {
            const target = resolveSyncTarget();
            if (!target) { showModal('error', 'Sync Failed', 'No cloud sync configured. Paste the Master URL into Settings once — every profile then gets its own tab in the master sheet automatically.'); return; }
            await ensureUserWorkspace();
            await discoverAndAdopt();

            if (!state.tabName) {
                await provisionProfileTab(state.activeProfileId);
            }

            const target2 = resolveSyncTarget();
            if (!target2) { showModal('error', 'Sync Failed', 'No cloud sync configured. Paste the Master URL into Settings once — every profile then gets its own tab in the master sheet automatically.'); return; }
            if (!await ensureProvisioned(target2)) { showModal('error', 'Sync Failed', 'Could not create this profile\'s tab in the master sheet. Check the Master URL in Settings and try again.'); return; }
            updateStatus('syncing', 'Syncing...');
            const syncBtnIcon = document.getElementById('sync-btn-icon');
            const syncBtnText = document.getElementById('sync-btn-text');
            if (syncBtnIcon && syncBtnText) { syncBtnIcon.classList.add('animate-spin'); syncBtnText.innerText = "Downloading & Merging..."; }

            try {
                const response = await fetch(syncReadUrl(target2));
                const result = await safeParseJSON(response);
                handleMissingTab(result);
                let cloudList = [];
                if (result && result.status === "success" && result.data && Array.isArray(result.data.transactions)) {
                    cloudList = result.data.transactions.map(tx => ({ ...tx, timestamp: tx.timestamp || new Date(tx.date).getTime() }));
                } else { throw new Error('Unexpected response from Google Sheets API.'); }

                /*
                 * Manual sync:
                 * - Transactions are merged with the cloud.
                 * - Reconcile settings remain LOCAL and are uploaded to the cloud.
                 *
                 * This is intentional. If the user just changed the toggle to OFF,
                 * manual sync must not download the old cloud value and overwrite
                 * that local change before it is uploaded.
                 */
                state.transactions = mergeWithCloud(
                    state.transactions,
                    cloudList
                );
                
                state.reconcileEnabled = normalizeBooleanSetting(
                    state.reconcileEnabled,
                    true
                );
                
                state.lastCheckedDate = normalizeReconcileDate(
                    state.lastCheckedDate
                ) || '';
                
                state.lastSyncTimestamp = Date.now();
                
                saveState();

                await fetch(target2.url, {
                    method: 'POST',
                    mode: 'no-cors',
                    cache: 'no-cache',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(syncWriteBody(target2))
                });
                state.lastSyncTime = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ', Today';
                saveState();
                // Every other profile also gets synced to its own tab.
                const others = await syncAllProfilesWithDiscovery(state.activeProfileId);
                const othersOk = others.filter(o => o.synced).length;
                const failedOthers = others.length - othersOk;
                updateStatus('connected', 'Cloud Connected');
                renderApp();
                if (failedOthers === 0) {
                    showModal('success', 'Synchronization Successful', `All ${1 + othersOk} profile${(1 + othersOk) === 1 ? '' : 's'} synchronized with Google Sheets.`);
                } else {
                    showModal('error', 'Partial Sync', `${1 + othersOk} profile${(1 + othersOk) === 1 ? '' : 's'} synced, but ${failedOthers} ${failedOthers === 1 ? 'could' : 'could'} not be reached. Your offline data remains safe.`);
                }
            } catch (err) {
                updateStatus('offline', 'Offline');
                showModal('error', 'Sync Interrupted', err.message || 'Cloud connection timed out. Your offline data remains safe.');
            }
            if (syncBtnIcon && syncBtnText) { syncBtnIcon.classList.remove('animate-spin'); syncBtnText.innerText = "Sync Data with Google Sheets"; }
        }

        // Core Render loop
        function renderApp() {
            lfApplyCategoryVisibility();
            migrateImportAndLearning();
            updateReconcileUI();
            const reconcileInput = document.getElementById("reconcile-date");

            // ALWAYS set reconcile date from state - never let it be empty if we have a value
            if (reconcileInput) {
                const dateToSet = state.lastCheckedDate || '';
                reconcileInput.value = dateToSet;
            }

            const auditQueueText = document.getElementById('audit-queue-text');
            if (auditQueueText) {
                auditQueueText.innerText = state.lastCheckedDate ? `${getNextDayFormatted(state.lastCheckedDate)} ➔ Today` : "Select benchmark checked date";
            }

            const dateRangeFilter = document.getElementById('date-range-filter');
            const filterMonth = document.getElementById('filter-month');
            const filterYear = document.getElementById('filter-year');
            const filterFromDate = document.getElementById('filter-from-date');
            const filterToDate = document.getElementById('filter-to-date');
            const searchTx = document.getElementById('search-tx');

            // Check if date range is visible
            const isRangeMode = dateRangeFilter && !dateRangeFilter.classList.contains('hidden');

            if (isRangeMode) {
                state.filterFromDate = filterFromDate ? filterFromDate.value : '';
                state.filterToDate = filterToDate ? filterToDate.value : '';
            } else {
                state.selectedMonth = filterMonth ? filterMonth.value : 'all';
                state.selectedYear = filterYear ? filterYear.value : '';
            }

            state.searchQuery = searchTx ? searchTx.value.toLowerCase().trim() : '';



            // Enhanced search: date, description, AND amount
            const filtered = state.transactions.filter(tx => {
                const txDate = new Date(tx.date);
                const txYear = txDate.getFullYear().toString();
                const txMonth = txDate.getMonth().toString();

                let matchesDate = true;

                if (isRangeMode) {
                    // Date range filtering
                    if (state.filterFromDate && tx.date < state.filterFromDate) matchesDate = false;
                    if (state.filterToDate && tx.date > state.filterToDate) matchesDate = false;
                } else {
                    // Month/Year filtering
                    const matchesMonth = state.selectedMonth === 'all' || state.selectedMonth === txMonth;
                    const matchesYear = state.selectedYear === '' || state.selectedYear === txYear;
                    matchesDate = matchesMonth && matchesYear;
                }

                const matchesType = state.typeFilter === 'all' || state.typeFilter === tx.type;

                // Search across description, date, and amount
                let matchesSearch = true;
                if (state.searchQuery) {
                    const q = state.searchQuery;
                    const descMatch = tx.description.toLowerCase().includes(q);
                    const dateMatch = tx.date.includes(q) ||
                        new Date(tx.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }).toLowerCase().includes(q);
                    const amtMatch = tx.amount.toString().includes(q) || formatCurrency(tx.amount).toLowerCase().includes(q);
                    matchesSearch = descMatch || dateMatch || amtMatch;
                }

                let matchesAudit = true;
                if (state.reconcileEnabled !== false && state.showUncheckedOnly && state.lastCheckedDate) {
                    matchesAudit = tx.date > state.lastCheckedDate;
                }

                return matchesDate && matchesType && matchesSearch && matchesAudit;
            });

            // Carry Forward Calculations
            let carryoverBalance = 0;
            let totalReceivedThisMonth = 0;
            let totalPaymentsThisMonth = 0;

            const receivedCardTitle = document.getElementById('received-card-title');
            const paymentsCardTitle = document.getElementById('payments-card-title');

            if (isRangeMode) {
                // Date range mode
                carryoverBalance = 0;
                const fromLabel = state.filterFromDate ? new Date(state.filterFromDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : 'Start';
                const toLabel = state.filterToDate ? new Date(state.filterToDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : 'Today';
                if (receivedCardTitle) receivedCardTitle.innerText = `Received (${fromLabel} - ${toLabel})`;
                if (paymentsCardTitle) paymentsCardTitle.innerText = `Payments (${fromLabel} - ${toLabel})`;

                state.transactions.forEach(tx => {
                    let includeInRange = true;
                    if (state.filterFromDate && tx.date < state.filterFromDate) includeInRange = false;
                    if (state.filterToDate && tx.date > state.filterToDate) includeInRange = false;

                    if (includeInRange) {
                        if (tx.type === 'Receive') totalReceivedThisMonth += tx.amount;
                        else totalPaymentsThisMonth += tx.amount;
                    }
                });
            } else if (state.selectedMonth === 'all') {
                carryoverBalance = 0;
                if (receivedCardTitle) receivedCardTitle.innerText = "Total Received (All Time)";
                if (paymentsCardTitle) paymentsCardTitle.innerText = "Total Payments (All Time)";
                state.transactions.forEach(tx => {
                    const txYear = new Date(tx.date).getFullYear().toString();
                    if (state.selectedYear === '' || state.selectedYear === txYear) {
                        if (tx.type === 'Receive') totalReceivedThisMonth += tx.amount;
                        else totalPaymentsThisMonth += tx.amount;
                    }
                });
            } else {
                const targetYear = parseInt(state.selectedYear, 10) || new Date().getFullYear();
                const targetMonth = parseInt(state.selectedMonth);
                const monthName = [
                    "January","February","March","April","May","June",
                    "July","August","September","October","November","December"
                ][targetMonth];

                if (receivedCardTitle)
                    receivedCardTitle.innerText = `Received (${monthName} ${targetYear})`;

                if (paymentsCardTitle)
                    paymentsCardTitle.innerText = `Payments (${monthName} ${targetYear})`;
                const startOfCurrentMonth = new Date(targetYear, targetMonth, 1);
                state.transactions.forEach(tx => {
                    const txDate = new Date(tx.date);
                    if (txDate < startOfCurrentMonth) {
                        if (tx.type === 'Receive') carryoverBalance += tx.amount; else carryoverBalance -= tx.amount;
                    } else if (txDate.getFullYear() === targetYear && txDate.getMonth() === targetMonth) {
                        if (tx.type === 'Receive') totalReceivedThisMonth += tx.amount; else totalPaymentsThisMonth += tx.amount;
                    }
                });
            }

            const netBalanceThisMonth = totalReceivedThisMonth - totalPaymentsThisMonth;
            const totalCumulativeBalance = carryoverBalance + netBalanceThisMonth;

            const totalReceivedElem = document.getElementById('total-received');
            const totalPaymentsElem = document.getElementById('total-payments');
            const totalBalanceElem = document.getElementById('total-balance');
            // Counting animation: animate each metric from its previous rendered
            // value up/down to the new one (0 → N on first load), then pop.
            if (totalReceivedElem) animateValue(totalReceivedElem, totalReceivedThisMonth);
            if (totalPaymentsElem) animateValue(totalPaymentsElem, totalPaymentsThisMonth);
            if (totalBalanceElem) animateValue(totalBalanceElem, totalCumulativeBalance);

            const balanceCard = document.getElementById('balance-card');
            const balanceSub = document.getElementById('balance-subtext');
            if (balanceCard) {
                const balanceTone = totalCumulativeBalance > 0
                    ? 'green'
                    : totalCumulativeBalance < 0
                        ? 'red'
                        : 'zero';

                balanceCard.className =
                    `lf-card lf-requested-glow lf-tilt lf-tone-${balanceTone} p-6 rounded-2xl flex items-center justify-between transition-all duration-300 ` +
                    (balanceTone === 'green'
                        ? 'bg-emerald-600 text-white border-0'
                        : balanceTone === 'red'
                            ? 'bg-rose-600 text-white border-0'
                            : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-100 dark:border-slate-700 ');

                const balanceSubClass = balanceTone === 'zero'
                    ? 'text-slate-500 dark:text-slate-400'
                    : 'text-white/80';
                balanceSub.className = `text-xs ${balanceSubClass} font-medium mt-1`;
            }
            if (balanceSub) {
                if (isRangeMode) {
                    balanceSub.innerText = totalCumulativeBalance >= 0 ? "Net positive for selected range" : "Net deficit for selected range";
                } else if (state.selectedMonth === 'all') {
                    balanceSub.innerText = totalCumulativeBalance >= 0 ? "Overall positive balance" : "Overall deficit balance";
                } else {
                    const formattedCarry = formatCurrency(Math.abs(carryoverBalance));
                    balanceSub.innerText = `Includes ${carryoverBalance >= 0 ? '+' : '-'}${formattedCarry} carried forward from previous months`;
                }
            }

            // Render Table
            const tbody = document.getElementById('tx-tbody');
            const emptyState = document.getElementById('empty-state');
            if (tbody && emptyState) {
                tbody.innerHTML = '';
                // Drop selection ids that no longer exist (deleted elsewhere).
                state.selectedTx = state.selectedTx.filter(id => state.transactions.some(t => t.id === id));
                filtered.sort(compareForDisplay);
                const txCountElem = document.getElementById('tx-count');
                if (txCountElem) txCountElem.innerText = `${filtered.length} Record${filtered.length !== 1 ? 's' : ''}`;

                const bulkBar = document.getElementById('bulk-actions-bar');
                const bulkLabel = document.getElementById('bulk-selected-label');
                const selectAllCheck = document.getElementById('select-all-check');
                if (bulkBar) bulkBar.classList.toggle('hidden', state.selectedTx.length === 0);
                if (bulkLabel) bulkLabel.innerText = state.selectedTx.length + ' selected';
                if (selectAllCheck) {
                    const visibleIds = filtered.map(t => t.id);
                    const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => state.selectedTx.includes(id));
                    selectAllCheck.checked = allVisibleSelected;
                }

                if (filtered.length === 0) {
                    emptyState.classList.remove('hidden');
                } else {
                    emptyState.classList.add('hidden');
                    filtered.forEach((tx, i) => {
                        const isSelected = state.selectedTx.includes(tx.id);
                        const row = document.createElement('tr');
                        row.className = (isSelected ? "bg-amber-50/60 dark:bg-amber-950/20 " : "") + "lf-row lf-tx-row border-b border-slate-100 dark:border-slate-700 transition-colors duration-150";
                        row.dataset.txId = String(tx.id);
                        row.setAttribute('aria-expanded', 'false');
                        // Staggered spring entrance
                        row.style.animationDelay = Math.min(i, 16) * 24 + 'ms';

                        const formattedDate = new Date(tx.date).toLocaleDateString('en-IN', { month: 'short', day: 'numeric', year: 'numeric' });
                        const isIncome = tx.type === 'Receive';
                        const amountClass = isIncome
                            ? 'text-emerald-600 dark:text-emerald-400 font-bold lf-amount-green'
                            : 'text-rose-600 dark:text-rose-400 font-bold lf-amount-red';
                        const prefix = isIncome ? '+' : '-';
                        let isReconciled = state.lastCheckedDate && tx.date <= state.lastCheckedDate;
                        const auditBadge = isReconciled
                            ? `<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-100 dark:border-emerald-900/40">Verified</span>`
                            : `<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-400 border border-amber-200/50 dark:border-amber-900/30">Pending</span>`;

                        const categoryName = tx.category || '';
            const categoryColor = categoryName ? getCategoryColor(categoryName) : '';
            const categoryDisplay = categoryName
                ? `<span class="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium" style="background: ${categoryColor}20; color: ${categoryColor}; border: 1px solid ${categoryColor}40;">${escapeHTML(categoryName)}</span>`
                : '<span class="text-slate-300 dark:text-slate-600 text-[10px]">—</span>';

            row.innerHTML = `
                            <td class="lf-tbl-check">
                                <input type="checkbox" class="row-check w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 border-slate-300 dark:bg-slate-900 dark:border-slate-600" data-id="${tx.id}" onclick="event.stopPropagation()" onchange="toggleTxSelect('${tx.id}', this.checked)" ${isSelected ? 'checked' : ''}>
                            </td>
                            <td class="lf-tx-date-cell text-slate-400 dark:text-slate-300 text-xs sm:text-sm whitespace-nowrap text-center">${formattedDate}</td>
                            <td class="lf-tbl-status whitespace-nowrap">${auditBadge}</td>
                            <td class="lf-tbl-type">
                                <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold ${isIncome ? 'bg-emerald-100/70 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-400' : 'bg-rose-100/70 dark:bg-rose-950/60 text-rose-800 dark:text-rose-400'}">
                                    ${isIncome ? 'In' : 'Out'}
                                </span>
                            </td>
                            <td data-sort="description" class="text-xs sm:text-sm">
                                <div class="font-semibold text-slate-800 dark:text-slate-200 leading-snug text-center" title="${escapeHTML(tx.description)}">${escapeHTML(tx.description)}</div>
                            </td>
                            <td data-sort="category" class="lf-tbl-category text-center whitespace-nowrap">
                                ${categoryDisplay}
                            </td>
                            <td class="lf-tbl-amount text-xs sm:text-sm ${amountClass} whitespace-nowrap text-center">
                                <span>${prefix}${formatCurrency(tx.amount)}</span>
                            </td>
                            <td class="lf-tbl-action whitespace-nowrap">
                                <span>
                                <button onclick="event.stopPropagation(); editTransaction('${tx.id}')" class="lf-icon-btn text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 p-1.5 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950/50 transition-colors inline-flex items-center mr-1" title="Edit record">
                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="w-4 h-4"><path stroke-linecap="round" stroke-linejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10" /></svg>
                                </button>
                                <button onclick="event.stopPropagation(); deleteTransaction('${tx.id}')" class="lf-icon-btn text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors inline-flex items-center" title="Delete record">
                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="w-4 h-4"><path stroke-linecap="round" stroke-linejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" /></svg>
                                </button>
                                </span>
                            </td>
                        `;
                        
                        // Use a single clean click handler on the row
                        row.addEventListener('click', (event) => {
                            if (event.target.closest('button, input, select, textarea, a, label')) return;
                            openMobileTransactionDetails(tx.id);
                        });
                        tbody.appendChild(row);
                    });
                }

             requestAnimationFrame(() => {
                    updateTransactionAmountScrolling();
                });
            }
            updateDiagnosticsDisplay();
            updateSortIndicators();
            applyDateValueOverlays();
            // Keep the per-profile balances in the switcher fresh after every
            // render (add/edit/delete/import/undo/sync all funnel through here).
            renderProfileSwitcher();
            window.refreshLedgerFlowPeriodSelects?.();
            // Recalculate description column width now that table is laid out
            if (typeof resizeTableDescCol === 'function') resizeTableDescCol();
        }

        // Safe date formatter for popup & details
        function formatDisplayDate(rawDate) {
            if (!rawDate) return '—';
            let d = new Date(rawDate);
            if (isNaN(d.getTime()) && typeof rawDate === 'string') {
                const clean = rawDate.split('T')[0].replace(/-/g, '/');
                d = new Date(clean);
            }
            if (isNaN(d.getTime())) return String(rawDate);
            return d.toLocaleDateString('en-IN', {
                day: 'numeric',
                month: 'short',
                year: 'numeric'
            });
        }

        // Mobile transaction details popup
        window.openMobileTransactionDetails = function openMobileTransactionDetails(id) {
            const tx = state.transactions.find(t => String(t.id) === String(id));
            if (!tx) return;

            let modal = document.getElementById('mobile-tx-details-modal');
            let content = document.getElementById('mobile-tx-details-content');

            if (!modal || !content) {
                modal = document.createElement('div');
                modal.id = 'mobile-tx-details-modal';
                modal.className = 'lf-mobile-detail-modal';
                modal.setAttribute('role', 'dialog');
                modal.setAttribute('aria-modal', 'true');
                
                modal.onclick = function(e) {
                    if (e.target === modal) {
                        closeMobileTransactionDetails();
                    }
                };

                modal.innerHTML = '<div class="lf-mobile-detail-sheet" onclick="event.stopPropagation()"><div id="mobile-tx-details-content"></div></div>';
                document.body.appendChild(modal);
                requestAnimationFrame(() => {
                    updateMobileDetailAmountScrolling();
                });
                content = modal.querySelector('#mobile-tx-details-content');
            }

            content = modal.querySelector('#mobile-tx-details-content');

            const esc = (value) => {
                const div = document.createElement('div');
                div.textContent = value == null ? '' : String(value);
                return div.innerHTML;
            };

            const typeLabel = tx.type === 'Receive' ? 'Received' : 'Payment';
            const prefix = tx.type === 'Receive' ? '+' : '-';
            const amount = Number(tx.amount || 0).toLocaleString('en-IN', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            });

            const dateText = formatDisplayDate(tx.date);

            const reconcileOn = state.reconcileEnabled !== false;
            const reconciled = Boolean(
                reconcileOn &&
                state.lastCheckedDate &&
                tx.date <= state.lastCheckedDate
            );

            const status = reconcileOn
                ? (reconciled ? 'Verified' : 'Pending')
                : 'Not applicable';

            content.innerHTML = `
                <div class="lf-mobile-detail-header">
                    <div>
                        <p class="lf-mobile-detail-kicker">Transaction Details</p>
                        <h3>${esc(typeLabel)}</h3>
                    </div>
                    <button type="button"
                            class="lf-mobile-detail-close"
                            aria-label="Close"
                            onclick="closeMobileTransactionDetails()">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 6l12 12M18 6L6 18"/>
                        </svg>
                    </button>
                </div>

                <div class="lf-mobile-detail-amount ${tx.type === 'Receive' ? 'income' : 'expense'}">
                    <span class="lf-mobile-detail-amount-content">
                        ${prefix}₹${amount}
                    </span>
                </div>

                <div class="lf-mobile-detail-grid">
                    <div class="lf-mobile-detail-item">
                        <span>Date</span>
                        <strong>${esc(dateText)}</strong>
                    </div>
                    <div class="lf-mobile-detail-item">
                        <span>Type</span>
                        <strong>${esc(typeLabel)}</strong>
                    </div>
                    <div class="lf-mobile-detail-item lf-mobile-category-detail">
                        <span>Category</span>
                        <strong>${esc(tx.category || 'Uncategorised')}</strong>
                    </div>
                    ${reconcileOn ? `
                    <div class="lf-mobile-detail-item">
                        <span>Status</span>
                        <strong>${esc(status)}</strong>
                    </div>` : ''}
                    <div class="lf-mobile-detail-item lf-mobile-detail-description">
                        <span>Description</span>
                        <strong>${esc(tx.description || 'No description')}</strong>
                    </div>
                </div>

                <div class="lf-mobile-detail-actions">
                    <button type="button"
                            onclick="closeMobileTransactionDetails(); editTransaction('${esc(tx.id)}')">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M12 20h9"/>
                            <path stroke-linecap="round" stroke-linejoin="round" d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z"/>
                        </svg>
                        Edit
                    </button>
                    <button type="button"
                            onclick="closeMobileTransactionDetails(); deleteTransaction('${esc(tx.id)}')">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="m3 6 3 0m0 0h12m-9 0V4h4v2m-7 0 1 14h6l1-14"/>
                        </svg>
                        Delete
                    </button>
                </div>
            `;

            modal.classList.remove('hidden');
            modal.setAttribute('aria-hidden', 'false');
            document.body.classList.add('lf-mobile-modal-open');
        };

        window.closeMobileTransactionDetails = function closeMobileTransactionDetails() {
            const modal = document.getElementById('mobile-tx-details-modal');
            if (!modal) return;
            modal.classList.add('hidden');
            modal.setAttribute('aria-hidden', 'true');
            document.body.classList.remove('lf-mobile-modal-open');
        };

        // ============================================================
        // FEATURE 11: CONFLICT RESOLUTION MODAL
        // ============================================================
        function showConflictModal(conflicts, profileId, onResolve) {
            const modal = document.getElementById('conflict-modal');
            const content = document.getElementById('conflict-modal-content');
            if (!modal || !content) return;

            if (!conflicts || !conflicts.length) {
                closeConflictModal();
                return;
            }

            const conflict = conflicts[0];
            const localTx = conflict.local;
            const cloudTx = conflict.cloud;
            const criticalFields = conflict.criticalFields;

            const formatDate = (dateStr) => {
                if (!dateStr) return '—';
                const d = new Date(dateStr + 'T00:00:00');
                return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
            };

            const formatAmount = (amt) => {
                return '₹' + Number(amt || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            };

            const fieldLabels = {
                amount: 'Amount',
                type: 'Type',
                date: 'Date',
                description: 'Description'
            };

            content.innerHTML = `
                <div class="lf-mobile-detail-header">
                    <div>
                        <p class="lf-mobile-detail-kicker">Conflict Detected</p>
                        <h3>${conflicts.length} conflict${conflicts.length > 1 ? 's' : ''} need resolution</h3>
                    </div>
                    <button type="button" class="lf-mobile-detail-close" aria-label="Close" onclick="closeConflictModal()">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 6l12 12M18 6L6 18"/>
                        </svg>
                    </button>
                </div>

                <div class="lf-mobile-detail-grid">
                    <div class="lf-mobile-detail-item">
                        <span>Transaction ID</span>
                        <strong>${localTx.id.slice(0, 8)}...</strong>
                    </div>
                    <div class="lf-mobile-detail-item">
                        <span>Remaining conflicts</span>
                        <strong>${conflicts.length}</strong>
                    </div>
                </div>

                <div class="space-y-4">
                    ${criticalFields.map(field => `
                        <div class="lf-conflict-field rounded-xl border border-slate-200 dark:border-slate-700 p-4">
                            <div class="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">${fieldLabels[field] || field}</div>
                            <div class="grid grid-cols-3 gap-3">
                                <div class="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                                    <div class="text-[10px] font-bold text-slate-400 uppercase">Local (Yours)</div>
                                    <div class="mt-1 font-semibold text-slate-900 dark:text-white">
                                        ${field === 'amount' ? formatAmount(localTx[field]) :
                                          field === 'type' ? localTx[field] :
                                          field === 'date' ? formatDate(localTx[field]) :
                                          localTx[field] || '—'}
                                    </div>
                                </div>
                                <div class="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-center">
                                    <svg class="w-5 h-5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M6 12L18 12M12 6l0 12"/></svg>
                                </div>
                                <div class="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                                    <div class="text-[10px] font-bold text-slate-400 uppercase">Cloud (Theirs)</div>
                                    <div class="mt-1 font-semibold text-slate-900 dark:text-white">
                                        ${field === 'amount' ? formatAmount(cloudTx[field]) :
                                          field === 'type' ? cloudTx[field] :
                                          field === 'date' ? formatDate(cloudTx[field]) :
                                          cloudTx[field] || '—'}
                                    </div>
                                </div>
                            </div>
                        </div>
                    `).join('')}

                    ${conflict.criticalFields.includes('description') ? '' : `
                        <div class="lf-conflict-field rounded-xl border border-slate-200 dark:border-slate-700 p-4">
                            <div class="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">Description (non-critical)</div>
                            <div class="grid grid-cols-3 gap-3">
                                <div class="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                                    <div class="text-[10px] font-bold text-slate-400 uppercase">Local</div>
                                    <div class="mt-1 font-semibold text-slate-900 dark:text-white truncate">${localTx.description || '—'}</div>
                                </div>
                                <div class="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-center">
                                    <svg class="w-5 h-5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M6 12L18 12M12 6l0 12"/></svg>
                                </div>
                                <div class="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                                    <div class="text-[10px] font-bold text-slate-400 uppercase">Cloud</div>
                                    <div class="mt-1 font-semibold text-slate-900 dark:text-white truncate">${cloudTx.description || '—'}</div>
                                </div>
                            </div>
                        </div>
                    `}
                </div>

                <div class="lf-mobile-detail-actions">
                    <button type="button" onclick="resolveConflictChoice('local')" class="lf-cta bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 px-4 rounded-xl text-sm flex-1">
                        Keep Mine
                    </button>
                    <button type="button" onclick="resolveConflictChoice('cloud')" class="lf-cta bg-slate-800 hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600 text-white font-bold py-2.5 px-4 rounded-xl text-sm flex-1">
                        Keep Theirs
                    </button>
                    <button type="button" onclick="resolveConflictChoice('both')" class="lf-cta bg-amber-600 hover:bg-amber-700 text-white font-bold py-2.5 px-4 rounded-xl text-sm flex-1">
                        Keep Both
                    </button>
                </div>
            `;

            window.currentConflictResolution = {
                conflicts,
                profileId,
                currentIndex: 0,
                onResolve
            };

            modal.classList.remove('hidden');
            modal.setAttribute('aria-hidden', 'false');
            document.body.classList.add('lf-mobile-modal-open');
        }

        window.closeConflictModal = function closeConflictModal() {
            const modal = document.getElementById('conflict-modal');
            if (!modal) return;
            modal.classList.add('hidden');
            modal.setAttribute('aria-hidden', 'true');
            document.body.classList.remove('lf-mobile-modal-open');
            window.currentConflictResolution = null;
        };

        window.resolveConflictChoice = async function resolveConflictChoice(choice) {
            const state = window.currentConflictResolution;
            if (!state) return;

            const { conflicts, profileId, currentIndex, onResolve } = state;
            const conflict = conflicts[currentIndex];

            try {
                // Call the auto-cloud.js resolveConflict function
                const result = await resolveConflict(profileId, conflict, choice);

                if (result.status === 'success') {
                    // Move to next conflict or finish
                    if (currentIndex + 1 < conflicts.length) {
                        state.currentIndex++;
                        showConflictModal(conflicts.slice(currentIndex + 1), profileId, onResolve);
                    } else {
                        closeConflictModal();
                        if (onResolve) onResolve(true);
                        showModal('success', 'Conflicts Resolved', 'All conflicts have been resolved and synced.');
                    }
                } else {
                    showModal('error', 'Resolution Failed', result.message || 'Could not resolve conflict.');
                }
            } catch (err) {
                console.error('Conflict resolution error:', err);
                showModal('error', 'Resolution Failed', err.message || 'Could not resolve conflict.');
            }
        };

        // ============================================================
        // FEATURE 11: SYNC LOG VIEWER
        // ============================================================
        async function showSyncLogModal(profileId) {
            const modal = document.getElementById('sync-log-modal');
            const content = document.getElementById('sync-log-modal-content');
            if (!modal || !content) return;

            content.innerHTML = `
                <div class="lf-mobile-detail-header">
                    <div>
                        <p class="lf-mobile-detail-kicker">Sync History</p>
                        <h3 class="text-sm font-semibold" style="font-size: 14px !important; line-height: 1.35;">Recent sync activity</h3>
                    </div>
                    <button type="button" class="lf-mobile-detail-close" aria-label="Close" onclick="closeSyncLogModal()">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 6l12 12M18 6L6 18"/>
                        </svg>
                    </button>
                </div>
                <div class="lf-mobile-detail-grid">
                    <div class="lf-mobile-detail-item lf-sync-log-loading" style="grid-column: 1 / -1;">
                        <div class="flex items-center justify-center gap-2 text-slate-500">
                            <svg class="animate-spin h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle class="opacity-25" cx="12" cy="12" r="10" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path></svg>
                            <span>Loading sync log...</span>
                        </div>
                    </div>
                </div>
            `;

            modal.classList.remove('hidden');
            modal.setAttribute('aria-hidden', 'false');
            document.body.classList.add('lf-mobile-modal-open');

            try {
                const log = await fetchSyncLog(profileId);
                renderSyncLog(log, content);
            } catch (err) {
                console.error('Failed to load sync log:', err);
                content.innerHTML += `
                    <div class="lf-mobile-detail-grid">
                        <div class="lf-mobile-detail-item lf-sync-log-error" style="grid-column: 1 / -1;">
                            <div class="text-center text-rose-600 dark:text-rose-400 p-4">
                                Failed to load sync log: ${err.message}
                            </div>
                        </div>
                    </div>
                `;
            }
        }

        function renderSyncLog(log, content) {
            if (!log || !log.length) {
                content.innerHTML = `
                    <div class="lf-mobile-detail-header">
                        <div>
                            <p class="lf-mobile-detail-kicker">Sync History</p>
                            <h3 class="text-sm font-semibold" style="font-size: 14px !important; line-height: 1.35;">Recent sync activity</h3>
                        </div>
                        <button type="button" class="lf-mobile-detail-close" aria-label="Close" onclick="closeSyncLogModal()">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path stroke-linecap="round" stroke-linejoin="round" d="M6 6l12 12M18 6L6 18"/>
                            </svg>
                        </button>
                    </div>
                    <div class="lf-mobile-detail-grid">
                        <div class="lf-mobile-detail-item" style="grid-column: 1 / -1; text-align: center; padding: 2rem;">
                            <svg class="mx-auto h-12 w-12 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.5">
                                <path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285Z"/>
                            </svg>
                            <p class="mt-3 text-slate-500 dark:text-slate-400">No sync history yet</p>
                            <p class="text-xs text-slate-400 dark:text-slate-500 mt-1">Sync activity will appear here after your first synchronization.</p>
                        </div>
                    </div>
                `;
                return;
            }

            const eventIcons = {
                sync_started: { icon: 'sync', color: 'text-sky-600 dark:text-sky-400', label: 'Sync Started' },
                sync_completed: { icon: 'check', color: 'text-emerald-600 dark:text-emerald-400', label: 'Sync Completed' },
                sync_failed: { icon: 'error', color: 'text-rose-600 dark:text-rose-400', label: 'Sync Failed' },
                conflict_resolved: { icon: 'merge', color: 'text-amber-600 dark:text-amber-400', label: 'Conflict Resolved' },
                offline_queue_flushed: { icon: 'upload', color: 'text-violet-600 dark:text-violet-400', label: 'Offline Queue Flushed' }
            };

            const eventIconSVGs = {
                sync: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99"/></svg>',
                check: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="m4.5 12.75 6 6 9-13.5"/></svg>',
                error: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0Zm-9 3.75h.008v.008H12v-.008Z"/></svg>',
                merge: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v6m3-3H9m12 0a9 9 0 10-18 0 9 9 0 0018 0Z"/></svg>',
                upload: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12M12 16.5V3"/></svg>'
            };

            content.innerHTML = `
                <div class="lf-mobile-detail-header">
                    <div>
                        <p class="lf-mobile-detail-kicker">Sync History</p>
                        <h3>${log.length} recent event${log.length !== 1 ? 's' : ''}</h3>
                    </div>
                    <button type="button" class="lf-mobile-detail-close" aria-label="Close" onclick="closeSyncLogModal()">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 6l12 12M18 6L6 18"/>
                        </svg>
                    </button>
                </div>
                <div class="lf-sync-log-list space-y-2 max-h-[60vh] overflow-y-auto">
                    ${log.map(entry => {
                        const eventInfo = eventIcons[entry.event] || { icon: 'sync', color: 'text-slate-600 dark:text-slate-400', label: entry.event };
                        const time = new Date(entry.timestamp).toLocaleString('en-IN', {
                            day: '2-digit', month: 'short', year: 'numeric',
                            hour: '2-digit', minute: '2-digit', second: '2-digit'
                        });
                        const details = entry.details || {};
                        let detailText = '';
                        if (details.recordsSynced) detailText += `${details.recordsSynced} records synced. `;
                        if (details.conflicts) detailText += `${details.conflicts} conflict${details.conflicts !== 1 ? 's' : ''} resolved. `;
                        if (details.error) detailText += `Error: ${details.error}. `;
                        if (entry.durationMs) detailText += `(${entry.durationMs}ms)`;

                        return `
                            <div class="lf-sync-log-entry flex items-start gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                                <div class="${eventInfo.color} flex-shrink-0 w-10 h-10 rounded-lg flex items-center justify-center bg-opacity-10">
                                    ${eventIconSVGs[eventInfo.icon] || eventIconSVGs.sync}
                                </div>
                                <div class="flex-1 min-w-0">
                                    <div class="flex items-center gap-2">
                                        <span class="font-semibold text-slate-900 dark:text-white text-sm">${eventInfo.label}</span>
                                        <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">${time}</span>
                                    </div>
                                    ${detailText ? `<p class="mt-1 text-xs text-slate-500 dark:text-slate-400 truncate">${detailText}</p>` : ''}
                                    ${details.profileId ? `<p class="mt-1 text-[10px] text-slate-400 dark:text-slate-500 font-mono">${details.profileId.slice(0, 8)}...</p>` : ''}
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            `;
        }

        window.closeSyncLogModal = function closeSyncLogModal() {
            const modal = document.getElementById('sync-log-modal');
            if (!modal) return;
            modal.classList.add('hidden');
            modal.setAttribute('aria-hidden', 'true');
            document.body.classList.remove('lf-mobile-modal-open');
        };

        // Clean event listener handling single-click row expansion and instant background dismissal
        document.addEventListener('click', function(event) {
            const modal = document.getElementById('mobile-tx-details-modal');
            const isModalOpen = modal && !modal.classList.contains('hidden');

            // If the popup is open:
            if (isModalOpen) {
                const sheet = modal.querySelector('.lf-mobile-detail-sheet');
                // If the click is outside the white popup card, just close it and stop everything else
                if (sheet && !sheet.contains(event.target)) {
                    event.preventDefault();
                    event.stopPropagation();
                    event.stopImmediatePropagation();
                    closeMobileTransactionDetails();
                }
                return; // Stop execution here so it never triggers a row behind it
            }

            // If the popup is closed, handle row clicks instantly
            if (event.target.closest('button, input, select, textarea, a, label')) return;
            const row = event.target.closest('.lf-tx-row[data-tx-id]');
            if (!row) return;

            openMobileTransactionDetails(row.dataset.txId);
        }, true);

        // Edit Transaction (uses normalizeReconcileDate to correctly convert ISO timestamps to local calendar dates)
        function editTransaction(id) {
            const tx = state.transactions.find(t => String(t.id) === String(id));
            if (!tx) return;
            editingId = id;
            
            const txDateInput = document.getElementById('tx-date');
            if (txDateInput) {
                // Convert ISO timestamp string to the correct local YYYY-MM-DD date
                const cleanDate = normalizeReconcileDate(tx.date) || (tx.date ? tx.date.split('T')[0] : '');
                
                txDateInput.value = cleanDate;
                txDateInput.setAttribute('value', cleanDate);
                
                // Remove any lingering mobile overlay span so the native input shows cleanly
                const parent = txDateInput.parentElement;
                if (parent) {
                    const overlay = parent.querySelector('.lf-date-overlay');
                    if (overlay) overlay.remove();
                    txDateInput.classList.remove('lf-overlay-on');
                }
            }

            const typeRadio = document.querySelector(`input[name="tx-type"][value="${tx.type}"]`);
            if (typeRadio) { typeRadio.checked = true; toggleTypeUI(tx.type); }
            
            const txDescInput = document.getElementById('tx-description');
            const txAmountInput = document.getElementById('tx-amount');
            if (txDescInput) txDescInput.value = tx.description;
            if (txAmountInput) txAmountInput.value = tx.amount;
            const categoryInput=document.getElementById('tx-category'); if(categoryInput)categoryInput.value=tx.category||''; lfSyncCategoryPicker();
            const tagsInput=document.getElementById('tx-tags'); if(tagsInput)tagsInput.value=tx.tags||'';
            
            const formTitle = document.getElementById('form-title');
            const formSubmitBtn = document.getElementById('form-submit-btn');
            if (formTitle) formTitle.innerText = "Edit Transaction";
            if (formSubmitBtn) {
                formSubmitBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor" class="w-5 h-5"><path stroke-linecap="round" stroke-linejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10" /></svg> Update Transaction`;
            }
            const txForm = document.getElementById('transaction-form');
            if (txForm) txForm.scrollIntoView({ behavior: 'smooth' });
        }

        // Reports & Analytics doughnut entrance animation.
        // Uses Chart.js native doughnut animation so the ring grows from 0% to
        // 100% around the circle while scaling up smoothly on every viewport.
        const reportsDoughnutEntrancePlugin = {
            id: 'ledgerFlowReportsDoughnutEntrance',
            beforeDestroy(chart) {
                if (chart.$ledgerFlowEntranceFrame) {
                    cancelAnimationFrame(chart.$ledgerFlowEntranceFrame);
                    chart.$ledgerFlowEntranceFrame = null;
                }
            }
        };

        // Reports & Analytics — independent filters + multiple report views.
        function setReportType(type) {
            const valid = ['overview', 'income-expense', 'cash-flow', 'categories', 'top-transactions'];
            activeReportType = valid.includes(type) ? type : 'overview';
            setReportTypeButtonOnly();
            renderReportsAnalytics();
        }

        function setReportTypeButtonOnly() {
            document.querySelectorAll('.report-type-btn').forEach(button => {
                const selected = button.dataset.reportType === activeReportType;
                button.classList.toggle('bg-emerald-600', selected);
                button.classList.toggle('text-white', selected);
                button.classList.toggle('border-emerald-600', selected);
                button.setAttribute('aria-selected', selected ? 'true' : 'false');
            });
        }

        // Reports use the exact same date/period context as the dashboard.
        function getFilteredReportTransactions() {
            // Reports intentionally do not inherit the dashboard's filter state.
            // Their controls are independent so All Time / Month View / Date Range
            // can be switched in any order without renderApp() resetting them.
            const rangeMode = reportFilterMode === 'range';
            const selectedMonth = String(reportMonth ?? '');
            const selectedYear = String(reportYear ?? '');
            const from = String(reportFromDate ?? '');
            const to = String(reportToDate ?? '');

            const normalizedFrom = reportNormalizeDate(from);
            const normalizedTo = reportNormalizeDate(to);

            return state.transactions.filter(tx => {
                const normalizedDate = reportNormalizeDate(tx.date);
                if (!normalizedDate) return false;

                if (rangeMode) {
                    // Date Range is always an inclusive calendar-date filter. Never
                    // fall back to the month/all-time state while the range is active.
                    if (!normalizedFrom && !normalizedTo) return false;
                    if (normalizedFrom && normalizedTo && normalizedFrom > normalizedTo) return false;
                    if (normalizedFrom && normalizedDate < normalizedFrom) return false;
                    if (normalizedTo && normalizedDate > normalizedTo) return false;
                    return true;
                }

                const txDate = new Date(`${normalizedDate}T00:00:00`);
                const txMonth = String(txDate.getMonth());
                const txYear = String(txDate.getFullYear());
                const monthMatches = selectedMonth === 'all' || selectedMonth === txMonth;
                const yearMatches = selectedYear === '' || selectedYear === txYear;
                return monthMatches && yearMatches;
            }).sort((a, b) => reportNormalizeDate(b.date).localeCompare(reportNormalizeDate(a.date)));
        }

        function reportCategory(tx) { return String(tx.category || '').trim() || 'Uncategorised'; }

        // Get category color for charts
        function getCategoryColor(categoryName) {
            const cat = state.categories.find(c => c.name.toLowerCase() === categoryName.toLowerCase());
            return cat?.color || '#94a3b8';
        }
        function reportNormalizeDate(value) {
            const raw = String(value || '').trim();
            if (!raw) return '';
            if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
            if (typeof normalizeDate === 'function') {
                const normalized = normalizeDate(raw);
                if (normalized) return normalized;
            }
            const parsed = new Date(raw);
            return Number.isNaN(parsed.getTime()) ? '' : [parsed.getFullYear(), String(parsed.getMonth() + 1).padStart(2, '0'), String(parsed.getDate()).padStart(2, '0')].join('-');
        }
        function reportMonthKey(date) { return reportNormalizeDate(date).slice(0, 7); }
        function reportMonthLabel(key) { const [year, month] = key.split('-').map(Number); return new Date(year, month - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }); }
        function reportDayLabel(key) { const [year, month, day] = key.split('-').map(Number); return new Date(year, month - 1, day).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }); }
        function reportChartColors() { const dark = document.documentElement.classList.contains('dark'); return { text: dark ? '#cbd5e1' : '#475569', grid: dark ? '#334155' : '#e2e8f0', border: dark ? '#1e293b' : '#ffffff' }; }
        function destroyReportCharts() { [reportPrimaryChart, reportSecondaryChart].forEach(c => { if (c) c.destroy(); }); reportPrimaryChart = null; reportSecondaryChart = null; }
        function reportChartOptions(extra = {}) {
            const colors = reportChartColors();
            return { responsive:true, maintainAspectRatio:false, interaction:{mode:'nearest',intersect:false}, plugins:{legend:{position:'bottom',labels:{color:colors.text,usePointStyle:true,padding:18,font:{family:'Plus Jakarta Sans',size:11}}},tooltip:{enabled:true,mode:'index',intersect:false,backgroundColor:'#1e293b',titleColor:'#f8fafc',bodyColor:'#cbd5e1',padding:10,cornerRadius:8}},scales:{x:{ticks:{color:colors.text,font:{size:10}},grid:{color:colors.grid}},y:{ticks:{color:colors.text,font:{size:10}},grid:{color:colors.grid}}},...extra };
        }
        function setReportEmpty(id, empty) { const el=document.getElementById(id); if(!el)return; el.classList.toggle('hidden',!empty); el.classList.toggle('flex',empty); }
        function renderReportKpis(data) {
            const income=data.filter(t=>t.type==='Receive').reduce((s,t)=>s+Number(t.amount||0),0);
            const expenses=data.filter(t=>t.type!=='Receive').reduce((s,t)=>s+Number(t.amount||0),0);
            const net=income-expenses, savings=income?(net/income)*100:0, average=data.length?(income+expenses)/data.length:0;
            const values=[['Income',formatCurrency(income),'text-emerald-600 dark:text-emerald-400'],['Expenses',formatCurrency(expenses),'text-rose-600 dark:text-rose-400'],['Net Cash Flow',formatCurrency(net),net>=0?'text-emerald-600 dark:text-emerald-400':'text-rose-600 dark:text-rose-400'],['Savings Rate',`${savings.toFixed(1)}%`,savings>=0?'text-slate-800 dark:text-slate-100':'text-rose-600 dark:text-rose-400'],['Transactions',`${data.length}`,'text-slate-800 dark:text-slate-100']];
            const grid=document.getElementById('report-kpi-grid'); if(!grid)return;
            grid.innerHTML=values.map(([l,v,c])=>`<div class="rounded-xl border border-slate-100 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-900/30 p-3"><div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">${l}</div><div class="mt-1 text-sm sm:text-base font-bold ${c} ${['Income','Expenses','Net Cash Flow'].includes(l)?'report-amount':''}">${v}</div>${l==='Transactions'?`<div class="text-[10px] text-slate-400 mt-1">Avg <span class="report-amount">${formatCurrency(average)}</span></div>`:''}</div>`).join('');
        }
        function renderReportDetails(title, rows, headers) {
            const container=document.getElementById('report-detail-table'), titleEl=document.getElementById('report-detail-title'); if(titleEl)titleEl.textContent=title; if(!container)return;
            if(!rows.length){container.innerHTML='<div class="p-8 text-center text-xs text-slate-400">No report data is available for the selected period.</div>';return;}
            container.innerHTML=`<table class="w-full text-left text-xs"><thead class="bg-slate-50 dark:bg-slate-900/70"><tr>${headers.map(h=>`<th scope="col" class="px-4 py-3 font-bold uppercase tracking-wider text-slate-400">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr class="border-t border-slate-100 dark:border-slate-800">${r.map((c,i)=>{const currencyColumn=['Amount','Total','Average','Income','Expenses','Net'].includes(String(headers[i]||''));return `<td class="px-4 py-3 text-slate-600 dark:text-slate-300 ${currencyColumn?'whitespace-nowrap':''}">${currencyColumn?`<span class="report-amount">${c}</span>`:c}</td>`}).join('')}</tr>`).join('')}</tbody></table>`;
        }
        function renderReportOverview(data) {
            // The default Reports overview is yearly, so every chart and table uses
            // the same calendar-year aggregation and respects the active report filter.
            renderReportCashFlow(data);
        }
        function renderReportIncomeExpense(data) {
            const income=data.filter(t=>t.type==='Receive').reduce((s,t)=>s+Number(t.amount||0),0), expense=data.filter(t=>t.type!=='Receive').reduce((s,t)=>s+Number(t.amount||0),0), ic=data.filter(t=>t.type==='Receive').length, ec=data.length-ic;
            document.getElementById('report-primary-title').textContent='Income vs Expenses'; document.getElementById('report-primary-subtitle').textContent='Total movement for the selected period.'; document.getElementById('report-secondary-title').textContent='Transaction Mix'; document.getElementById('report-secondary-subtitle').textContent='Count by transaction type.';
            if((income||expense) && typeof Chart !== 'undefined')reportPrimaryChart=new Chart(document.getElementById('report-primary-chart'),{type:'bar',data:{labels:['Income','Expenses','Net'],datasets:[{label:'Amount',data:[income,expense,income-expense],backgroundColor:['#10b981','#f43f5e','#f59e0b'],hoverBackgroundColor:['#34d399','#fb7185','#fbbf24'],borderWidth:1}]},options:reportChartOptions()});
            if(data.length && typeof Chart !== 'undefined')reportSecondaryChart=new Chart(document.getElementById('report-secondary-chart'),{type:'doughnut',data:{labels:['Income transactions','Expense transactions'],datasets:[{data:[ic,ec],backgroundColor:['#10b981','#f43f5e'],hoverBackgroundColor:['#34d399','#fb7185'],borderWidth:2,borderColor:reportChartColors().border}]},options:{...reportChartOptions(),cutout:'58%'}});
            renderReportDetails('Income & Expense Breakdown',[['Income',ic,formatCurrency(income),formatCurrency(ic?income/ic:0)],['Expenses',ec,formatCurrency(expense),formatCurrency(ec?expense/ec:0)]],['Type','Transactions','Total','Average']);
        }
        function reportYearLabel(key) { return String(key); }
        function renderReportCashFlow(data) {
            // Default: all 12 months of the selected/current year. All Time: aggregate by year.
            const allTime = reportFilterMode !== 'range' && reportMonth === 'all' && reportYear === '';
            let chartTransactions;
            if (reportFilterMode === 'range') chartTransactions = data;
            else if (allTime) chartTransactions = state.transactions;
            else {
                const year = String(reportYear || new Date().getFullYear());
                chartTransactions = state.transactions.filter(t => reportNormalizeDate(t.date).slice(0, 4) === year);
            }
            const buckets = new Map();
            if (allTime) {
                chartTransactions.forEach(t => {
                    const date = reportNormalizeDate(t.date), key = date ? date.slice(0, 4) : '';
                    if (!key) return;
                    const row = buckets.get(key) || { income: 0, expense: 0, count: 0 };
                    if (t.type === 'Receive') row.income += Number(t.amount || 0); else row.expense += Number(t.amount || 0);
                    row.count += 1; buckets.set(key, row);
                });
            } else {
                const year = reportFilterMode === 'range' ? null : Number(reportYear || new Date().getFullYear());
                if (year) for (let month = 1; month <= 12; month++) buckets.set(`${year}-${String(month).padStart(2, '0')}`, { income: 0, expense: 0, count: 0 });
                chartTransactions.forEach(t => {
                    const date = reportNormalizeDate(t.date), key = date ? date.slice(0, 7) : '';
                    if (!key) return;
                    const row = buckets.get(key) || { income: 0, expense: 0, count: 0 };
                    if (t.type === 'Receive') row.income += Number(t.amount || 0); else row.expense += Number(t.amount || 0);
                    row.count += 1; buckets.set(key, row);
                });
            }
            const rows = [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b));
            document.getElementById('report-primary-title').textContent = allTime ? 'Yearly Cash Flow' : 'Monthly Cash Flow';
            document.getElementById('report-primary-subtitle').textContent = allTime ? 'Annual income, expenses and net cash movement.' : `Monthly income, expenses and net cash movement for ${reportYear || new Date().getFullYear()}.`;
            document.getElementById('report-secondary-title').textContent = allTime ? 'Yearly Transaction Volume' : 'Monthly Transaction Volume';
            document.getElementById('report-secondary-subtitle').textContent = allTime ? 'Number of entries recorded each calendar year.' : 'Number of entries recorded each month.';
            const labels = rows.map(([key]) => allTime ? reportYearLabel(key) : reportMonthLabel(key));
            // The empty-state overlay is driven by filtered KPI data, while this chart
            // may intentionally aggregate the current year/all years independently.
            // Keep it hidden whenever the chart has plotted rows so hover events reach Chart.js.
            setReportEmpty('report-primary-empty', rows.length === 0);
            setReportEmpty('report-secondary-empty', rows.length === 0);
            document.getElementById('report-primary-chart')?.classList.toggle('hidden', rows.length === 0);
            document.getElementById('report-secondary-chart')?.classList.toggle('hidden', rows.length === 0);
            if (rows.length && typeof Chart !== 'undefined') reportPrimaryChart = new Chart(document.getElementById('report-primary-chart'), {
                type: 'line', data: { labels, datasets: [
                    { label: 'Income', data: rows.map(([, row]) => row.income), tension: .35, borderWidth: 2, pointRadius: 4, pointHoverRadius: 7, pointHitRadius: 14 },
                    { label: 'Expenses', data: rows.map(([, row]) => row.expense), tension: .35, borderWidth: 2, pointRadius: 4, pointHoverRadius: 7, pointHitRadius: 14 },
                    { label: 'Net Cash Flow', data: rows.map(([, row]) => row.income - row.expense), tension: .35, borderWidth: 3, pointRadius: 4, pointHoverRadius: 7, pointHitRadius: 14 }
                ] }, options: reportChartOptions()
            });
            if (rows.length && typeof Chart !== 'undefined') reportSecondaryChart = new Chart(document.getElementById('report-secondary-chart'), {
                type: 'bar', data: { labels, datasets: [{ label: 'Transactions', data: rows.map(([, row]) => row.count), borderWidth: 1 }] }, options: reportChartOptions()
            });
            renderReportDetails(allTime ? 'Yearly Cash Flow' : 'Monthly Cash Flow', rows.map(([key, row]) => [allTime ? reportYearLabel(key) : reportMonthLabel(key), formatCurrency(row.income), formatCurrency(row.expense), formatCurrency(row.income - row.expense), String(row.count)]), [allTime ? 'Year' : 'Month', 'Income', 'Expenses', 'Net', 'Entries']);
        }
        function renderReportCategories(data) {
            const map=new Map();data.filter(t=>t.type!=='Receive').forEach(t=>{const k=reportCategory(t);map.set(k,(map.get(k)||0)+Number(t.amount||0));});const rows=[...map.entries()].sort((a,b)=>b[1]-a[1]);
            document.getElementById('report-primary-title').textContent='Expense Categories'; document.getElementById('report-primary-subtitle').textContent='Largest spending groups for the selected period.'; document.getElementById('report-secondary-title').textContent='Category Distribution'; document.getElementById('report-secondary-subtitle').textContent='Share of total expenses.';
            if(rows.length && typeof Chart !== 'undefined'){
                const barColors = rows.slice(0,10).map(x => getCategoryColor(x[0]));
                reportPrimaryChart=new Chart(document.getElementById('report-primary-chart'),{type:'bar',data:{labels:rows.slice(0,10).map(x=>x[0]),datasets:[{label:'Expenses',data:rows.slice(0,10).map(x=>x[1]),backgroundColor:barColors,borderWidth:1}]},options:{...reportChartOptions(),indexAxis:'y'}});
                const doughnutColors = rows.slice(0,8).map(x => getCategoryColor(x[0]));
                reportSecondaryChart=new Chart(document.getElementById('report-secondary-chart'),{type:'doughnut',data:{labels:rows.slice(0,8).map(x=>x[0]),datasets:[{data:rows.slice(0,8).map(x=>x[1]),backgroundColor:doughnutColors,borderWidth:2,borderColor:reportChartColors().border}]},options:{...reportChartOptions(),cutout:'58%'}});
            }
            const total=rows.reduce((s,x)=>s+x[1],0);renderReportDetails('Category Breakdown',rows.map(([n,v])=>[n,formatCurrency(v),total?`${(v/total*100).toFixed(1)}%`:'0.0%']),['Category','Amount','Share']);
        }
        function renderReportTopTransactions(data) {
            const expenses=data.filter(t=>t.type!=='Receive').sort((a,b)=>Number(b.amount||0)-Number(a.amount||0)).slice(0,10), income=data.filter(t=>t.type==='Receive').sort((a,b)=>Number(b.amount||0)-Number(a.amount||0)).slice(0,10);
            document.getElementById('report-primary-title').textContent='Largest Expenses';document.getElementById('report-primary-subtitle').textContent='Top outgoing transactions by amount.';document.getElementById('report-secondary-title').textContent='Largest Income';document.getElementById('report-secondary-subtitle').textContent='Top incoming transactions by amount.';
            if(expenses.length && typeof Chart !== 'undefined')reportPrimaryChart=new Chart(document.getElementById('report-primary-chart'),{type:'bar',data:{labels:expenses.map(t=>String(t.description||'Transaction').slice(0,22)),datasets:[{label:'Amount',data:expenses.map(t=>Number(t.amount||0)),borderWidth:1}]},options:{...reportChartOptions(),indexAxis:'y'}});
            if(income.length && typeof Chart !== 'undefined')reportSecondaryChart=new Chart(document.getElementById('report-secondary-chart'),{type:'bar',data:{labels:income.map(t=>String(t.description||'Transaction').slice(0,22)),datasets:[{label:'Amount',data:income.map(t=>Number(t.amount||0)),borderWidth:1}]},options:{...reportChartOptions(),indexAxis:'y'}});
            renderReportDetails('Top Expenses',expenses.map(t=>[t.date,escapeHTML(String(t.description||'Transaction')),reportCategory(t),formatCurrency(Number(t.amount||0))]),['Date','Description','Category','Amount']);
        }
        const reportMetricAnimationTokens = new WeakMap();
        function animateReportMetric(element, target, formatter, duration = 1600) {
            if (!element) return;
            const previousToken = reportMetricAnimationTokens.get(element) || 0;
            const token = previousToken + 1;
            reportMetricAnimationTokens.set(element, token);
            const end = Number.isFinite(Number(target)) ? Number(target) : 0;
            const startTime = performance.now();
            const easeOutCubic = (value) => 1 - Math.pow(1 - value, 3);
            const frame = (now) => {
                if (reportMetricAnimationTokens.get(element) !== token) return;
                const progress = Math.min(1, (now - startTime) / duration);
                const current = end * easeOutCubic(progress);
                element.textContent = formatter(current);
                if (progress < 1) requestAnimationFrame(frame);
            };
            element.textContent = formatter(0);
            requestAnimationFrame(frame);
        }



        function renderReportsAnalytics() {
            const data = getFilteredReportTransactions();
            renderReportKpis(data);
            destroyReportCharts();

            const totalIncome = data.filter(t => t.type === 'Receive').reduce((sum, t) => sum + Number(t.amount || 0), 0);
            const totalPayments = data.filter(t => t.type !== 'Receive').reduce((sum, t) => sum + Number(t.amount || 0), 0);
            const incomeTransactions = data.filter(t => t.type === 'Receive');
            const paymentTransactions = data.filter(t => t.type !== 'Receive');
            const incomeCount = incomeTransactions.length;
            const paymentCount = paymentTransactions.length;
            const avgIncome = incomeCount ? totalIncome / incomeCount : 0;
            const avgExpense = paymentCount ? totalPayments / paymentCount : 0;
            const burnRate = totalIncome > 0 ? (totalPayments / totalIncome) * 100 : (totalPayments > 0 ? 100 : 0);
            const savingsMargin = totalIncome > 0 ? ((totalIncome - totalPayments) / totalIncome) * 100 : 0;

            // Income vs Payments Ratio: percentage-based doughnut with a deliberately
            // slower entrance, scale-up, rotation and percentage-aware centre label.
            const ratioCanvas = document.getElementById('reports-ratio-chart');
            const ratioPlaceholder = document.getElementById('reports-ratio-placeholder');
            if (reportsRatioChart) { reportsRatioChart.destroy(); reportsRatioChart = null; }
            if (ratioCanvas) {
                const hasRatioData = totalIncome > 0 || totalPayments > 0;
                ratioCanvas.classList.toggle('hidden', !hasRatioData);
                if (ratioPlaceholder) ratioPlaceholder.classList.toggle('hidden', hasRatioData);
                if (hasRatioData && typeof Chart !== 'undefined') {
                    reportsRatioChart = new Chart(ratioCanvas, {
                        type: 'doughnut',
                        data: {
                            labels: ['Received (In)', 'Paid (Out)'],
                            datasets: [{
                                data: [totalIncome, totalPayments],
                                backgroundColor: ['#10b981', '#f43f5e'],
                                borderWidth: 2,
                                borderColor: document.documentElement.classList.contains('dark') ? '#1e293b' : '#ffffff',
                                hoverOffset: 8
                            }]
                        },
                        options: {
                            responsive: true,
                            maintainAspectRatio: false,
                            cutout: '58%',
                            animation: {
                                duration: 2200,
                                easing: 'easeOutQuart',
                                animateRotate: true,
                                animateScale: true
                            },
                            plugins: {
                                legend: { position: 'bottom' },
                                tooltip: {
                                    callbacks: {
                                        label(context) {
                                            const value = Number(context.raw || 0);
                                            return `${context.label}: ${formatCurrency(value)}`;
                                        }
                                    }
                                }
                            }
                        }
                    });
                }
            }

            // Cash Flow Performance Indicators: smooth count-up from zero.
            animateReportMetric(document.getElementById('avg-income-text'), avgIncome, value => formatCurrency(value).replace(/\s+/, '\u00a0'));
            animateReportMetric(document.getElementById('avg-expense-text'), avgExpense, value => formatCurrency(value).replace(/\s+/, '\u00a0'));
            const burnRateText = document.getElementById('burn-rate-text');
            const savingsText = document.getElementById('savings-multiplier-text');
            if (burnRateText) {
                burnRateText.className = `text-lg font-bold mt-1 block ${burnRate <= 80 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500 dark:text-rose-400'}`;
                animateReportMetric(burnRateText, burnRate, value => `${value.toFixed(1)}%`);
            }
            if (savingsText) {
                savingsText.className = `text-lg font-bold mt-1 block ${savingsMargin >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500 dark:text-rose-400'}`;
                animateReportMetric(savingsText, savingsMargin, value => `${value.toFixed(1)}%`);
            }

            // LedgerFlow Intelligent Audit Insights: actionable financial controls
            // rather than generic status cards. Every insight is derived from the
            // currently selected report range.
            const insightsGrid = document.getElementById('insights-grid');
            if (insightsGrid) {
                const expenses = paymentTransactions;
                const largestExpense = expenses.reduce((max, tx) => Number(tx.amount || 0) > Number(max?.amount || 0) ? tx : max, null);
                const categories = new Map();
                expenses.forEach(tx => {
                    const key = reportCategory(tx);
                    categories.set(key, (categories.get(key) || 0) + Number(tx.amount || 0));
                });
                const categoryRows = [...categories.entries()].sort((a, b) => b[1] - a[1]);
                const topCategory = categoryRows[0];
                const secondCategory = categoryRows[1];
                const topTwoSpend = (topCategory?.[1] || 0) + (secondCategory?.[1] || 0);
                const topTwoShare = totalPayments > 0 ? topTwoSpend / totalPayments * 100 : 0;

                const duplicateGroups = new Map();
                data.forEach(tx => {
                    const description = String(tx.description || '').trim().toLowerCase().replace(/\s+/g, ' ');
                    const key = `${tx.date || ''}|${description}|${Number(tx.amount || 0).toFixed(2)}|${tx.type || ''}`;
                    const list = duplicateGroups.get(key) || [];
                    list.push(tx);
                    duplicateGroups.set(key, list);
                });
                const duplicateGroupsFound = [...duplicateGroups.values()].filter(group => group.length > 1);
                const duplicateCount = duplicateGroupsFound.reduce((sum, group) => sum + group.length - 1, 0);

                const lastCheckedDate = state.lastCheckedDate ? String(state.lastCheckedDate).split('T')[0] : '';
                const pendingAudit = state.reconcileEnabled === false ? 0 : state.transactions.filter(tx => !lastCheckedDate || String(tx.date || '').split('T')[0] > lastCheckedDate).length;
                const periodStart = data.reduce((min, tx) => !min || String(tx.date) < min ? String(tx.date) : min, '');
                const periodEnd = data.reduce((max, tx) => !max || String(tx.date) > max ? String(tx.date) : max, '');
                const daysCovered = periodStart && periodEnd ? Math.max(1, Math.ceil((new Date(periodEnd) - new Date(periodStart)) / 86400000) + 1) : 0;
                const dailyPaymentAverage = daysCovered ? totalPayments / daysCovered : 0;
                const incomeCoverage = totalPayments > 0 ? totalIncome / totalPayments : (totalIncome > 0 ? Infinity : 0);
                const incomeCoverageText = !Number.isFinite(incomeCoverage) ? 'No payments recorded' : `${incomeCoverage.toFixed(2)}× income coverage`;

                const insightCards = [];
                const addInsight = (label, value, text, tone = 'neutral') => insightCards.push({ label, value, text, tone });

                const health = !data.length ? ['No Data', 'Add transactions or change the report filters to generate an audit assessment.', 'neutral']
                    : savingsMargin >= 25 ? ['Healthy', `Savings margin ${savingsMargin.toFixed(1)}%`, 'Income is comfortably ahead of recorded payments in this period.', 'good']
                    : savingsMargin >= 0 ? ['Watch', `Savings margin ${savingsMargin.toFixed(1)}%`, 'Cash is positive, but payments are consuming a meaningful share of income.', 'warning']
                    : ['At Risk', `Deficit ${formatCurrency(Math.abs(totalIncome - totalPayments))}`, 'Recorded payments exceed income. Review large or recurring outflows first.', 'danger'];
                addInsight('Cash Flow Health', health[0], health[1], health[2]);

                if (topCategory && totalPayments > 0) {
                    const share = topCategory[1] / totalPayments * 100;
                    addInsight('Spending Concentration', `${share.toFixed(1)}% · ${topCategory[0]}`, `${formatCurrency(topCategory[1])} is the largest payment category. The top two categories represent ${topTwoShare.toFixed(1)}% of total payments.`, share >= 50 ? 'warning' : 'neutral');
                } else {
                    addInsight('Spending Concentration', 'No Expenses', 'No outgoing transactions are available for the selected period.', 'neutral');
                }

                if (duplicateCount) {
                    addInsight('Duplicate Risk', `${duplicateCount} possible duplicate${duplicateCount === 1 ? '' : 's'}`, `${duplicateGroupsFound.length} repeated date, description, amount and type pattern${duplicateGroupsFound.length === 1 ? '' : 's'} detected. Review before reconciliation.`, 'danger');
                } else {
                    addInsight('Duplicate Risk', 'No Matches', 'No exact duplicate transaction patterns were detected in the selected period.', 'good');
                }

                if (pendingAudit) {
                    addInsight('Reconciliation Queue', `${pendingAudit} pending`, lastCheckedDate ? `Entries after ${formatDisplayDate(lastCheckedDate)} have not been marked as checked.` : 'No reconciliation checkpoint has been recorded yet.', 'warning');
                } else {
                    addInsight('Reconciliation Queue', 'Up to Date', 'There are no outstanding entries beyond the current reconciliation checkpoint.', 'good');
                }

                if (largestExpense) {
                    const largeShare = totalPayments > 0 ? Number(largestExpense.amount || 0) / totalPayments * 100 : 0;
                    addInsight('Largest Payment', formatCurrency(Number(largestExpense.amount || 0)), `${String(largestExpense.description || 'Unnamed payment')} accounts for ${largeShare.toFixed(1)}% of payments. ${largeShare >= 25 ? 'Consider reviewing the supporting record.' : 'No concentration warning from this transaction alone.'}`, largeShare >= 25 ? 'warning' : 'neutral');
                }

                addInsight('Income Coverage', incomeCoverageText, totalPayments > 0 ? `Average payment burn is ${formatCurrency(dailyPaymentAverage)} per covered day${daysCovered ? ` across ${daysCovered} day${daysCovered === 1 ? '' : 's'}` : ''}.` : 'There are no recorded payments requiring income coverage.', incomeCoverage >= 1 || totalPayments === 0 ? 'good' : 'danger');

                insightsGrid.innerHTML = '';
                const toneClasses = {
                    good: 'border-emerald-200/70 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20',
                    warning: 'border-amber-200/70 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20',
                    danger: 'border-rose-200/70 dark:border-rose-900/60 bg-rose-50/50 dark:bg-rose-950/20',
                    neutral: 'border-slate-100 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/30'
                };
                const valueClasses = { good: 'text-emerald-700 dark:text-emerald-300', warning: 'text-amber-700 dark:text-amber-300', danger: 'text-rose-700 dark:text-rose-300', neutral: 'text-slate-800 dark:text-slate-100' };
                insightCards.forEach(card => {
                    const el = document.createElement('div');
                    el.className = `p-4 rounded-xl border ${toneClasses[card.tone] || toneClasses.neutral} transition-all duration-300 hover:-translate-y-0.5 hover:shadow-sm`;
                    el.innerHTML = `<div class="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">${escapeHTML(card.label)}</div><div class="text-lg font-bold ${valueClasses[card.tone] || valueClasses.neutral}" title="${escapeHTML(card.value)}">${escapeHTML(card.value)}</div><p class="text-[11px] text-slate-500 mt-2 leading-relaxed">${escapeHTML(card.text)}</p>`;
                    insightsGrid.appendChild(el);
                });
            }

            setReportEmpty('report-primary-empty', !data.length);
            setReportEmpty('report-secondary-empty', !data.length);
            ['report-primary-chart', 'report-secondary-chart'].forEach(id => document.getElementById(id)?.classList.toggle('hidden', !data.length));
            if (activeReportType === 'income-expense') renderReportIncomeExpense(data);
            else if (activeReportType === 'cash-flow') renderReportCashFlow(data);
            else if (activeReportType === 'categories') renderReportCategories(data);
            else if (activeReportType === 'top-transactions') renderReportTopTransactions(data);
            else renderReportOverview(data);
            setReportTypeButtonOnly();
        }

        // Explicit WebView globals for inline report controls.
        window.setReportType = setReportType;
        window.showReportAllTimeData = showReportAllTimeData;
        window.toggleReportFilterMode = toggleReportFilterMode;
        window.handleReportMonthChange = handleReportMonthChange;
        window.handleReportYearChange = handleReportYearChange;
        window.handleReportFromDateChange = handleReportFromDateChange;
        window.handleReportToDateChange = handleReportToDateChange;

        // Format currency
        function formatCurrency(amount) {
            return state.currency + ' ' + Number(amount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        }

        function escapeHTML(str) {
            return str.replace(/[&<>'"]/g, tag => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[tag] || tag));
        }

        // Add or Update transaction
        function handleFormSubmit(event) {
            event.preventDefault();
            const dateValue = document.getElementById('tx-date').value;
            const typeValue = document.querySelector('input[name="tx-type"]:checked').value;
            const descValue = document.getElementById('tx-description').value.trim();
            const amountValue = parseFloat(document.getElementById('tx-amount').value);
            const selectedCategory = document.getElementById('tx-category')?.value || '';
            const categoryValue = selectedCategory || (!editingId ? autoCategoriseTransaction(descValue, typeValue) : '');
            const tagsValue = ''; // tags retired

            if (!dateValue || !descValue || isNaN(amountValue) || amountValue <= 0) {
                showModal('error', 'Incomplete Fields', 'Please fill out all fields with valid information.');
                return;
            }

            // Prevent future dates
            const today = new Date().toISOString().split('T')[0];
            if (dateValue > today) {
                showModal('error', 'Future Date Not Allowed', 'You can only add transactions for today or past dates. Future dates cannot be selected until that day arrives.');
                return;
            }

            if (editingId) {
                const tx = state.transactions.find(t => t.id === editingId);
                if (tx) {
                    pushUndo('Transaction edited');
                    tx.date = dateValue; tx.type = typeValue; tx.description = descValue; tx.amount = amountValue; tx.category = categoryValue; tx.categorySource = selectedCategory ? 'manual' : (categoryValue ? 'auto' : undefined); delete tx.tags; tx.timestamp = Date.now(); tx.updatedAt = tx.timestamp; if (!tx.createdAt) tx.createdAt = tx.timestamp; if(selectedCategory) learnCategory(descValue,tx.category);
                }
                editingId = null;
                const formTitle = document.getElementById('form-title');
                const formSubmitBtn = document.getElementById('form-submit-btn');
                if (formTitle) formTitle.innerText = "Add Transaction";
                if (formSubmitBtn) {
                    formSubmitBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor" class="w-5 h-5"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg> Add Transaction`;
                }
            } else {
                const createdAt = Date.now();
                const newTx = { id: crypto.randomUUID(), date: dateValue, description: descValue, type: typeValue, amount: amountValue, category: categoryValue, categorySource: selectedCategory ? 'manual' : (categoryValue ? 'auto' : undefined), tags: tagsValue, timestamp: createdAt, createdAt, updatedAt: createdAt };
                state.transactions.push(newTx);
                if(selectedCategory) learnCategory(descValue, categoryValue);
            }

            saveState();
            document.getElementById('tx-description').value = '';
            document.getElementById('tx-amount').value = '';
            document.getElementById('tx-category').value = ''; lfSyncCategoryPicker();
            document.getElementById('tx-tags').value = '';
            document.getElementById('category-suggestion-badge')?.classList.add('hidden');

            if (state.autoSync && resolveSyncTarget()) { renderApp(); scheduleUpload(); } else { renderApp(); }
            showModal('success', 'Transaction Saved', 'Your transaction record has been successfully saved.');
        }

        // Move the transaction form's date field by ±1 day without opening
        // the calendar picker. Falls back to today if the field is empty, and
        // never advances past the current date (no future-dated transactions).
        function nudgeDate(offset) {
            const input = document.getElementById('tx-date');
            if (!input) return;
            let base = input.value ? new Date(input.value + 'T00:00:00') : new Date();
            if (isNaN(base)) return;
            base.setDate(base.getDate() + offset);
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            if (base.getTime() > today.getTime()) base = today;
            input.value = toDateStr(base);
            applyDateValueOverlays();
        }

        // Open the native calendar picker (used by the calendar button in the
        // unified date box). Falls back to focusing the field where showPicker
        // is unavailable.
        function openDatePicker() {
            const input = document.getElementById('tx-date');
            if (!input) return;
            if (typeof input.showPicker === 'function') {
                try { input.showPicker(); return; } catch (e) { /* not user-activated */ }
            }
            input.focus();
        }

        // ==========================================================
        // UNDO — restores the active profile after destructive actions.
        // Each push snapshots transactions and the current selection;
        // undoLast() pops the stack and re-renders.
        // ==========================================================
        const undoStack = [];
        let undoToastTimer = null;

        function snapshotForUndo() {
            return {
                transactions: JSON.parse(JSON.stringify(state.transactions || [])),
                selectedTx: (state.selectedTx || []).slice()
            };
        }

        const RECENTLY_DELETED_KEY = 'lf_recently_deleted';
        const RECENTLY_DELETED_TTL_MS = 30 * 24 * 60 * 60 * 1000;

        function getRecentlyDeleted() {
            try {
                const raw = JSON.parse(localStorage.getItem(RECENTLY_DELETED_KEY) || '[]');
                const now = Date.now();
                const active = Array.isArray(raw) ? raw.filter(item => item && Number(item.deletedAt) > 0 && now - Number(item.deletedAt) < RECENTLY_DELETED_TTL_MS) : [];
                if (active.length !== raw.length) localStorage.setItem(RECENTLY_DELETED_KEY, JSON.stringify(active));
                return active;
            } catch (_) { return []; }
        }

        function saveRecentlyDeleted(items) {
            try { localStorage.setItem(RECENTLY_DELETED_KEY, JSON.stringify(items)); }
            catch (error) { console.error('Recently Deleted could not be saved:', error); throw new Error('There is not enough local storage to save this recovery item. Free device storage and try again.'); }
        }

        function addManyToRecentlyDeleted(entries) {
            const items = getRecentlyDeleted();
            const deletedAt = Date.now();
            for (const item of entries || []) items.push({ ...item, recoveryId: item.recoveryId || crypto.randomUUID(), deletedAt });
            saveRecentlyDeleted(items);
            renderRecentlyDeletedSection();
        }

        function addToRecentlyDeleted(item) { addManyToRecentlyDeleted([item]); }

        function removeRecentlyDeleted(recoveryIds) {
            const ids = new Set(recoveryIds || []);
            saveRecentlyDeleted(getRecentlyDeleted().filter(item => !ids.has(item.recoveryId)));
            renderRecentlyDeletedSection();
        }

        function restoreRecentlyDeleted(recoveryId) {
            const items = getRecentlyDeleted();
            const index = items.findIndex(item => item.recoveryId === recoveryId);
            if (index < 0) return false;
            const item = items[index];
            if (item.type === 'transaction') {
                if (state.transactions.some(tx => tx.id === item.id)) {
                    showModal('error', 'Already Restored', 'This transaction already exists in the active ledger.');
                    return false;
                }
                state.transactions.push({ id: item.id || crypto.randomUUID(), date: item.date, type: item.txType || 'Payment', description: item.description || '', amount: Number(item.amount) || 0, timestamp: item.timestamp || Date.now() });
                saveState(); renderApp();
                if (state.autoSync && resolveSyncTarget()) scheduleUpload();
            } else if (item.type === 'profile') {
                const profiles = getProfiles();
                const base = String(item.name || 'Restored Profile').slice(0, 40);
                let name = base, suffix = 2;
                while (profiles.some(p => String(p.name).toLowerCase() === name.toLowerCase())) name = `${base.slice(0, 32)} (Restored ${suffix++})`;
                const profile = { id: crypto.randomUUID(), name, color: Number(item.color) || 0, createdAt: Date.now(), archived: item.archived === true, archivedAt: item.archivedAt || null };
                saveProfileData(profile.id, { ...(item.data || {}), transactions: Array.isArray(item.transactions) ? item.transactions : (Array.isArray(item.data?.transactions) ? item.data.transactions : []), sheetId: '', sheetUrl: '', tabName: '', autoSync: true, lastSyncTime: null, lastSyncTimestamp: 0 });
                saveProfiles([...profiles, profile]);
                if (typeof clearDeletedProfile === 'function') clearDeletedProfile(profile.name);
                renderProfileManager(); renderProfileSwitcher();
            }
            items.splice(index, 1); saveRecentlyDeleted(items); renderRecentlyDeletedSection();
            showModal('success', 'Restored', item.type === 'profile' ? 'The profile has been restored.' : 'The transaction has been restored.');
            return true;
        }

        function permanentlyDeleteRecentlyDeleted(recoveryId) {
            showModal('confirm', 'Delete Forever?', 'This item will be permanently removed from Recently Deleted.', 'Delete Forever', () => {
                saveRecentlyDeleted(getRecentlyDeleted().filter(item => item.recoveryId !== recoveryId));
                renderRecentlyDeletedSection();
            });
        }

        function toggleRecentlyDeleted() {
            const content = document.getElementById('recently-deleted-content');
            const toggle = document.getElementById('recently-deleted-toggle');
            const chevron = document.getElementById('recently-deleted-chevron');
            if (!content || !toggle) return;

            const isCollapsed = content.classList.contains('recently-deleted-collapsed');

            if (isCollapsed) {
                // Expand with the same measured-height slide used by Profile Manager.
                content.classList.remove('recently-deleted-collapsed');
                content.style.maxHeight = '0px';
                void content.offsetHeight;
                content.style.maxHeight = `${content.scrollHeight}px`;
                content.style.opacity = '1';

                const handleOpenEnd = (event) => {
                    if (event.propertyName !== 'max-height') return;
                    if (!content.classList.contains('recently-deleted-collapsed')) {
                        content.style.maxHeight = '5000px';
                    }
                    content.removeEventListener('transitionend', handleOpenEnd);
                };
                content.addEventListener('transitionend', handleOpenEnd);
            } else {
                // Animate from the current measured height down to zero.
                content.style.maxHeight = `${content.scrollHeight}px`;
                content.style.opacity = '1';
                void content.offsetHeight;
                requestAnimationFrame(() => {
                    content.classList.add('recently-deleted-collapsed');
                    content.style.maxHeight = '0px';
                });
            }

            toggle.setAttribute('aria-expanded', String(isCollapsed));
            if (chevron) chevron.classList.toggle('rotate-180', isCollapsed);
        }

        function renderRecentlyDeletedSection() {
            const list = document.getElementById('recently-deleted-list');
            const count = document.getElementById('recently-deleted-count');
            if (!list) return;
            const items = getRecentlyDeleted().sort((a, b) => b.deletedAt - a.deletedAt);
            if (count) count.textContent = `${items.length} ${items.length === 1 ? 'item' : 'items'}`;
            if (!items.length) {
                list.innerHTML = '<div class="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 p-5 text-center text-sm text-slate-500 dark:text-slate-400">Nothing has been deleted recently. Deleted items will appear here for 30 days.</div>';
                return;
            }
            list.innerHTML = items.map(item => {
                const tx = item.type === 'transaction';
                const label = tx ? `${escapeHTML(item.description || 'Transaction')} · ${escapeHTML(item.date || '—')} · ₹${Number(item.amount || 0).toLocaleString('en-IN')}` : `Profile · ${escapeHTML(item.name || 'Untitled')}`;
                const days = Math.max(0, Math.ceil((RECENTLY_DELETED_TTL_MS - (Date.now() - item.deletedAt)) / 86400000));
                return `<div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-700 p-3"><div class="min-w-0"><div class="text-sm font-semibold text-slate-900 dark:text-white">${label}</div><div class="text-xs text-slate-500 mt-1">${tx ? 'Transaction' : `${(item.transactions || item.data?.transactions || []).length} transaction(s)`} · ${days} day(s) remaining</div></div><div class="flex gap-2"><button class="px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold" onclick="restoreRecentlyDeleted('${item.recoveryId}')">Restore</button><button class="px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold" onclick="permanentlyDeleteRecentlyDeleted('${item.recoveryId}')">Delete forever</button></div></div>`;
            }).join('');
        }

        function pushUndo(label, undoAction = null) {
            undoStack.push({ label, snap: snapshotForUndo(), undoAction });
            if (undoStack.length > 12) undoStack.shift();
            showUndoToast(label);
        }

        function undoLast() {
            const entry = undoStack.pop();
            if (!entry) return false;
            if (typeof entry.undoAction === 'function') entry.undoAction();
            else {
                state.transactions = entry.snap.transactions;
                state.selectedTx = entry.snap.selectedTx;
                saveState(); renderApp();
                if (state.autoSync && resolveSyncTarget()) scheduleUpload();
            }
            hideUndoToast();
            return true;
        }

        function showUndoToast(label) {
            const toast = document.getElementById('undo-toast');
            const labelEl = document.getElementById('undo-toast-label');
            if (!toast || !labelEl) return;
            labelEl.innerText = label;
            toast.classList.remove('hidden');
            clearTimeout(undoToastTimer);
            undoToastTimer = setTimeout(hideUndoToast, 7000);
        }

        function hideUndoToast() {
            const toast = document.getElementById('undo-toast');
            if (toast) toast.classList.add('hidden');
            clearTimeout(undoToastTimer);
        }


        // Initialize the 30-day recovery area and prune expired records at startup.
        document.addEventListener('DOMContentLoaded', renderRecentlyDeletedSection, { once: true });
        renderRecentlyDeletedSection();

        // Ctrl/Cmd+Z undoes the last action (skips while typing in a field).
        window.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                const el = document.activeElement;
                if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
                if (undoStack.length) { e.preventDefault(); undoLast(); }
            }
        });

        // ---- Multi-select helpers (transaction history) ----
        function toggleTxSelect(id, checked) {
            state.selectedTx = state.selectedTx.filter(x => x !== id);
            if (checked) state.selectedTx.push(id);

            // Re-rendering the complete transaction table on every checkbox tap
            // is expensive in Android WebView and can make individual ticks appear
            // unresponsive. Keep the tapped control native and update only the
            // selection affordances that depend on the selection state.
            const selected = new Set(state.selectedTx);
            document.querySelectorAll('.row-check').forEach(box => {
                const boxId = box.dataset.id;
                if (boxId) box.checked = selected.has(boxId);
            });
            const selectAll = document.getElementById('select-all-check');
            if (selectAll) {
                const visible = state.transactions.filter(tx => matchesCurrentFilters(tx)).map(tx => tx.id);
                selectAll.checked = visible.length > 0 && visible.every(txId => selected.has(txId));
                selectAll.indeterminate = !selectAll.checked && visible.some(txId => selected.has(txId));
            }
            const count = state.selectedTx.length;
            const selectedCount = document.getElementById('selected-count');
            if (selectedCount) selectedCount.textContent = String(count);
            const bulkBar = document.getElementById('bulk-actions-bar');
            if (bulkBar) bulkBar.classList.toggle('hidden', count === 0);
            const bulkLabel = document.getElementById('bulk-selected-label');
            if (bulkLabel) bulkLabel.textContent = `${count} selected`;
            document.querySelectorAll('.lf-tx-row').forEach(row => {
                const id = row.dataset.txId;
                row.classList.toggle('bg-amber-50/60', !!id && selected.has(id));
                row.classList.toggle('dark:bg-amber-950/20', !!id && selected.has(id));
            });
        }

        function toggleSelectAll(checked) {
            // Select only the rows currently visible in the filtered view.
            if (checked) {
                const visible = state.transactions
                    .filter(tx => matchesCurrentFilters(tx))
                    .map(tx => tx.id);
                state.selectedTx = Array.from(new Set(state.selectedTx.concat(visible)));
            } else {
                const visible = state.transactions
                    .filter(tx => matchesCurrentFilters(tx))
                    .map(tx => tx.id);
                state.selectedTx = state.selectedTx.filter(id => !visible.includes(id));
            }
            const preservedScrollX = window.scrollX;
            const preservedScrollY = window.scrollY;
            renderApp();
            requestAnimationFrame(() => {
                window.scrollTo({ left: preservedScrollX, top: preservedScrollY, behavior: 'auto' });
            });
        }

        function clearSelectedTx() {
            // Clear the state first, then explicitly reset every selection control
            // after the transaction list has been rendered again.
            state.selectedTx = [];
            renderApp();
            requestAnimationFrame(() => {
                document.querySelectorAll('.row-check, input[type="checkbox"][data-tx-id]').forEach(box => {
                    box.checked = false;
                    box.indeterminate = false;
                });
                ['select-all', 'select-all-check'].forEach(id => {
                    const box = document.getElementById(id);
                    if (box) { box.checked = false; box.indeterminate = false; }
                });
                const count = document.getElementById('selected-count');
                if (count) count.textContent = '0';
                const bulk = document.getElementById('bulk-actions-bar');
                if (bulk) bulk.classList.add('hidden');
                syncTransactionSelectionUI();
            });
        }

        function deleteSelectedTx() {
            if (!state.selectedTx.length) return;
            const count = state.selectedTx.length;
            showModal('confirm', 'Delete Selected', 'Delete ' + count + ' selected transaction' + (count === 1 ? '' : 's') + '?', 'Yes, Delete', () => {
                try {
                    if (typeof createLocalBackup === 'function') createLocalBackup(state.activeProfileId, 'before-bulk-delete');
                } catch (backupError) {
                    showModal('error', 'Safety Backup Failed', backupError.message || 'The selected transactions were not deleted.');
                    return;
                }
                const deleted = state.transactions.filter(tx => state.selectedTx.includes(tx.id));
                const recoveryIds = deleted.map(() => crypto.randomUUID());
                addManyToRecentlyDeleted(deleted.map((tx, index) => ({ recoveryId: recoveryIds[index], id: tx.id, type: 'transaction', date: tx.date, txType: tx.type, description: tx.description, amount: tx.amount, timestamp: tx.timestamp })));
                pushUndo(count + ' transaction' + (count === 1 ? '' : 's') + ' deleted', () => { removeRecentlyDeleted(recoveryIds); state.transactions = [...state.transactions.filter(tx => !deleted.some(d => d.id === tx.id)), ...deleted]; state.selectedTx = deleted.map(tx => tx.id); saveState(); renderApp(); if (state.autoSync && resolveSyncTarget()) scheduleUpload(); });
                state.transactions = state.transactions.filter(tx => !state.selectedTx.includes(tx.id));
                state.selectedTx = [];
                saveState();
                if (state.autoSync && resolveSyncTarget()) { renderApp(); scheduleUpload(); } else { renderApp(); }
            });
        }

        // Predicate mirroring the filter block inside renderApp, so select-all
        // only touches what the user currently sees.
        function matchesCurrentFilters(tx) {
            const txDate = new Date(tx.date);
            const txMonth = String(txDate.getMonth());
            const txYear = txDate.getFullYear().toString();

            const dateRangeFilter = document.getElementById('date-range-filter');
            const isRangeMode = dateRangeFilter && !dateRangeFilter.classList.contains('hidden');
            let matchesDate = true;
            if (isRangeMode) {
                if (state.filterFromDate && tx.date < state.filterFromDate) matchesDate = false;
                if (state.filterToDate && tx.date > state.filterToDate) matchesDate = false;
            } else {
                if (state.selectedMonth === 'all') {
                    matchesDate = state.selectedYear === '' || state.selectedYear === txYear;
                } else {
                    matchesDate = txMonth === state.selectedMonth && (state.selectedYear === '' || state.selectedYear === txYear);
                }
            }

            let matchesType = state.typeFilter === 'all' || state.typeFilter === tx.type;

            let matchesSearch = true;
            if (state.searchQuery) {
                const q = state.searchQuery.toLowerCase();
                matchesSearch = tx.description.toLowerCase().includes(q) ||
                    tx.date.includes(q) ||
                    tx.amount.toString().includes(q);
            }

            let matchesAudit = true;
            if (state.reconcileEnabled !== false && state.showUncheckedOnly && state.lastCheckedDate) {
                matchesAudit = tx.date > state.lastCheckedDate;
            }

            return matchesDate && matchesType && matchesSearch && matchesAudit;
        }

        // Delete transaction
        function deleteTransaction(id) {
            showModal('confirm', 'Confirm Deletion', 'Are you sure you want to delete this transaction?', 'Yes, Delete', () => {
                const deletedTx = state.transactions.find(tx => tx.id === id);
                const recoveryId = deletedTx ? crypto.randomUUID() : null;
                if (deletedTx) addToRecentlyDeleted({ recoveryId, id: deletedTx.id, type: 'transaction', date: deletedTx.date, txType: deletedTx.type, description: deletedTx.description, amount: deletedTx.amount, timestamp: deletedTx.timestamp });
                pushUndo('Transaction deleted', () => { if (deletedTx) { removeRecentlyDeleted([recoveryId]); state.transactions.push(deletedTx); saveState(); renderApp(); if (state.autoSync && resolveSyncTarget()) scheduleUpload(); } });
                state.transactions = state.transactions.filter(tx => tx.id !== id);
                saveState();
                if (state.autoSync && resolveSyncTarget()) { renderApp(); scheduleUpload(); } else { renderApp(); }
            });
        }

        function updateReconcileUI() {
            const enabled = state.reconcileEnabled !== false;
            const toggle = document.getElementById('reconcile-toggle');
            const label = document.getElementById('reconcile-toggle-label');
            const controls = document.getElementById('reconcile-controls');
            const note = document.getElementById('reconcile-disabled-note');
            const statusHeader = document.getElementById('tx-status-header');
            const filterButton = document.getElementById('unchecked-filter-btn');

            if (toggle) {
                toggle.classList.toggle('is-on', enabled);
                toggle.setAttribute('aria-checked', enabled ? 'true' : 'false');
            }
            if (label) {
                label.textContent = enabled ? 'On' : 'Off';
                label.className = enabled
                    ? 'text-xs font-bold text-emerald-600 dark:text-emerald-400'
                    : 'text-xs font-bold text-slate-500 dark:text-slate-400';
            }
            if (controls) controls.classList.toggle('hidden', !enabled);
            if (note) note.classList.toggle('hidden', enabled);
            if (statusHeader) statusHeader.classList.toggle('hidden', !enabled);
            if (filterButton) filterButton.classList.toggle('hidden', !enabled);

            document.querySelectorAll('.lf-tbl').forEach(table => {
                table.classList.toggle('lf-reconcile-on', enabled);
                table.classList.toggle('lf-reconcile-off', !enabled);
            });

            if (!enabled) state.showUncheckedOnly = false;
        }

        function toggleReconcileFeature() {
            const currentValue = normalizeBooleanSetting(
                state.reconcileEnabled,
                true
            );
        
            // Toggle using the actual boolean value.
            const newValue = !currentValue;
        
            state.reconcileEnabled = newValue;
        
            if (!newValue) {
                state.showUncheckedOnly = false;
        
                if (currentSort.key === 'status') {
                    currentSort = {
                        key: 'date',
                        dir: 'desc'
                    };
                }
            }
        
            // Persist the exact boolean locally.
            saveState();
        
            // Update the UI immediately.
            updateReconcileUI();
            renderApp();
        
            /*
             * Upload the new value after the local state has been committed.
             * The upload code must use this exact boolean rather than deriving
             * it from a potentially stale profile/cloud value.
             */
            if (state.autoSync && resolveSyncTarget()) {
                scheduleUpload();
            }
        }

    // Update reconcile date
    function updateReconcileDate(dateStr) {
        const today = new Date().toISOString().split('T')[0];

        // Never allow a future reconciliation date.
        if (dateStr && dateStr > today) {
            dateStr = today;
        }

        state.lastCheckedDate = dateStr;
        saveState();

        // Force update the input immediately
        const reconcileInput = document.getElementById("reconcile-date");
        if (reconcileInput) {
            reconcileInput.value = dateStr;
            reconcileInput.setAttribute('value', dateStr);
            reconcileInput.max = today;
        }

        if (state.autoSync && resolveSyncTarget()) {
            renderApp();
            scheduleUpload();
        } else {
            renderApp();
        }
    }

        // Save sync settings
        function saveSyncSettings() {
            const masterUrlInput = document.getElementById('master-url-input');
        
            if (masterUrlInput) {
                setMasterUrl(masterUrlInput.value.trim());
            }
        
            saveState();
        
            showModal(
                'success',
                'Sync Settings Saved',
                'Your connection settings have been saved.'
            );
        
            if (typeof window.startupSync === 'function') {
                void window.startupSync();
            }
        
            switchTab('dashboard');
        }

        // Toggle auto sync
        function toggleAutoSync(checked) {
            state.autoSync = checked;
            saveState();
            if (checked && resolveSyncTarget()) scheduleUpload();
        }

        // ---- Account (login credentials) ----
        // Signing in is how your devices find each other: every device that
        // signs in to the same account shares one namespace and all profiles
        // sync across them automatically — there is no code to copy and paste.
        function populateAccountUI() {
            const acc = getAccount();
            const signedOut = document.getElementById('account-signed-out');
            const signedIn = document.getElementById('account-signed-in');
            if (signedOut) signedOut.classList.toggle('hidden', !!acc);
            if (signedIn) signedIn.classList.toggle('hidden', !acc);
            const emailLabel = document.getElementById('account-email-label');
            if (emailLabel) emailLabel.textContent = acc ? acc.email : '';
            const avatar = document.getElementById('account-avatar');
            if (avatar) avatar.textContent = acc ? acc.email.charAt(0).toUpperCase() : '✓';
        }

        // Call the backend's account endpoint (signup/login) and read the JSON.
        async function apiAccount(action, email, password) {
            if (!getMasterUrl()) {
                showModal('error', 'Set Up Sync First', 'Paste your Apps Script Master URL in "API Sync Parameters" below before creating an account.');
                return null;
            }
            const response = await fetch(`${getMasterUrl()}?action=${action}&email=${encodeURIComponent(email)}&password=${encodeURIComponent(password)}`);
            return safeParseJSON(response);
        }

        async function signUp() {
            const email = (document.getElementById('account-email').value || '').trim();
            const password = document.getElementById('account-password').value || '';
            if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { showModal('error', 'Invalid Email', 'Enter a valid email address.'); return; }
            if (password.length < 6) { showModal('error', 'Weak Password', 'Password must be at least 6 characters.'); return; }
            const oldUid = getUserId();
            try {
                const result = await apiAccount('signup', email, password);
                if (!result || result.status !== 'success' || !result.token) {
                    showModal('error', 'Sign Up Failed', (result && result.message) || 'Could not create your account.');
                    return;
                }
                await adoptAccountWorkspace(result, oldUid);
            } catch (err) { showModal('error', 'Sign Up Failed', 'Could not reach the cloud. Check your connection and the Master URL.'); }
        }

        async function logIn() {
            const email = (document.getElementById('account-email').value || '').trim();
            const password = document.getElementById('account-password').value || '';
            if (!email || !password) { showModal('error', 'Missing Details', 'Enter your email and password.'); return; }
            const oldUid = getUserId();
            try {
                const result = await apiAccount('login', email, password);
                if (!result || result.status !== 'success' || !result.token) {
                    showModal('error', 'Login Failed', (result && result.message) || 'Could not log in.');
                    return;
                }
                await adoptAccountWorkspace(result, oldUid);
            } catch (err) { showModal('error', 'Login Failed', 'Could not reach the cloud. Check your connection and the Master URL.'); }
        }

        // Adopt the account's workspace: save the credentials, migrate any
        // tabs provisioned under this device's old anonymous uid into the
        // account's namespace, then re-sync so every profile appears here.
        async function adoptAccountWorkspace(acc, oldUid) {
            saveAccount(acc);
        
            if (
                getMasterUrl() &&
                oldUid &&
                oldUid !== acc.uid
            ) {
                try {
                    await fetch(
                        `${getMasterUrl()}?action=claim&uid=${acc.uid}&from=${oldUid}${authQuery()}`
                    );
                } catch (err) {
                    console.warn(
                        'Account tab adoption failed:',
                        err
                    );
                }
            }
        
            populateAccountUI();
        
            showModal(
                'success',
                'Signed In',
                'You are signed in as ' +
                    acc.email +
                    '. All your profiles now sync automatically across every device signed in to this account.'
            );
        
            if (typeof window.startupSync === 'function') {
                void window.startupSync();
            }
        }
        function logOut() {
            const acc = getAccount();
        
            if (acc && getMasterUrl()) {
                try {
                    fetch(
                        `${getMasterUrl()}?action=logout&email=${encodeURIComponent(
                            acc.email
                        )}&token=${encodeURIComponent(
                            acc.token
                        )}`
                    );
                } catch (err) {
                    console.warn(
                        'Cloud logout request failed:',
                        err
                    );
                }
            }
        
            saveAccount(null);
        
            // Fresh anonymous namespace so this shared device starts clean.
            localStorage.removeItem('lf_uid');
        
            populateAccountUI();
        
            showModal(
                'success',
                'Signed Out',
                'This device is now using a private anonymous workspace. Sign in again to reconnect your profiles.'
            );
        
            if (typeof window.startupSync === 'function') {
                void window.startupSync();
            }
        }

        // If the backend says our credentials are no longer valid (e.g. the
        // token was rotated out by another device), drop the account so the
        // app falls back to its isolated anonymous workspace instead of
        // failing every sync.
        function handleAuthFailure(result) {
            if (result && result.status === 'error' && /not authenticated/i.test(result.message || '')) {
                saveAccount(null);
                populateAccountUI();
                return true;
            }
            return false;
        }

        // Copy apps script
        async function copyAppsScript() {
            const textarea = document.getElementById("apps-script-code");

            if (!textarea) return;

            try {
                await navigator.clipboard.writeText(textarea.value);

                showModal(
                    "success",
                    "Copied!",
                    "Apps Script webhook code copied to clipboard."
                );
            } catch (err) {
                textarea.select();
                textarea.setSelectionRange(0, textarea.value.length);

                const copied = document.execCommand("copy");

                if (copied) {
                    showModal(
                        "success",
                        "Copied!",
                        "Apps Script webhook code copied to clipboard."
                    );
                } else {
                    showModal(
                        "error",
                        "Copy Failed",
                        "Please select the code manually and press Ctrl+C."
                    );
                }
            }
        }

        function populateExportProfileOptions() {
            const select = document.getElementById("export-profile");
            const optionsHost = document.getElementById("export-profile-options");
            const trigger = document.getElementById("export-profile-trigger");
            const menu = document.getElementById("export-profile-menu");
            const search = document.getElementById("export-profile-search");
            if (!select || !optionsHost || !trigger || !menu) return;

            const profiles = typeof getProfiles === "function" ? getProfiles() : [];
            const active = profiles.filter(profile => profile && profile.archived !== true);
            const archived = profiles.filter(profile => profile && profile.archived === true);
            const previousValue = select.value;
            const preferredId = profiles.some(profile => String(profile.id) === String(previousValue))
                ? String(previousValue)
                : (profiles.some(profile => String(profile.id) === String(state.activeProfileId) && profile.archived !== true)
                    ? String(state.activeProfileId)
                    : String(active[0]?.id || archived[0]?.id || ""));

            select.replaceChildren();
            optionsHost.replaceChildren();
            const addGroup = (label, entries) => {
                if (!entries.length) return;
                const optionGroup = document.createElement("optgroup");
                optionGroup.label = `${label} (${entries.length})`;
                const heading = document.createElement("div");
                heading.className = "lf-profile-group";
                heading.textContent = `${label} (${entries.length})`;
                heading.dataset.group = label.toLowerCase();
                optionsHost.appendChild(heading);
                entries.forEach(profile => {
                    const id = String(profile.id);
                    const name = String(profile.name || "Unnamed profile");
                    const isCurrent = String(profile.id) === String(state.activeProfileId) && profile.archived !== true;
                    const displayName = isCurrent ? `${name} · Current` : (profile.archived === true ? `${name} · Archived` : name);
                    const nativeOption = document.createElement("option");
                    nativeOption.value = id;
                    nativeOption.textContent = displayName;
                    optionGroup.appendChild(nativeOption);

                    const item = document.createElement("button");
                    item.type = "button";
                    item.className = "lf-profile-option";
                    item.setAttribute("role", "option");
                    item.dataset.profileId = id;
                    item.dataset.search = `${name} ${displayName} ${profile.archived === true ? "archived" : "active"}`.toLowerCase();
                    item.setAttribute("aria-selected", id === preferredId ? "true" : "false");
                    const text = document.createElement("span");
                    text.className = "lf-profile-option-name";
                    text.textContent = displayName;
                    text.title = displayName;
                    const check = document.createElementNS("http://www.w3.org/2000/svg", "svg");
                    check.setAttribute("viewBox", "0 0 20 20");
                    check.setAttribute("fill", "currentColor");
                    check.setAttribute("aria-hidden", "true");
                    check.classList.add("lf-profile-option-check");
                    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
                    path.setAttribute("fill-rule", "evenodd");
                    path.setAttribute("d", "M16.704 5.29a1 1 0 0 1 .006 1.414l-7.2 7.25a1 1 0 0 1-1.42.003l-3.8-3.8a1 1 0 0 1 1.414-1.414l3.09 3.09 6.493-6.537a1 1 0 0 1 1.417-.006Z");
                    path.setAttribute("clip-rule", "evenodd");
                    check.appendChild(path);
                    item.append(text, check);
                    item.addEventListener("pointerenter", () => {
                        const overflow = Math.max(0, text.scrollWidth - text.clientWidth);
                        text.style.setProperty("--lf-profile-overflow", `${overflow}px`);
                    });
                    item.addEventListener("click", (event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        select.value = id;
                        select.dispatchEvent(new Event("change", { bubbles: true }));
                        updateExportProfilePicker();
                        // Close only the profile menu after a choice; keep Export Data open.
                        closeExportProfilePicker();
                        trigger.focus({ preventScroll: true });
                    });
                    optionsHost.appendChild(item);
                });
                select.appendChild(optionGroup);
            };
            addGroup("Active profiles", active);
            addGroup("Archived profiles", archived);

            if (!profiles.length) {
                const option = document.createElement("option");
                option.value = "";
                option.textContent = "No profiles available";
                option.disabled = true;
                option.selected = true;
                select.appendChild(option);
                optionsHost.innerHTML = '<div class="lf-profile-empty">No profiles available</div>';
            } else {
                select.value = preferredId;
            }
            updateExportProfilePicker();
            filterExportProfileOptions();
        }

        function updateExportProfilePicker() {
            const select = document.getElementById("export-profile");
            const trigger = document.getElementById("export-profile-trigger");
            const name = trigger?.querySelector(".lf-profile-trigger-name");
            const meta = trigger?.querySelector(".lf-profile-trigger-meta");
            if (!select || !trigger || !name || !meta) return;
            const option = select.selectedOptions?.[0];
            name.textContent = option?.textContent || "No profiles available";
            name.title = name.textContent;
            const profile = (typeof getProfiles === "function" ? getProfiles() : []).find(item => String(item.id) === String(select.value));
            meta.textContent = !profile ? "Select an active or archived profile" : (profile.archived === true ? "Archived profile" : (String(profile.id) === String(state.activeProfileId) ? "Currently active profile" : "Active profile"));
            document.querySelectorAll("#export-profile-options .lf-profile-option").forEach(item => {
                item.setAttribute("aria-selected", item.dataset.profileId === String(select.value) ? "true" : "false");
            });
        }

        function positionExportProfilePicker() {
            const trigger = document.getElementById("export-profile-trigger");
            const menu = document.getElementById("export-profile-menu");
            if (!trigger || !menu || menu.classList.contains("hidden")) return;
            const rect = trigger.getBoundingClientRect();
            const vv = window.visualViewport;
            const viewportWidth = Math.floor(vv?.width || document.documentElement.clientWidth || window.innerWidth);
            const viewportHeight = Math.floor(vv?.height || document.documentElement.clientHeight || window.innerHeight);
            const viewportTop = Math.max(0, Math.floor(vv?.offsetTop || 0));
            const margin = 12;
            const viewportBottom = viewportTop + viewportHeight;
            const width = Math.max(0, Math.min(rect.width, viewportWidth - margin * 2));
            menu.style.width = `${width}px`;
            menu.style.left = `${Math.max(margin, Math.min(rect.left, viewportWidth - width - margin))}px`;
            menu.style.right = "auto";
            menu.style.height = "auto";
            menu.style.maxHeight = `${Math.max(120, Math.min(520, viewportHeight - margin * 2))}px`;
            menu.style.overflow = "hidden";
            const desiredHeight = Math.min(menu.scrollHeight, Math.max(120, Math.min(520, viewportHeight - margin * 2)));
            const roomBelow = Math.max(0, viewportBottom - rect.bottom - margin - 6);
            const roomAbove = Math.max(0, rect.top - viewportTop - margin - 6);
            const openBelow = roomBelow >= Math.min(desiredHeight, 180) || roomBelow >= roomAbove;
            const availableHeight = Math.max(100, Math.min(desiredHeight, openBelow ? roomBelow : roomAbove));
            /* Give the menu a real bounded height so its profile list—not the page or modal—scrolls on touch devices. */
            menu.style.height = `${Math.min(desiredHeight, availableHeight)}px`;
            menu.style.maxHeight = `${Math.min(desiredHeight, availableHeight)}px`;
            menu.style.top = `${openBelow ? Math.max(viewportTop + margin, rect.bottom + 6) : Math.max(viewportTop + margin, rect.top - availableHeight - 6)}px`;
        }

        function openExportProfilePicker() {
            const trigger = document.getElementById("export-profile-trigger");
            const menu = document.getElementById("export-profile-menu");
            if (!trigger || !menu) return;
            if (menu.parentElement !== document.body) document.body.appendChild(menu);
            menu.classList.remove("hidden");
            trigger.setAttribute("aria-expanded", "true");
            const search = document.getElementById("export-profile-search");
            if (search) { search.value = ""; filterExportProfileOptions(); }
            positionExportProfilePicker();
            if (search) search.focus({ preventScroll: true });
        }

        function closeExportProfilePicker() {
            document.getElementById("export-profile-menu")?.classList.add("hidden");
            document.getElementById("export-profile-trigger")?.setAttribute("aria-expanded", "false");
        }

        function toggleExportProfilePicker() {
            const menu = document.getElementById("export-profile-menu");
            if (menu?.classList.contains("hidden")) openExportProfilePicker();
            else closeExportProfilePicker();
        }

        function filterExportProfileOptions() {
            const query = (document.getElementById("export-profile-search")?.value || "").trim().toLowerCase();
            const items = [...document.querySelectorAll("#export-profile-options .lf-profile-option")];
            items.forEach(item => { item.classList.toggle("hidden", !item.dataset.search.includes(query)); });
            document.querySelectorAll("#export-profile-options .lf-profile-group").forEach(group => {
                const next = group.nextElementSibling;
                let hasVisible = false;
                let node = next;
                while (node && !node.classList.contains("lf-profile-group")) {
                    if (node.classList.contains("lf-profile-option") && !node.classList.contains("hidden")) hasVisible = true;
                    node = node.nextElementSibling;
                }
                group.classList.toggle("hidden", !hasVisible);
            });
            document.getElementById("export-profile-empty")?.classList.toggle("hidden", items.some(item => !item.classList.contains("hidden")));
        }

        document.getElementById("export-profile-trigger")?.addEventListener("click", toggleExportProfilePicker);
        document.getElementById("export-profile-search")?.addEventListener("input", filterExportProfileOptions);
        document.getElementById("export-profile-search")?.addEventListener("keydown", event => {
            if (event.key === "Escape") { event.preventDefault(); closeExportProfilePicker(); document.getElementById("export-profile-trigger")?.focus(); }
            if (event.key === "ArrowDown") { event.preventDefault(); document.querySelector("#export-profile-options .lf-profile-option:not(.hidden)")?.focus(); }
        });
        document.getElementById("export-profile-menu")?.addEventListener("keydown", event => {
            if (event.key === "Escape") { event.preventDefault(); closeExportProfilePicker(); document.getElementById("export-profile-trigger")?.focus(); }
        });
        document.addEventListener("pointerdown", event => {
            const picker = document.getElementById("export-profile-picker");
            const menu = document.getElementById("export-profile-menu");
            if (picker && !picker.contains(event.target) && !menu?.contains(event.target)) closeExportProfilePicker();
        });
        window.addEventListener("resize", positionExportProfilePicker, { passive: true });
        window.addEventListener("scroll", event => {
            const menu = document.getElementById("export-profile-menu");
            // Scroll events from the profile list bubble through window in capture phase.
            // Repositioning here makes the menu jump and prevents reliable touch scrolling.
            if (menu && (event.target === menu || menu.contains(event.target))) return;
            positionExportProfilePicker();
        }, { passive: true, capture: true });
        window.visualViewport?.addEventListener("resize", positionExportProfilePicker, { passive: true });
        // visualViewport resize handles keyboard appearance. Do not reposition on viewport
        // scroll: mobile browsers can emit it while users are interacting with the picker.

        function syncExportFormatPicker(value) {
            const select = document.getElementById("export-format");
            const label = document.getElementById("export-format-label");
            const menu = document.getElementById("export-format-menu");
            const trigger = document.getElementById("export-format-trigger");
            const normalized = value === "csv" ? "csv" : "pdf";
            if (select) select.value = normalized;
            if (label) label.textContent = normalized.toUpperCase();
            menu?.querySelectorAll('[data-export-format]').forEach(option => {
                const selected = option.dataset.exportFormat === normalized;
                option.setAttribute("aria-selected", String(selected));
                option.classList.toggle("bg-emerald-900/60", selected);
            });
            if (trigger) trigger.setAttribute("aria-expanded", String(Boolean(menu && !menu.classList.contains("hidden"))));
        }

        function toggleExportFormatMenu(forceOpen) {
            const menu = document.getElementById("export-format-menu");
            if (!menu) return;
            const shouldOpen = typeof forceOpen === "boolean" ? forceOpen : menu.classList.contains("hidden");
            menu.classList.toggle("hidden", !shouldOpen);
            document.getElementById("export-format-trigger")?.setAttribute("aria-expanded", String(shouldOpen));
            document.getElementById("export-format-chevron")?.classList.toggle("rotate-180", shouldOpen);
        }

        function selectExportFormat(value) {
            const select = document.getElementById("export-format");
            if (!select || !["csv", "pdf"].includes(value)) return;
            select.value = value;
            select.dispatchEvent(new Event("change", { bubbles: true }));
            syncExportFormatPicker(value);
            toggleExportFormatMenu(false);
        }

        document.addEventListener("click", event => {
            const picker = document.getElementById("export-format-picker");
            if (picker && !picker.contains(event.target)) toggleExportFormatMenu(false);
        });
        document.addEventListener("keydown", event => {
            if (event.key === "Escape") toggleExportFormatMenu(false);
        });

        function openExportModal() {
            const modal = document.getElementById("export-modal");
            if (!modal) return;

            const formatSelect = document.getElementById("export-format");
            if (formatSelect) formatSelect.value = "pdf";
            syncExportFormatPicker("pdf");
            toggleExportFormatMenu(false);
            populateExportProfileOptions();
            const allRadio = document.querySelector('input[name="exportType"][value="all"]');
            if (allRadio) allRadio.checked = true;

            const from = document.getElementById("export-from");
            const to = document.getElementById("export-to");
            if (from) from.value = "";
            if (to) to.value = "";

            modal.classList.remove("hidden");
            toggleExportRange();
        }

        function closeExportModal() {
            document.getElementById("export-modal")?.classList.add("hidden");
        }

        function toggleExportRange() {
            const selected = document.querySelector('input[name="exportType"]:checked');
            const range = selected?.value === "range";
            document.getElementById("export-range")?.classList.toggle("hidden", !range);
        }

        function startExport() {
            const selected = document.querySelector('input[name="exportType"]:checked');
            const format = document.getElementById("export-format")?.value || "pdf";
            const profileSelect = document.getElementById("export-profile");
            const profileId = profileSelect?.value || "";
            const profiles = typeof getProfiles === "function" ? getProfiles() : [];
            const profile = profiles.find(item => String(item.id) === String(profileId));

            if (!profile) {
                showModal("error", "Select a Profile", "Choose an active or archived profile to export.");
                return;
            }
            if (!selected) {
                showModal("error", "Export Failed", "Please choose what you want to export.");
                return;
            }

            // Use live state for the currently active profile so recent edits are included;
            // archived and inactive profiles are read directly from their own local data blob.
            const profileData = profile.id === state.activeProfileId
                ? { transactions: state.transactions }
                : (typeof loadProfileData === "function" ? loadProfileData(profile.id) : {});
            let data = Array.isArray(profileData?.transactions) ? [...profileData.transactions] : [];
            let rangeLabel = "All Transactions";

            if (selected.value === "range") {
                const from = document.getElementById("export-from")?.value || "";
                const to = document.getElementById("export-to")?.value || "";

                if (!from || !to) {
                    showModal("error", "Missing Dates", "Please select both a From date and a To date.");
                    return;
                }
                if (from > to) {
                    showModal("error", "Invalid Date Range", "The From date cannot be after the To date.");
                    return;
                }

                data = data.filter(tx => String(tx.date || "") >= from && String(tx.date || "") <= to);
                rangeLabel = `${from} to ${to}`;
                if (data.length === 0) {
                    showModal("error", "Nothing to Export", `There are no transactions for ${profile.name || "the selected profile"} between ${from} and ${to}.`);
                    return;
                }
            }

            if (data.length === 0) {
                showModal("error", "Nothing to Export", `There are no transactions to export for ${profile.name || "the selected profile"}.`);
                return;
            }

            const safeProfileName = String(profile.name || "Profile")
                .normalize("NFKD")
                .replace(/[^a-zA-Z0-9_-]+/g, "_")
                .replace(/^_+|_+$/g, "") || "Profile";
            const filenameSuffix = selected.value === "range"
                ? `_${document.getElementById("export-from").value}_${document.getElementById("export-to").value}`
                : "";
            const baseName = `LedgerFlow_${safeProfileName}_Transactions${filenameSuffix}`;
            const reportLabel = `${profile.name || "Selected Profile"} · ${rangeLabel}`;

            closeExportModal();
            if (format === "csv") {
                exportCSV(data, baseName);
            } else {
                exportPDF(data, reportLabel);
            }
        }

        // Serialize transactions to CSV text (pure helper shared by export
        // and the import round-trip).
        function transactionsToCSV(data) {
            const escapeCSV = value => {
                const text = String(value ?? "");
                return `"${text.replace(/"/g, '""')}"`;
            };

            const rows = [["ID", "Date", "Type", "Description", "Amount"]];

            [...data]
                .sort((a, b) => new Date(a.date) - new Date(b.date))
                .forEach(tx => {
                    rows.push([
                        tx.id,
                        tx.date,
                        tx.type,
                        tx.description,
                        Number(tx.amount || 0).toFixed(2)
                    ]);
                });

            return rows.map(row => row.map(escapeCSV).join(",")).join("\r\n") + "\r\n";
        }

        // Native Android export bridge. Capacitor WebView downloads are not
        // reliable with blob/object URLs, so the installed app writes bytes
        // directly into Downloads/LedgerFlow through the native plugin.
        function getLedgerFlowExportPlugin() {
            const plugins = window.Capacitor?.Plugins;
            return plugins?.LedgerFlowExport || plugins?.ExportFilePlugin || null;
        }

        function blobToBase64(blob) {
            return new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onerror = () => reject(reader.error || new Error('Unable to prepare export file.'));
                reader.onload = () => {
                    const value = String(reader.result || '');
                    const comma = value.indexOf(',');
                    resolve(comma >= 0 ? value.slice(comma + 1) : value);
                };
                reader.readAsDataURL(blob);
            });
        }

        async function saveExportBlob(blob, filename, mimeType) {
            const nativeExport = getLedgerFlowExportPlugin();
            if (nativeExport?.saveBase64) {
                try {
                    const data = await blobToBase64(blob);
                    const result = await nativeExport.saveBase64({ filename, mimeType, data });
                    if (result?.uri) return result;
                } catch (error) {
                    console.warn('Native Android export failed; falling back to browser download.', error);
                }
            }

            const url = URL.createObjectURL(blob);
            try {
                const link = document.createElement('a');
                link.href = url;
                link.download = filename;
                link.rel = 'noopener';
                link.style.display = 'none';
                document.body.appendChild(link);
                link.click();
                link.remove();
                return { uri: url, filename };
            } finally {
                setTimeout(() => URL.revokeObjectURL(url), 2000);
            }
        }

        // Export CSV
        function exportCSV(data = state.transactions, baseName = `LedgerFlow_Transactions`) {
            if (!Array.isArray(data) || data.length === 0) {
                showModal("error", "Export Failed", "No transactions to export.");
                return;
            }

            const filename = `${baseName}_${new Date().toISOString().split("T")[0]}.csv`;
            const blob = new Blob([transactionsToCSV(data)], { type: "text/csv;charset=utf-8" });
            saveExportBlob(blob, filename, "text/csv;charset=utf-8")
                .then(() => showModal("success", "Export Complete", `Saved ${filename} to your Downloads folder.`))
                .catch(error => showModal("error", "Export Failed", error?.message || "Unable to save the CSV file."));
        }

        // Tolerant CSV parser: matches header columns by name (case-insensitive),
        // handles quoted fields and escaped quotes, skips malformed rows.
        function parseCSV(text) {
            const lines = String(text || '').split(/\r?\n/).filter(l => l.trim() !== '');
            if (lines.length < 2) return [];
            const header = parseCSVLine(lines[0]).map(h => String(h).trim().toLowerCase());
            const col = { id: header.indexOf('id'), date: header.indexOf('date'), type: header.indexOf('type'), desc: Math.max(header.indexOf('description'), header.indexOf('desc')), amount: header.indexOf('amount') };
            if (col.date < 0 || col.amount < 0) return [];
            const rows = [];
            for (let i = 1; i < lines.length; i++) {
                const cells = parseCSVLine(lines[i]);
                const row = {
                    date: col.date >= 0 ? String(cells[col.date] || '').trim() : '',
                    description: col.desc >= 0 ? String(cells[col.desc] || '').trim() : '',
                    amount: col.amount >= 0 ? parseFloat(String(cells[col.amount] || '').replace(/[₹,\s]/g, '')) : NaN,
                    type: col.type >= 0 ? String(cells[col.type] || '').trim() : ''
                };
                if (col.id >= 0) row.id = String(cells[col.id] || '').trim();
                if (!row.date || isNaN(row.amount)) continue;
                if (!/^receive|^income|^payment|^expense/i.test(row.type)) row.type = 'Payment';
                if (row.type.toLowerCase().startsWith('receive') || row.type.toLowerCase().startsWith('income')) row.type = 'Receive';
                else row.type = 'Payment';
                row.amount = Math.abs(row.amount);
                rows.push(row);
            }
            return rows;
        }

        // Split one CSV line honoring double-quoted fields and "" escapes.
        function parseCSVLine(line) {
            const cells = [];
            let cur = '', inQ = false;
            for (let i = 0; i < line.length; i++) {
                const ch = line[i];
                if (inQ) {
                    if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
                    else if (ch === '"') { inQ = false; }
                    else cur += ch;
                } else if (ch === '"') { inQ = true; }
                else if (ch === ',') { cells.push(cur); cur = ''; }
                else cur += ch;
            }
            cells.push(cur);
            return cells;
        }

        // Parse CSV text, dedupe against current transactions, and append the new rows.
        // Returns { added, skipped }.
        function importCSVText(text) {
            const parsed = parseCSV(text);
            const existing = new Set(state.transactions.map(tx => tx.id));
            const added = [], skipped = [];
            parsed.forEach(row => {
                const id = row.id || (row.date + '|' + row.description + '|' + row.amount);
                const dup = existing.has(id) ||
                    state.transactions.some(tx => tx.date === row.date && tx.description === row.description && tx.amount === row.amount);
                if (dup) { skipped.push(row); return; }
                const tx = {
                    id: row.id || crypto.randomUUID(),
                    date: row.date,
                    type: row.type,
                    description: row.description,
                    amount: row.amount,
                    timestamp: Date.now()
                };
                added.push(tx);
                existing.add(tx.id);
            });
            if (added.length) {
                try {
                    if (typeof createLocalBackup === 'function') createLocalBackup(state.activeProfileId, 'before-bulk-import');
                } catch (backupError) {
                    showModal('error', 'Safety Backup Failed', backupError.message || 'The CSV import was cancelled.');
                    return { added: 0, skipped: parsed.length };
                }
                pushUndo('CSV import (' + added.length + ' transaction' + (added.length === 1 ? '' : 's') + ')', () => {
                    state.transactions = state.transactions.filter(tx => !added.some(imported => imported.id === tx.id));
                    addManyToRecentlyDeleted(added.map(tx => ({ id: tx.id, type: 'transaction', date: tx.date, txType: tx.type, description: tx.description, amount: tx.amount, timestamp: tx.timestamp, source: 'CSV import undo' })));
                    saveState(); renderApp(); if (state.autoSync && resolveSyncTarget()) scheduleUpload();
                });
                state.transactions = state.transactions.concat(added);
                saveState();
                if (state.autoSync) scheduleUpload();
                renderApp();
            }
            return { added: added.length, skipped: skipped.length };
        }

        // Wire-up for the hidden file input.
        function importCSVFile(event) {
            const file = event.target.files && event.target.files[0];
            if (!file) return;
            hideBackupImportWarning();
            const reader = new FileReader();
            reader.onload = () => {
                const result = importCSVText(reader.result || '');
                showModal('success', 'CSV Import Complete', `Imported ${result.added} transaction${result.added === 1 ? '' : 's'}${result.skipped ? `, skipped ${result.skipped} duplicate${result.skipped === 1 ? '' : 's'}` : ''}.`);
            };
            reader.readAsText(file);
            event.target.value = '';
        }

        // Export PDF — opens a print-ready report so the user can choose
        // "Save as PDF" on desktop/mobile browsers without sending data anywhere.
        function exportPDF(data = state.transactions, rangeLabel = "All Transactions") {
            if (!Array.isArray(data) || data.length === 0) {
                showModal("error", "Export Failed", "No transactions to export.");
                return;
            }

            const sorted = [...data].sort((a, b) => new Date(a.date) - new Date(b.date));
            const totalReceived = sorted
                .filter(tx => tx.type === "Receive")
                .reduce((sum, tx) => sum + Number(tx.amount || 0), 0);
            const totalPayments = sorted
                .filter(tx => tx.type === "Payment")
                .reduce((sum, tx) => sum + Number(tx.amount || 0), 0);
            const balance = totalReceived - totalPayments;

            const formatMoney = amount =>
                `₹${Number(amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

            const formatDate = value => {
                const date = new Date(value);
                return Number.isNaN(date.getTime())
                    ? escapeHTML(String(value || ""))
                    : date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
            };

            const tableRows = sorted.map(tx => {
                const income = tx.type === "Receive";
                const typeLabel = income ? "Income" : "Expense";
                const sign = income ? "+" : "-";
                const color = income ? "#059669" : "#e11d48";
                return `<tr>
                    <td>${formatDate(tx.date)}</td>
                    <td>${typeLabel}</td>
                    <td>${escapeHTML(tx.description)}</td>
                    <td style="text-align:right;color:${color};font-weight:600">${sign} ${formatMoney(tx.amount)}</td>
                </tr>`;
            }).join("");

            const generatedOn = new Date().toLocaleDateString("en-IN", {
                day: "2-digit",
                month: "long",
                year: "numeric"
            });

            const reportHTML = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>LedgerFlow Financial Report</title>
        <style>
        * { box-sizing: border-box; }
        @page { size: A4; margin: 14mm; }
        html, body {
            background: #ffffff !important;
            color: #1e293b !important;
            margin: 0;
            padding: 0;
            font-family: Arial, sans-serif;
            color-scheme: light only;
        }
        body { background-color: #ffffff !important; }
        h1 { color: #059669; font-size: 24px; margin: 0 0 4px; }
        h2 { color: #64748b; font-size: 13px; font-weight: 400; margin: 0; }
        .summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 22px 0; }
        .summary-box { padding: 13px; border-radius: 8px; background: #f8fafc !important; border: 1px solid #e2e8f0; }
        .label { font-size: 9px; color: #64748b; text-transform: uppercase; font-weight: 700; }
        .value { font-size: 17px; font-weight: 700; margin-top: 5px; }
        table { width: 100%; border-collapse: collapse; margin-top: 14px; background: #ffffff !important; }
        thead { display: table-header-group; background: #ffffff !important; }
        tbody, tr { background: #ffffff !important; }
        tr { page-break-inside: avoid; }
        th { background: #f1f5f9 !important; padding: 8px 9px; text-align: left; font-size: 9px; text-transform: uppercase; color: #64748b; border-bottom: 2px solid #e2e8f0; }
        td { background: #ffffff !important; padding: 8px 9px; border-bottom: 1px solid #e2e8f0; font-size: 10px; }
        .footer { margin-top: 20px; font-size: 9px; color: #94a3b8; text-align: center; }
        @media print {
            html, body, table, tbody, tr, td { background: #ffffff !important; }
            body { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
        }
    </style>

<style id="lf-cash-flow-amount-single-line-final">
@media (max-width: 639px) {
  #avg-income-text,
  #avg-expense-text {
    display: block !important;
    width: 100% !important;
    min-width: 0 !important;
    max-width: 100% !important;
    white-space: nowrap !important;
    overflow: hidden !important;
    text-overflow: clip !important;
    overflow-wrap: normal !important;
    word-break: keep-all !important;
    font-size: clamp(12px, 3.5vw, 14px) !important;
    line-height: 1.35 !important;
    letter-spacing: -0.04em !important;
    font-variant-numeric: tabular-nums !important;
  }
}
</style>
</head>
<body>
    <h1>LedgerFlow Financial Report</h1>
    <h2>${escapeHTML(rangeLabel)} · Generated on ${generatedOn}</h2>

    <div class="summary">
        <div class="summary-box">
            <div class="label">Total Income</div>
            <div class="value" style="color:#059669">${formatMoney(totalReceived)}</div>
        </div>
        <div class="summary-box">
            <div class="label">Total Expenses</div>
            <div class="value" style="color:#e11d48">${formatMoney(totalPayments)}</div>
        </div>
        <div class="summary-box">
            <div class="label">Net Balance</div>
            <div class="value" style="color:${balance >= 0 ? "#059669" : "#e11d48"}">${formatMoney(balance)}</div>
        </div>
    </div>

    <table>
        <thead>
            <tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col">Description</th><th scope="col" style="text-align:right">Amount</th></tr>
        </thead>
        <tbody>${tableRows}</tbody>
    </table>

    <div class="footer">LedgerFlow Personal Accounting · ${sorted.length} transaction${sorted.length === 1 ? "" : "s"}</div>

    <!-- Mobile Transaction Details Popup -->
    <div id="mobile-tx-details-modal"
         class="lf-mobile-detail-modal hidden"
         aria-hidden="true"
         role="dialog"
         aria-modal="true"
         aria-labelledby="mobile-tx-details-title"
         onclick="if (event.target === this) closeMobileTransactionDetails()">
        <div class="lf-mobile-detail-sheet" onclick="event.stopPropagation()">
            <div id="mobile-tx-details-content"></div>
        </div>
    </div>


</body>
</html>`;

            const nativeExport = getLedgerFlowExportPlugin();
            if (nativeExport?.printHtml) {
                nativeExport.printHtml({ html: reportHTML, title: "LedgerFlow Financial Report" })
                    .then(() => showModal("success", "PDF Preview Ready", "Android's PDF preview is open. Press the Android Back button to return to LedgerFlow."))
                    .catch(error => {
                        console.warn('Native PDF preview failed; falling back to browser print.', error);
                        openBrowserPrintPreview(reportHTML);
                    });
                return;
            }

            openBrowserPrintPreview(reportHTML);
        }

        function openBrowserPrintPreview(reportHTML) {
            const printWindow = window.open("", "_blank");
            if (!printWindow) {
                showModal("error", "Popup Blocked", "Allow pop-ups for LedgerFlow, then try exporting the PDF again.");
                return;
            }

            printWindow.document.open();
            printWindow.document.write(reportHTML);
            printWindow.document.close();
            printWindow.focus();

            setTimeout(() => {
                printWindow.print();
            }, 400);
        }

        // ==========================================================
        // PROFILE MANAGER (Settings panel)
        // ==========================================================

        function toggleProfileManager() {
        const content = document.getElementById(
        'profile-manager-content'
        );
        
        const toggle = document.getElementById(
            'profile-manager-toggle'
        );
        
        const chevron = document.getElementById(
            'profile-manager-chevron'
        );
        
        if (!content || !toggle || !chevron) {
            return;
        }
        
        const isCollapsed = content.classList.contains(
            'profile-manager-collapsed'
        );
        
        if (isCollapsed) {
            // OPEN: Start from zero height and smoothly expand.
            content.classList.remove(
                'profile-manager-collapsed'
            );
        
            content.style.maxHeight = '0px';
        
            // Force the browser to register the starting height.
            void content.offsetHeight;
        
            content.style.maxHeight =
                content.scrollHeight + 'px';
        
            content.style.opacity = '1';
        
            chevron.classList.add(
                'rotate-180'
            );
        
            toggle.setAttribute(
                'aria-expanded',
                'true'
            );
        
            const handleOpenEnd = (event) => {
                if (event.propertyName !== 'max-height') {
                    return;
                }
        
                if (
                    !content.classList.contains(
                        'profile-manager-collapsed'
                    )
                ) {
                    content.style.maxHeight = '5000px';
                }
        
                content.removeEventListener(
                    'transitionend',
                    handleOpenEnd
                );
            };
        
            content.addEventListener(
                'transitionend',
                handleOpenEnd
            );
        } else {
            // CLOSE: First set the exact current height.
            content.style.maxHeight = content.scrollHeight + 'px';

            content.style.opacity = '1';

            // Force the browser to register the current height.
            void content.offsetHeight;

            // Then animate down to zero.
            requestAnimationFrame(() => {
                content.classList.add('profile-manager-collapsed');
                content.style.maxHeight = '0px';
            });

            chevron.classList.remove('rotate-180');

            toggle.setAttribute('aria-expanded', 'false');
        }
    }    

        // ==========================================================
        // OPTIONAL FEATURES (Settings panel)
        // ==========================================================

        function toggleOptionalFeatures() {
            const content = document.getElementById('optional-features-content');
            const toggle = document.getElementById('optional-features-toggle');
            const chevron = document.getElementById('optional-features-chevron');
            if (!content || !toggle || !chevron) {
                return;
            }

            const isCollapsed = content.classList.contains('optional-features-collapsed');

            if (isCollapsed) {
                // OPEN: Start from zero height and smoothly expand.
                content.classList.remove('optional-features-collapsed');

                content.style.maxHeight = '0px';

                // Force the browser to register the starting height.
                void content.offsetHeight;

                content.style.maxHeight = content.scrollHeight + 'px';

                content.style.opacity = '1';

                chevron.classList.add('rotate-180');

                toggle.setAttribute('aria-expanded', 'true');

                const handleOpenEnd = (event) => {
                    if (event.propertyName !== 'max-height') {
                        return;
                    }

                    if (!content.classList.contains('optional-features-collapsed')) {
                        content.style.maxHeight = '5000px';
                    }

                    content.removeEventListener('transitionend', handleOpenEnd);
                };

                content.addEventListener('transitionend', handleOpenEnd);
            } else {
                // CLOSE: First set the exact current height.
                content.style.maxHeight = content.scrollHeight + 'px';

                content.style.opacity = '1';

                // Force the browser to register the current height.
                void content.offsetHeight;

                // Then animate down to zero.
                requestAnimationFrame(() => {
                    content.classList.add('optional-features-collapsed');

                    content.style.maxHeight = '0px';
                });

                chevron.classList.remove('rotate-180');

                toggle.setAttribute('aria-expanded', 'false');
            }
        }


        function renderProfileManager() {
            const activeList = document.getElementById('profile-manager-list');

            const activeEmpty =
                document.getElementById(
                    'profile-manager-empty'
                );

            const archiveSection =
                document.getElementById(
                    'profile-manager-archive-section'
                );

            const archiveList =
                document.getElementById(
                    'profile-manager-archive-list'
                );

            const archiveCount =
            document.getElementById(
            'profile-archive-count'
            );
            
            const activeCount =
            document.getElementById(
            'profile-active-count'
            );
            
            if (!activeList) return;
            
            activeList.innerHTML = '';
            
            if (archiveList) {
            archiveList.innerHTML = '';
            }
            
            let activeProfiles = getActiveProfiles();
            if (activeProfiles.length && !activeProfiles.some(profile => profile.isMainProfile === true)) {
                const profiles = getProfiles();
                const firstId = activeProfiles[0].id;
                profiles.forEach(profile => { profile.isMainProfile = profile.id === firstId; });
                saveProfiles(profiles);
                activeProfiles = getActiveProfiles();
            }
            
            const archivedProfiles =
            getArchivedProfiles();
            
            const totalProfileCount =
            activeProfiles.length +
            archivedProfiles.length;
            
            const profileTotalCount =
            document.getElementById(
            'profile-total-count'
            );
            
            if (profileTotalCount) {
            profileTotalCount.textContent =
            totalProfileCount +
            (
            totalProfileCount === 1
            ? ' Profile'
            : ' Profiles'
            );
            }
            
            if (activeCount) {
            activeCount.textContent =
            activeProfiles.length;
            }

            if (activeEmpty) {
                activeEmpty.classList.toggle(
                    'hidden',
                    activeProfiles.length > 0
                );
            }

            if (archiveSection) {
                archiveSection.classList.toggle(
                    'hidden',
                    archivedProfiles.length === 0
                );
            }

            if (archiveCount) {
                archiveCount.textContent =
                    archivedProfiles.length;
            }

            function createProfileRow(
                profile,
                archived
            ) {
                const data =
                    loadProfileData(profile.id);

                const isActive =
                    !archived &&
                    profile.id === state.activeProfileId;

                const txCount =
                    Array.isArray(data.transactions)
                        ? data.transactions.length
                        : 0;

                const row =
                    document.createElement('div');

                row.dataset.profileId = profile.id;
                row.draggable = false;
                row.addEventListener('dragstart', event => event.preventDefault());
                row.className =
                    "flex flex-col sm:flex-row sm:items-center gap-3 p-3 rounded-xl border transition-colors " +
                    (
                        archived
                            ? "border-slate-200 dark:border-slate-700 bg-slate-100/50 dark:bg-slate-900/50 opacity-80"
                            : (
                                isActive
                                    ? "border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/20"
                                    : "border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/30"
                            )
                    );

                const left =
                    document.createElement('div');

                left.className =
                    "flex items-center gap-3 min-w-0 flex-1";

                const dragHandle = document.createElement('button');
                dragHandle.type = 'button';
                dragHandle.className = 'flex-shrink-0 w-8 h-10 rounded-lg text-slate-400 hover:text-emerald-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-grab active:cursor-grabbing select-none';
                dragHandle.style.touchAction = 'none';
                dragHandle.setAttribute('aria-label', 'Hold and drag to reorder profile');
                dragHandle.title = 'Hold and drag to reorder';
                dragHandle.textContent = '⠿';
                dragHandle.style.fontSize = '24px';
                dragHandle.style.lineHeight = '1';
                dragHandle.addEventListener('pointerdown', event => beginProfilePointerDrag(event, profile.id, dragHandle));
                left.appendChild(dragHandle);

                const avatar =
                    document.createElement('span');

                avatar.className =
                    "w-9 h-9 rounded-xl text-white flex items-center justify-center text-sm font-bold flex-shrink-0";

                avatar.style.background =
                    PROFILE_COLORS[
                        profile.color %
                        PROFILE_COLORS.length
                    ];

                avatar.textContent =
                    (profile.name || '?')
                        .charAt(0)
                        .toUpperCase();

                const meta =
                    document.createElement('div');

                meta.className = "min-w-0";

                const nameRow =
                    document.createElement('div');

                nameRow.className =
                    "flex items-center gap-2 flex-wrap";

                const nameSpan =
                    document.createElement('span');

                nameSpan.className =
                    "text-sm font-bold text-slate-800 dark:text-slate-100 truncate";

                nameSpan.textContent =
                    profile.name;

                nameRow.appendChild(nameSpan);

                if (isActive) {
                    const activeBadge =
                        document.createElement('span');

                    activeBadge.className =
                        "text-[10px] font-bold text-white bg-emerald-600 px-2 py-0.5 rounded-full";

                    activeBadge.textContent =
                        "Active";

                    nameRow.appendChild(
                        activeBadge
                    );
                }

                if (!archived && profile.id === getMainProfileId()) {
                    const mainBadge = document.createElement('span');
                    mainBadge.className = "text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-900/40 px-2 py-0.5 rounded-full";
                    mainBadge.textContent = 'Main';
                    nameRow.appendChild(mainBadge);
                }

                if (archived) {
                    const archivedBadge =
                        document.createElement('span');

                    archivedBadge.className =
                        "text-[10px] font-bold text-slate-600 dark:text-slate-300 bg-slate-200 dark:bg-slate-700 px-2 py-0.5 rounded-full";

                    archivedBadge.textContent =
                        "Archived";

                    nameRow.appendChild(
                        archivedBadge
                    );
                }

                const sub =
                    document.createElement('div');

                sub.className =
                    "text-[11px] text-slate-400 font-medium mt-0.5";

                const syncLabel =
                    data.tabName
                        ? 'Auto tab ready'
                        : (
                            data.sheetId
                                ? 'Legacy sheet linked'
                                : 'No cloud sync'
                        );

                sub.textContent =
                    txCount +
                    (
                        txCount === 1
                            ? ' transaction'
                            : ' transactions'
                    ) +
                    ' · ' +
                    syncLabel;

                const syncStatus =
                    document.createElement('div');

                syncStatus.className =
                    "text-[11px] font-medium mt-0.5 " +
                    (
                        data.lastSyncTime
                            ? "text-slate-500 dark:text-slate-400"
                            : "text-amber-500 dark:text-amber-400"
                    );

                syncStatus.textContent =
                    archived
                        ? (
                            profile.archivedAt
                                ? 'Archived ' +
                                    new Date(
                                        profile.archivedAt
                                    ).toLocaleDateString(
                                        'en-IN',
                                        {
                                            day: 'numeric',
                                            month: 'short',
                                            year: 'numeric'
                                        }
                                    )
                                : 'Archived'
                        )
                        : (
                            data.lastSyncTime
                                ? 'Last synced ' +
                                    data.lastSyncTime
                                : 'Never synced'
                        );

                meta.appendChild(nameRow);
                meta.appendChild(sub);
                meta.appendChild(syncStatus);

                if (
                    data.sheetUrl &&
                    !archived
                ) {
                    const sheetLink =
                        document.createElement('a');

                    sheetLink.href =
                        data.sheetUrl;

                    sheetLink.target =
                        '_blank';

                    sheetLink.rel =
                        'noopener noreferrer';

                    sheetLink.className =
                        "text-[11px] font-bold text-sky-600 dark:text-sky-400 hover:text-sky-500 inline-flex items-center gap-1 mt-0.5";

                    sheetLink.textContent =
                        'Open sheet ↗';

                    meta.appendChild(
                        sheetLink
                    );
                }

                left.appendChild(avatar);
                left.appendChild(meta);
                row.appendChild(left);

                const actions =
                    document.createElement('div');

                actions.className =
                    "flex items-center gap-1.5 flex-wrap";

                if (archived) {
                    actions.appendChild(
                        makeProfileActionBtn(
                            'Restore',
                            'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40',
                            () => restoreProfile(profile)
                        )
                    );

                    actions.appendChild(
                        makeProfileActionBtn(
                            'Delete',
                            'text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40',
                            () => deleteProfile(profile)
                        )
                    );
                } else {
                    if (!isActive) {
                        actions.appendChild(
                            makeProfileActionBtn(
                                'Switch',
                                'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40',
                                () => switchProfile(
                                    profile.id
                                )
                            )
                        );
                    }

                    if (profile.id !== getMainProfileId()) {
                        actions.appendChild(makeProfileActionBtn(
                            'Set as Main',
                            'text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40',
                            () => setMainProfile(profile.id)
                        ));
                    }

                    actions.appendChild(
                        makeProfileActionBtn(
                            'Rename',
                            'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700',
                            () => renameProfile(
                                profile
                            )
                        )
                    );

                    actions.appendChild(
                        makeProfileActionBtn(
                            'Duplicate',
                            'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700',
                            () => duplicateProfile(
                                profile
                            )
                        )
                    );

                    actions.appendChild(
                        makeProfileActionBtn(
                            'Archive',
                            'text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40',
                            () => archiveProfile(
                                profile
                            )
                        )
                    );

                    actions.appendChild(
                        makeProfileActionBtn(
                            'Delete',
                            'text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40',
                            () => deleteProfile(
                                profile
                            )
                        )
                    );
                }

                row.appendChild(actions);

                return row;
            }

            activeProfiles.forEach(profile => {
                activeList.appendChild(
                    createProfileRow(
                        profile,
                        false
                    )
                );
            });

            archivedProfiles.forEach(profile => {
                if (!archiveList) return;

                archiveList.appendChild(
                    createProfileRow(
                        profile,
                        true
                    )
                );
            });
        }

        function makeProfileActionBtn(label, cls, onClick) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = label;
            btn.className = "text-[11px] font-bold px-2.5 py-1.5 rounded-lg transition-colors " + cls;
            btn.onclick = onClick;
            return btn;
        }

        // Case-insensitive duplicate-name check across profiles. Each
        // profile name becomes a tab name in the master sheet, so it must
        // be unique (Google Sheets tabs are unique too).
        function profileNameTaken(name, excludeId) {
            const trimmed = String(name || '').trim().toLowerCase();
            if (!trimmed) return false;
            return getProfiles().some(p => p.id !== excludeId && String(p.name || '').trim().toLowerCase() === trimmed);
        }

        // Track profile names the user explicitly deleted so adoptCloudProfiles
        // doesn't resurrect them from stale cloud tabs.
        function getDeletedProfiles() {
            try { return JSON.parse(localStorage.getItem('lf_deleted_profiles') || '[]'); } catch { return []; }
        }
        function markProfileDeleted(name) {
            const list = getDeletedProfiles();
            const key = String(name || '').trim().toLowerCase();
            if (key && !list.includes(key)) { list.push(key); localStorage.setItem('lf_deleted_profiles', JSON.stringify(list)); }
        }
        function clearDeletedProfile(name) {
            const key = String(name || '').trim().toLowerCase();
            const list = getDeletedProfiles().filter(n => n !== key);
            localStorage.setItem('lf_deleted_profiles', JSON.stringify(list));
        }

        // True when a cloud tab actually holds transactions. Used to decide
        // whether a deny-listed name is a deleted profile (empty ghost tab —
        // keep blocking) or a profile re-created on another device (real data —
        // re-adopt it).
        async function cloudTabHasRealData(cp) {
            try {
                const result = window.ledgerFlowApiRequest
                    ? await window.ledgerFlowApiRequest('read', { query: { tab: cp.tab || cp.name } })
                    : null;
                return !!(result && result.data && Array.isArray(result.data.transactions) && result.data.transactions.length > 0);
            } catch (err) {
                return false;
            }
        }

        async function createProfile(event) {
            event.preventDefault();
            const input = document.getElementById('new-profile-name');
            const name = (input.value || '').trim();
            if (!name) return;
            if (profileNameTaken(name)) {
                showModal('error', 'Duplicate Name', 'A profile named "' + name + '" already exists. Each profile needs a unique name — it becomes its own tab in the master sheet.');
                return;
            }
            clearDeletedProfile(name);
            const profiles = getProfiles();
            const newProfile = {
                id: crypto.randomUUID(),
                name: name.slice(0, 40),
                color: profiles.length % PROFILE_COLORS.length,
                createdAt: Date.now(),
                archived: false,
                archivedAt: null
            };
            saveProfileData(newProfile.id, { transactions: [], reconcileDate: '', reconcileEnabled: true, sheetId: '', sheetUrl: '', tabName: '', autoSync: true, lastSyncTime: null, lastSyncTimestamp: 0 });
            profiles.push(newProfile);
            saveProfiles(profiles);
            input.value = '';

            saveState();
            state.activeProfileId = newProfile.id;
            localStorage.setItem('lf_active_profile', newProfile.id);
            loadActiveProfileIntoState();
            const now = new Date();
            state.selectedMonth = String(now.getMonth());
            state.selectedYear = String(now.getFullYear());
            state.yearUserSelected = false;

            // With a Master URL set, the backend provisions a dedicated
            // tab in the master spreadsheet for this profile automatically.
            let provisioned = false;
            if (getMasterUrl()) provisioned = !!(await provisionProfileTab());

            renderProfileManager();
            renderApp();
            switchTab('dashboard');
            showModal('success', 'Profile Created', 'New profile "' + name + '" created and activated.' + (provisioned ? ' Its own tab in the master sheet is ready for cloud sync.' : ''));
        }

async function renameProfile(
    profile
) {
    const newName =
        (
            window.prompt(
                'Rename profile "' +
                    profile.name +
                    '":',
                profile.name
            ) ||
            ''
        )
            .trim();

    if (
        !newName ||
        newName ===
            profile.name
    ) {
        return;
    }

    if (
        profileNameTaken(
            newName,
            profile.id
        )
    ) {
        showModal(
            'error',
            'Duplicate Name',
            'A profile with this name already exists.'
        );

        return;
    }

    const profiles =
        getProfiles();

    const target =
        profiles.find(
            item =>
                item.id ===
                profile.id
        );

    if (!target) {
        return;
    }

    const oldName =
        target.name;

    target.name =
        newName.slice(
            0,
            40
        );

    target.updatedAt =
        Date.now();

    saveProfiles(
        profiles
    );

    const blob =
        loadProfileData(
            profile.id
        );

    if (
        blob.tabName &&
        getMasterUrl()
    ) {
        try {
            const result =
                window.ledgerFlowApiRequest
                    ? await window.ledgerFlowApiRequest(
                        'rename',
                        {
                            method:
                                'POST',

                            body: {
                                tab:
                                    blob.tabName,

                                name:
                                    target.name,

                                profileId:
                                    target.id
                            }
                        }
                    )
                    : null;

            if (
                result &&
                result.status ===
                    'success' &&
                result.tabName
            ) {
                blob.tabName =
                    result.tabName;

                blob.sheetUrl =
                    result.url ||
                    blob.sheetUrl;

                saveProfileData(
                    profile.id,
                    blob
                );

                if (
                    state.activeProfileId ===
                    profile.id
                ) {
                    state.tabName =
                        blob.tabName;

                    state.sheetUrl =
                        blob.sheetUrl;

                    saveState();
                }
            }
        } catch (error) {
            console.warn(
                'Tab rename failed:',
                error
            );

            target.name =
                oldName;

            target.updatedAt =
                Date.now();

            saveProfiles(
                profiles
            );

            renderProfileManager();
            renderProfileSwitcher();

            return;
        }
    }

    if (
        typeof scheduleUpload ===
        'function'
    ) {
        scheduleUpload();
    }

    renderProfileManager();
    renderProfileSwitcher();
}

        async function duplicateProfile(profile) {
            const newName = (window.prompt('Name for the duplicated profile:', profile.name + ' Copy') || '').trim();
            if (!newName) return;
            if (profileNameTaken(newName)) {
                showModal('error', 'Duplicate Name', 'A profile named "' + newName + '" already exists. Each profile needs a unique name — it becomes its own tab in the master sheet.');
                return;
            }
            clearDeletedProfile(newName);
            const srcData = loadProfileData(profile.id);
            const profiles = getProfiles();
            const newProfile = {
                id: crypto.randomUUID(),
                name: newName.slice(0, 40),
                color: profiles.length % PROFILE_COLORS.length,
                createdAt: Date.now(),
                archived: false,
                archivedAt: null
            };
            // Copy transactions/settings but NOT the sync link — every
            // profile must own its own tab, so the duplicate gets a
            // fresh one (auto-provisioned below when a Master URL is set).
            saveProfileData(newProfile.id, {
                transactions: (srcData.transactions || []).map(tx => ({ ...tx })),
                reconcileDate: srcData.reconcileDate || '',
                reconcileEnabled: normalizeBooleanSetting(
                    srcData.reconcileEnabled,
                    true
                ),
                sheetId: '',
                sheetUrl: '',
                tabName: '',
                autoSync: srcData.autoSync !== false,
                lastSyncTime: null,
                lastSyncTimestamp: 0
            });
            profiles.push(newProfile);
            saveProfiles(profiles);
            let provisioned = false;
            if (getMasterUrl()) provisioned = !!(await provisionProfileTab(newProfile.id));
            renderProfileManager();
            renderProfileSwitcher();
            showModal('success', 'Profile Duplicated', 'Created "' + newName + '" from "' + profile.name + '".' + (provisioned ? ' Its own tab in the master sheet is ready.' : ''));
        }

function archiveProfile(
    profile
) {
    const profiles =
        getProfiles();

    const activeProfiles =
        profiles.filter(
            item =>
                item.archived !==
                true
        );

    if (
        profile.archived ===
            true ||
        activeProfiles.length <=
            1
    ) {
        showModal(
            'error',
            'Cannot Archive',
            'At least one active profile must remain.'
        );

        return;
    }

    const target =
        profiles.find(
            item =>
                item.id ===
                profile.id
        );

    if (!target) {
        return;
    }

    showModal(
        'confirm',
        'Archive Profile',
        'Archive "' +
            target.name +
            '"?',
        'Archive',
        async () => {
            try {
                const now =
                    Date.now();

                target.archived =
                    true;

                target.archivedAt =
                    now;

                target.updatedAt =
                    now;

                saveProfiles(
                    profiles
                );

                /*
                 * Mark this profile as having an unsynchronized local change.
                 * syncProfile() uses cloudDirty to determine whether the
                 * changed archive state must be written to Google Sheets.
                 */
                const profileData =
                    loadProfileData(
                        target.id
                    );

                profileData.cloudDirty =
                    true;

                profileData.lastSyncTime =
                    profileData.lastSyncTime ||
                    null;

                profileData.lastSyncTimestamp =
                    Number(
                        profileData.lastSyncTimestamp ||
                        0
                    );

                saveProfileData(
                    target.id,
                    profileData
                );

                /*
                 * Use the updated target object, not the old profile object.
                 */
                if (
                    typeof window.syncProfile ===
                    'function'
                ) {
                    const syncResult =
                        await window.syncProfile(
                            target
                        );

                    if (
                        !syncResult ||
                        syncResult.synced !==
                        true
                    ) {
                        throw new Error(
                            syncResult?.reason ||
                            'Archive status could not be synchronized with Google Sheets.'
                        );
                    }
                }

                if (
                    state.activeProfileId ===
                    target.id
                ) {
                    const nextProfile =
                        profiles.find(
                            item =>
                                item.id !==
                                    target.id &&
                                item.archived !==
                                    true
                        );

                    if (
                        nextProfile
                    ) {
                        state.activeProfileId =
                            nextProfile.id;

                        localStorage.setItem(
                            'lf_active_profile',
                            nextProfile.id
                        );

                        loadActiveProfileIntoState();

                        renderApp();
                    }
                }

                renderProfileManager();

                renderProfileSwitcher();

                showModal(
                    'success',
                    'Profile Archived',
                    '"' +
                        target.name +
                        '" has been moved to the archive and synchronized with Google Sheets.'
                );
            } catch (
                error
            ) {
                console.error(
                    'Cloud profile archive synchronization failed:',
                    error
                );

                /*
                 * Keep the archive state locally marked as dirty so a future
                 * automatic/manual synchronization retries the upload.
                 */
                const latestData =
                    loadProfileData(
                        target.id
                    );

                latestData.cloudDirty =
                    true;

                saveProfileData(
                    target.id,
                    latestData
                );

                renderProfileManager();

                renderProfileSwitcher();

                showModal(
                    'error',
                    'Archive Sync Failed',
                    error?.message ||
                        'The profile was archived locally, but its archive status could not be synchronized with Google Sheets.'
                );
            }
        }
    );
}

        async function restoreProfile(
            profile
        ) {
            const profiles =
                getProfiles();
        
            const target =
                profiles.find(
                    item =>
                        item.id ===
                        profile.id
                );
        
            if (
                !target ||
                target.archived !==
                true
            ) {
                return;
            }
        
            try {
                target.archived =
                    false;
        
                target.archivedAt =
                    null;
        
                target.updatedAt =
                    Date.now();
        
                saveProfiles(
                    profiles
                );
        
                /*
                 * Mark the restored archive state as a local cloud change.
                 */
                const profileData =
                    loadProfileData(
                        target.id
                    );
        
                profileData.cloudDirty =
                    true;
        
                profileData.lastSyncTime =
                    profileData.lastSyncTime ||
                    null;
        
                profileData.lastSyncTimestamp =
                    Number(
                        profileData.lastSyncTimestamp ||
                        0
                    );
        
                saveProfileData(
                    target.id,
                    profileData
                );
        
                if (
                    typeof window.syncProfile ===
                    'function'
                ) {
                    const syncResult =
                        await window.syncProfile(
                            target
                        );
        
                    if (
                        !syncResult ||
                        syncResult.synced !==
                        true
                    ) {
                        throw new Error(
                            syncResult?.reason ||
                            'Restore status could not be synchronized with Google Sheets.'
                        );
                    }
                }
        
                renderProfileManager();
        
                renderProfileSwitcher();
        
                showModal(
                    'success',
                    'Profile Restored',
                    '"' +
                        target.name +
                        '" is active again and synchronized with Google Sheets.'
                );
            } catch (
                error
            ) {
                console.error(
                    'Cloud profile restore synchronization failed:',
                    error
                );
        
                const latestData =
                    loadProfileData(
                        target.id
                    );
        
                latestData.cloudDirty =
                    true;
        
                saveProfileData(
                    target.id,
                    latestData
                );
        
                renderProfileManager();
        
                renderProfileSwitcher();
        
                showModal(
                    'error',
                    'Restore Sync Failed',
                    error?.message ||
                        'The profile was restored locally, but its restored status could not be synchronized with Google Sheets.'
                );
            }
        }
        
        function deleteProfile(profile) {
            const profiles =
                getProfiles();
        
            if (
                profiles.length <= 1
            ) {
                showModal(
                    'error',
                    'Cannot Delete',
                    'At least one profile must remain. Create a new profile first.'
                );
        
                return;
            }
        
            const blob =
                loadProfileData(
                    profile.id
                );
        
            showModal(
                'confirm',
                'Delete Profile',
                `Delete "${profile.name}" and permanently delete its data from Google Sheets as well? This cannot be undone.`,
                'Delete',
                async () => {
                    let profileRecoveryId = null;
                    try {
                        if (typeof createLocalBackup === 'function') createLocalBackup(profile.id, 'before-profile-delete');
                        profileRecoveryId = crypto.randomUUID();
                        addToRecentlyDeleted({ recoveryId: profileRecoveryId, type: 'profile', id: profile.id, name: profile.name, color: profile.color, archived: profile.archived === true, archivedAt: profile.archivedAt || null, transactions: Array.isArray(blob.transactions) ? blob.transactions : [], data: blob });
                        /*
                         * Always resolve the current cloud tab before deleting.
                         *
                         * This is important for renamed profiles because the stored
                         * local tabName may be outdated or missing.
                         */
                        let cloudTab =
                            blob.tabName ||
                            '';
        
                        if (
                            !cloudTab &&
                            typeof window.resolveSyncTarget ===
                            'function'
                        ) {
                            const target =
                                await window.resolveSyncTarget(
                                    profile
                                );
        
                            cloudTab =
                                target?.tab ||
                                target?.tabName ||
                                '';
                        }
        
                        /*
                         * Final fallback: provision/resolve the profile tab from its
                         * stable profile ID.
                         */

        
                        if (
                            (cloudTab || getMasterUrl()) &&
                            typeof window.apiRequest ===
                            'function'
                        ) {
                            await window.apiRequest(
                                'delete',
                                {
                                    method:
                                        'POST',
        
                                    body: {
                                        tab: cloudTab,
                                        profileId: profile.id
                                    }
                                }
                            );
                        } else if (
                            (cloudTab || getMasterUrl()) &&
                            typeof window.ledgerFlowApiRequest ===
                            'function'
                        ) {
                            await window.ledgerFlowApiRequest(
                                'delete',
                                {
                                    method:
                                        'POST',
        
                                    body: {
                                        tab: cloudTab,
                                        profileId: profile.id
                                    }
                                }
                            );
                        } else if (
                            getMasterUrl()
                        ) {
                            /*
                             * Do not delete the local profile when its cloud tab could
                             * not be identified. This prevents orphaned cloud profiles.
                             */
                            throw new Error(
                                'The Google Sheets profile tab could not be identified.'
                            );
                        }
        
                        /*
                         * Cloud deletion succeeded. Only now remove the profile
                         * locally.
                         */
                        markProfileDeleted(profile.name);
                        const recoveryId = profileRecoveryId;
                        pushUndo(`Profile "${profile.name}" deleted`, () => {
                            removeRecentlyDeleted([recoveryId]);
                            const restored = { ...profile };
                            const restoredBlob = { ...blob, sheetId: '', sheetUrl: '', tabName: '', lastSyncTime: null, lastSyncTimestamp: 0 };
                            saveProfileData(restored.id, restoredBlob);
                            saveProfiles([...getProfiles(), restored]);
                            if (typeof clearDeletedProfile === 'function') clearDeletedProfile(restored.name);
                            renderProfileManager(); renderProfileSwitcher();
                            if (state.activeProfileId === restored.id) loadActiveProfileIntoState();
                        });
        
                        const remaining =
                            getProfiles().filter(
                                item =>
                                    item.id !==
                                    profile.id
                            );
        
                        localStorage.removeItem(
                            profileStorageKey(
                                profile.id
                            )
                        );
        
                        saveProfiles(
                            remaining
                        );
        
                        if (
                            state.activeProfileId ===
                            profile.id
                        ) {
                            state.activeProfileId =
                                remaining[0].id;
        
                            localStorage.setItem(
                                'lf_active_profile',
                                state.activeProfileId
                            );
        
                            loadActiveProfileIntoState();
        
                            buildCalendarSelectors();
        
                            renderApp();
        
                            switchTab(
                                'dashboard'
                            );
                        }
        
                        renderProfileManager();
        
                        renderProfileSwitcher();
        
                        showModal(
                            'success',
                            'Profile Deleted',
                            `"${profile.name}" was removed from Google Sheets and moved to Recently Deleted for 30-day local recovery.`
                        );
                    } catch (error) {
                        if (profileRecoveryId) removeRecentlyDeleted([profileRecoveryId]);
                        console.error(
                            'Cloud profile deletion failed:',
                            error
                        );
        
                        showModal(
                            'error',
                            'Profile Not Deleted',
                            error?.message ||
                                'The profile could not be deleted from Google Sheets, so it was not removed locally.'
                        );
                    }
                }
            );
        }

        // ==========================================================
        // FULL JSON BACKUP / RESTORE
        // ==========================================================

        let pendingBackupImportType = null;

        const backupExportPanel = document.getElementById('backup-export-options');
        const backupImportPanel = document.getElementById('backup-import-options');
        // Portal the dialogs to <body> so transformed/blurred settings ancestors cannot
        // trap fixed positioning or place later cards above the dialogs.
        if (backupExportPanel && backupExportPanel.parentElement !== document.body) document.body.appendChild(backupExportPanel);
        if (backupImportPanel && backupImportPanel.parentElement !== document.body) document.body.appendChild(backupImportPanel);
        // Keep result/confirmation dialogs in the same top-level stacking context as
        // the portalled backup panels, so file selection confirmations cannot hide behind them.
        const backupResultModal = document.getElementById('custom-modal');
        if (backupResultModal && backupResultModal.parentElement !== document.body) document.body.appendChild(backupResultModal);

        document.addEventListener('click', function(event) {
            const anchor = document.getElementById('backup-action-popover-anchor');
            const exportPanel = document.getElementById('backup-export-options');
            const importPanel = document.getElementById('backup-import-options');
            const customModal = document.getElementById('custom-modal');
            // Confirmation/success dialogs belong to the import flow; interacting with
            // them must not dismiss the underlying import options prematurely.
            if (customModal && customModal.contains(event.target)) return;
            // Hidden file inputs are commonly portalled outside the import panel.
            // Their synthetic click must not dismiss the panel before the picker opens.
            if (event.target instanceof HTMLInputElement && event.target.type === 'file') return;
            if ((anchor && anchor.contains(event.target)) || (exportPanel && exportPanel.contains(event.target)) || (importPanel && importPanel.contains(event.target))) return;
            const exportToggle = document.getElementById('backup-export-toggle');
            const importToggle = document.getElementById('backup-import-toggle');
            exportPanel.classList.add('hidden');
            importPanel.classList.add('hidden');
            exportToggle.setAttribute('aria-expanded', 'false');
            importToggle.setAttribute('aria-expanded', 'false');
            hideBackupImportWarning();
        });

        function closeBackupActionPanels() {
            const exportPanel = document.getElementById('backup-export-options');
            const importPanel = document.getElementById('backup-import-options');
            const exportToggle = document.getElementById('backup-export-toggle');
            const importToggle = document.getElementById('backup-import-toggle');
            if (exportPanel) { exportPanel.classList.add('hidden'); exportPanel.classList.remove('flex'); }
            if (importPanel) { importPanel.classList.add('hidden'); importPanel.classList.remove('flex'); }
            if (exportToggle) exportToggle.setAttribute('aria-expanded', 'false');
            if (importToggle) importToggle.setAttribute('aria-expanded', 'false');
            hideBackupImportWarning();
            closeSingleProfileBackupMenu();
        }

        function toggleBackupAction(action) {
            const exportPanel = document.getElementById('backup-export-options');
            const importPanel = document.getElementById('backup-import-options');
            const exportToggle = document.getElementById('backup-export-toggle');
            const importToggle = document.getElementById('backup-import-toggle');
            const showExport = action === 'export' && exportPanel.classList.contains('hidden');
            const showImport = action === 'import' && importPanel.classList.contains('hidden');
            exportPanel.classList.toggle('hidden', !showExport);
            exportPanel.classList.toggle('flex', showExport);
            importPanel.classList.toggle('hidden', !showImport);
            importPanel.classList.toggle('flex', showImport);
            exportToggle.setAttribute('aria-expanded', String(showExport));
            importToggle.setAttribute('aria-expanded', String(showImport));
            if (!showImport) hideBackupImportWarning();
            closeSingleProfileBackupMenu();
            const profilePicker = document.getElementById('single-profile-backup-picker');
            const profileAction = document.getElementById('export-single-profile-backup-btn');
            if (profilePicker) profilePicker.classList.add('hidden');
            if (profileAction) profileAction.setAttribute('aria-expanded', 'false');
            if (showExport && typeof refreshSingleProfileBackupOptions === 'function') refreshSingleProfileBackupOptions();
            if (showExport || showImport) {
                const panel = showExport ? exportPanel : importPanel;
                const firstButton = panel.querySelector('button:not([disabled])');
                if (firstButton) firstButton.focus({ preventScroll: true });
            }
        }

        document.addEventListener('keydown', function(event) {
            if (event.key !== 'Escape') return;
            const exportPanel = document.getElementById('backup-export-options');
            const importPanel = document.getElementById('backup-import-options');
            if (exportPanel && !exportPanel.classList.contains('hidden')) toggleBackupAction(null);
            else if (importPanel && !importPanel.classList.contains('hidden')) toggleBackupAction(null);
        });

        function showBackupImportWarning(type) {
            const requestedType = type === 'full' ? 'full' : 'profile';
            const existingCard = document.getElementById('backup-import-warning');
            if (existingCard && !existingCard.classList.contains('hidden') && pendingBackupImportType === requestedType) {
                hideBackupImportWarning();
                return;
            }
            pendingBackupImportType = requestedType;
            const card = document.getElementById('backup-import-warning');
            const title = document.getElementById('backup-import-warning-title');
            const description = document.getElementById('backup-import-warning-description');
            const continueButton = document.getElementById('backup-import-continue');
            const full = pendingBackupImportType === 'full';
            card.classList.remove('hidden', 'border-amber-400', 'border-red-500', 'bg-amber-50', 'dark:bg-amber-950/30', 'bg-red-50', 'dark:bg-red-950/30');
            card.classList.add(full ? 'border-red-500' : 'border-amber-400', full ? 'bg-red-50' : 'bg-amber-50', full ? 'dark:bg-red-950/30' : 'dark:bg-amber-950/30');
            title.textContent = full ? 'Warning: Full Backup Replaces Your Ledger' : 'Single Profile Import: Adds Profile Data';
            description.textContent = full
                ? 'Importing a full backup will overwrite all existing local profiles and ledger data on this device with the contents of the selected backup. Export a backup of your current data first if you may need it. No data changes until you select a file and confirm the restore.'
                : 'Importing a single-profile backup will add that profile and its transactions alongside your existing profiles. It will not overwrite or delete your current profiles or ledger data. If a profile has the same name, the imported profile is still added separately.';
            continueButton.className = 'lf-cta backup-warning-action rounded-lg px-4 py-2 text-sm font-bold text-white ' + (full ? 'bg-red-700 hover:bg-red-800' : 'bg-amber-600 hover:bg-amber-700');
            continueButton.textContent = full ? 'Continue to Full Backup Import' : 'Continue to Single Profile Import';
        }

        function hideBackupImportWarning() {
            const card = document.getElementById('backup-import-warning');
            if (card) card.classList.add('hidden');
            pendingBackupImportType = null;
        }

        function continueBackupImport() {
            if (!pendingBackupImportType) return;
            const inputId = pendingBackupImportType === 'full' ? 'import-full-backup-input' : 'import-profile-backup-input';
            const input = document.getElementById(inputId);
            if (!input) {
                showModal('error', 'File Picker Unavailable', 'LedgerFlow could not open the backup file picker. Please close this message and try again.');
                return;
            }

            // Hide only the inline warning while the native file picker is open.
            // Keep the import options modal and pending type alive until a file is chosen.
            const warning = document.getElementById('backup-import-warning');
            if (warning) warning.classList.add('hidden');
            input.click();
        }

        // If the user cancels the native picker, bring the warning card back so they
        // can retry. Selecting a file proceeds to the restore confirmation modal.
        ['import-profile-backup-input', 'import-full-backup-input'].forEach(inputId => {
            const input = document.getElementById(inputId);
            if (!input || input.dataset.cancelHandlerBound === 'true') return;
            input.dataset.cancelHandlerBound = 'true';
            input.addEventListener('cancel', () => {
                if (pendingBackupImportType) {
                    const warning = document.getElementById('backup-import-warning');
                    if (warning) warning.classList.remove('hidden');
                }
            });
        });

        // Shared builder — captures all profiles and data for export.
        function buildBackupPayload() {
            const profiles =
                getProfiles().map(p => ({
                    name: p.name,
                    color: p.color,
                    createdAt: p.createdAt,
                    archived: p.archived === true,
                    archivedAt:
                        p.archivedAt || null,
                    data:
                        loadProfileData(p.id)
                }));

            return {
                app: 'LedgerFlow',
                version: 5,
                exportedAt:
                    new Date().toISOString(),
                activeProfileId:
                    state.activeProfileId,
                masterUrl:
                    getMasterUrl(),
                uid:
                    getUserId(),
                profiles:
                    profiles
            };
        }


        function updateSingleProfileBackupButton() {
            const select = document.getElementById('single-profile-backup-select');
            const button = document.getElementById('export-single-profile-backup-btn');
            const profiles = getProfiles();
            const selected = profiles.find(profile => profile.id === (select && select.value));
            if (button) button.disabled = false;
            const label = document.getElementById('single-profile-backup-selected-label');
            if (label) {
                if (!selected) label.textContent = profiles.length ? 'Select a profile' : 'No profiles available';
                else label.textContent = `${selected.name || 'Untitled Profile'}${selected.id === state.activeProfileId ? ' · Current' : ''}${selected.archived === true ? ' · Archived' : ''}`;
            }
        }

        function refreshSingleProfileBackupOptions() {
            const select = document.getElementById('single-profile-backup-select');
            const menu = document.getElementById('single-profile-backup-menu-options');
            const search = document.getElementById('single-profile-backup-search');
            if (!select || !menu) return;
            const previousValue = select.value;
            const query = String(search?.value || '').trim().toLowerCase();
            const profiles = getProfiles();
            const activeProfiles = profiles.filter(profile => profile.archived !== true);
            const archivedProfiles = profiles.filter(profile => profile.archived === true);
            menu.replaceChildren();

            const addHeading = (label, entries) => {
                const matches = entries.filter(profile => {
                    const fullLabel = `${profile.name || 'Untitled Profile'} ${profile.id === state.activeProfileId ? 'Current' : ''} ${profile.archived === true ? 'Archived' : 'Active'}`.toLowerCase();
                    return fullLabel.includes(query);
                });
                if (!matches.length) return;
                const heading = document.createElement('div');
                heading.className = 'lf-profile-group';
                heading.textContent = `${label} (${entries.length})`;
                menu.appendChild(heading);
                matches.forEach(profile => {
                    const option = document.createElement('button');
                    option.type = 'button';
                    option.setAttribute('role', 'option');
                    option.setAttribute('aria-selected', String(String(profile.id) === String(select.value)));
                    option.dataset.profileId = String(profile.id);
                    option.dataset.search = `${profile.name || 'Untitled Profile'} ${profile.id === state.activeProfileId ? 'Current' : ''} ${profile.archived === true ? 'Archived' : 'Active'}`.toLowerCase();
                    option.className = 'lf-profile-option';
                    const suffix = `${profile.id === state.activeProfileId && profile.archived !== true ? ' · Current' : ''}${profile.archived === true ? ' · Archived' : ''}`;
                    const fullLabel = `${profile.name || 'Untitled Profile'}${suffix}`;
                    option.title = fullLabel;
                    const labelSpan = document.createElement('span');
                    labelSpan.className = 'lf-profile-option-marquee';
                    labelSpan.textContent = fullLabel;
                    option.appendChild(labelSpan);
                    option.addEventListener('click', (event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        select.value = String(profile.id);
                        updateSingleProfileBackupButton();
                        refreshSingleProfileBackupOptions();
                        closeSingleProfileBackupMenu();
                    });
                    menu.appendChild(option);
                });
            };

            addHeading('Active profiles', activeProfiles);
            addHeading('Archived profiles', archivedProfiles);
            if (!menu.children.length) {
                const empty = document.createElement('div');
                empty.className = 'px-3 py-4 text-sm text-slate-300 text-center';
                empty.textContent = profiles.length ? 'No matching profiles' : 'No profiles available';
                menu.appendChild(empty);
            }
            if (profiles.some(profile => String(profile.id) === String(previousValue))) select.value = previousValue;
            else if (profiles.some(profile => String(profile.id) === String(state.activeProfileId) && profile.archived !== true)) select.value = String(state.activeProfileId);
            else select.value = String(profiles[0]?.id || '');
            updateSingleProfileBackupButton();
            menu.querySelectorAll('button[data-profile-id]').forEach(option => {
                option.setAttribute('aria-selected', String(option.dataset.profileId === String(select.value)));
            });
        }

        function positionSingleProfileBackupMenu() {
            const menu = document.getElementById('single-profile-backup-menu');
            const trigger = document.getElementById('single-profile-backup-trigger');
            if (!menu || !trigger || menu.classList.contains('hidden')) return;

            const rect = trigger.getBoundingClientRect();
            const margin = 12;
            const viewport = window.visualViewport;
            const viewportWidth = Math.floor(viewport?.width || document.documentElement.clientWidth || window.innerWidth);
            const viewportHeight = Math.floor(viewport?.height || document.documentElement.clientHeight || window.innerHeight);
            const viewportTop = Math.max(0, Math.floor(viewport?.offsetTop || 0));
            const viewportBottom = viewportTop + viewportHeight;
            const isPhone = viewportWidth <= 639;
            const width = Math.max(0, Math.min(isPhone ? viewportWidth - margin * 2 : Math.max(rect.width, 280), viewportWidth - margin * 2));
            const desiredHeight = Math.min(560, Math.max(120, Math.floor(viewportHeight * 0.70)));
            const availableHeight = Math.max(80, Math.min(desiredHeight, viewportHeight - margin * 2));

            // Read the complete list height, then cap only the visible viewport. Overflow remains scrollable.
            menu.style.height = 'auto';
            menu.style.maxHeight = `${availableHeight}px`;
            const contentHeight = Math.max(1, menu.scrollHeight);
            const actualHeight = Math.min(availableHeight, Math.max(80, contentHeight));
            const roomBelow = Math.max(0, viewportBottom - rect.bottom - margin);
            const roomAbove = Math.max(0, rect.top - viewportTop - margin);
            const openBelow = roomBelow >= Math.min(actualHeight, 180) || roomBelow >= roomAbove;
            const top = openBelow
                ? Math.max(viewportTop + margin, Math.min(viewportBottom - actualHeight - margin, rect.bottom + 5))
                : Math.max(viewportTop + margin, Math.min(rect.top - actualHeight - 5, viewportBottom - actualHeight - margin));

            menu.style.left = `${isPhone ? margin : Math.max(margin, Math.min(rect.left, viewportWidth - width - margin))}px`;
            menu.style.top = `${top}px`;
            menu.style.width = `${width}px`;
            menu.style.height = `${actualHeight}px`;
            menu.style.maxHeight = `${availableHeight}px`;
            menu.style.overflowY = 'scroll';
            menu.style.overflowX = 'hidden';
            menu.style.webkitOverflowScrolling = 'touch';

            menu.querySelectorAll('#single-profile-backup-menu-options > button').forEach(option => {
                const label = option.querySelector('.lf-profile-option-marquee');
                if (!label) return;
                // Measure the untransformed text width, not its currently animated visual bounds.
                label.style.removeProperty('animation');
                label.style.removeProperty('transform');
                const availableTextWidth = Math.max(0, option.clientWidth - 28);
                const textWidth = Math.ceil(label.scrollWidth || label.getBoundingClientRect().width || 0);
                const overflow = textWidth > availableTextWidth + 2;
                option.classList.toggle('lf-profile-option-overflow', overflow);
                if (overflow) {
                    option.style.setProperty('--lf-profile-label-shift', `${Math.min(0, availableTextWidth - textWidth)}px`);
                } else {
                    option.style.removeProperty('--lf-profile-label-shift');
                }
            });
        }
        function toggleSingleProfileBackupMenu() {
            const menu = document.getElementById('single-profile-backup-menu');
            const trigger = document.getElementById('single-profile-backup-trigger');
            if (!menu || !trigger) return;
            if (menu.classList.contains('hidden')) {
                refreshSingleProfileBackupOptions();
                // Portal the menu to body so modal overflow/backdrop-filter cannot clip it.
                if (menu.parentElement !== document.body) document.body.appendChild(menu);
                menu.classList.remove('hidden');
                trigger.setAttribute('aria-expanded', 'true');
                const search = document.getElementById('single-profile-backup-search');
                if (search) search.value = '';
                refreshSingleProfileBackupOptions();
                positionSingleProfileBackupMenu();
                if (search) search.focus({ preventScroll: true });
            } else closeSingleProfileBackupMenu();
        }

        function closeSingleProfileBackupMenu() {
            const menu = document.getElementById('single-profile-backup-menu');
            const trigger = document.getElementById('single-profile-backup-trigger');
            if (menu) {
                menu.classList.add('hidden');
                menu.style.left = '';
                menu.style.top = '';
                menu.style.width = '';
                menu.style.maxHeight = '';
                menu.style.height = '';
                menu.style.overflowY = '';
                menu.style.webkitOverflowScrolling = '';
            }
            if (trigger) trigger.setAttribute('aria-expanded', 'false');
        }

        function handleSingleProfileBackupAction() {
            const picker = document.getElementById('single-profile-backup-picker');
            const trigger = document.getElementById('single-profile-backup-trigger');
            const actionButton = document.getElementById('export-single-profile-backup-btn');
            if (!picker || !trigger || !actionButton) return;
            const shouldShow = picker.classList.contains('hidden');
            if (shouldShow) {
                picker.classList.remove('hidden');
                refreshSingleProfileBackupOptions();
                actionButton.setAttribute('aria-expanded', 'true');
                // Keep the profile list closed until the selector itself is clicked.
                closeSingleProfileBackupMenu();
            } else {
                closeSingleProfileBackupMenu();
                picker.classList.add('hidden');
                actionButton.setAttribute('aria-expanded', 'false');
            }
        }

        window.addEventListener('resize', positionSingleProfileBackupMenu, { passive: true });
        window.addEventListener('scroll', event => {
            const menu = document.getElementById('single-profile-backup-menu');
            // Do not reposition the floating menu in response to its own scroll.
            // Otherwise wheel/touch scrolling makes the menu jump instead of moving
            // through long profile lists.
            if (menu && (event.target === menu || menu.contains(event.target))) return;
            positionSingleProfileBackupMenu();
        }, { passive: true, capture: true });

        document.addEventListener('click', event => {
            const picker = document.getElementById('single-profile-backup-picker');
            const actionButton = document.getElementById('export-single-profile-backup-btn');
            const menu = document.getElementById('single-profile-backup-menu');
            if (picker && picker.contains(event.target)) return;
            if (actionButton?.contains(event.target)) return;
            if (menu && menu.contains(event.target)) return;
            closeSingleProfileBackupMenu();
            // Outside clicks dismiss the selector as well as the floating list.
            if (picker) picker.classList.add('hidden');
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape') closeSingleProfileBackupMenu();
        });
        document.getElementById('single-profile-backup-search')?.addEventListener('input', () => {
            refreshSingleProfileBackupOptions();
            positionSingleProfileBackupMenu();
        });
        document.getElementById('single-profile-backup-search')?.addEventListener('keydown', event => {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                document.querySelector('#single-profile-backup-menu-options button[data-profile-id]')?.focus();
            }
            if (event.key === 'Escape') {
                event.preventDefault();
                closeSingleProfileBackupMenu();
                document.getElementById('single-profile-backup-trigger')?.focus();
            }
        });

        async function exportSingleProfileBackup() {
            const select = document.getElementById('single-profile-backup-select');
            const profileId = select && select.value;
            const profile = getProfiles().find(item => item.id === profileId);
            if (!profile) {
                showModal('error', 'Select a Profile', 'Choose an active or archived profile to export.');
                return;
            }
            let cloudSyncError = null;
            try {
                if (typeof window.overwriteProfileFromLocal === 'function') {
                    await window.overwriteProfileFromLocal(profile);
                }
            } catch (error) {
                cloudSyncError = error;
                console.error('Single-profile backup cloud overwrite failed:', error);
            }
            try {
                const backup = {
                    app: 'LedgerFlow',
                    version: 1,
                    backupType: 'profile',
                    exportedAt: new Date().toISOString(),
                    profile: {
                        name: profile.name || 'Profile',
                        color: typeof profile.color === 'number' ? profile.color : 0,
                        createdAt: profile.createdAt || Date.now(),
                        archived: profile.archived === true,
                        archivedAt: profile.archivedAt || null,
                        data: loadProfileData(profile.id)
                    }
                };
                const safeName = String(profile.name || 'Profile').replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '') || 'Profile';
                const filename = `LedgerFlow_Profile_${safeName}_${new Date().toISOString().split('T')[0]}.json`;
                const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
                await saveExportBlob(blob, filename, 'application/json');
                if (cloudSyncError) {
                    showModal('error', 'Profile Backup Saved — Cloud Sync Failed', `Saved ${filename}, but Google Sheets was not updated: ${cloudSyncError.message || 'Unknown sync error'}. Your downloaded backup is safe; retry after fixing the cloud connection.`);
                } else {
                    showModal('success', 'Profile Backup Exported and Synced', `Saved ${filename} and verified that "${profile.name || 'Profile'}" was overwritten in Google Sheets.`);
                }
            } catch (error) {
                console.error('Single-profile backup export failed:', error);
                showModal('error', 'Profile Backup Failed', error?.message || 'Unable to save the profile backup.');
            }
        }

        async function addRestoredProfile(profileBackup) {
            const source = profileBackup || {};
            const sourceData = source.data && typeof source.data === 'object' ? source.data : {};
            const existingProfiles = getProfiles();
            const baseName = String(source.name || 'Restored Profile').trim().slice(0, 40) || 'Restored Profile';
            let name = baseName;
            let suffix = 2;
            while (existingProfiles.some(profile => String(profile.name || '').toLowerCase() === name.toLowerCase())) {
                const suffixText = ` (Restored ${suffix++})`;
                name = `${baseName.slice(0, Math.max(1, 40 - suffixText.length))}${suffixText}`;
            }
            const profile = {
                id: crypto.randomUUID(),
                name,
                color: typeof source.color === 'number' ? source.color : 0,
                createdAt: source.createdAt || Date.now(),
                archived: source.archived === true,
                archivedAt: source.archived === true ? (source.archivedAt || Date.now()) : null
            };
            const restoredData = {
                transactions: Array.isArray(sourceData.transactions) ? sourceData.transactions : [],
                reconcileDate: sourceData.reconcileDate || '',
                reconcileEnabled: normalizeBooleanSetting(sourceData.reconcileEnabled, true),
                // A restored profile must not reuse the original profile's cloud
                // tab/link; doing so could overwrite a different profile's data.
                sheetId: '',
                sheetUrl: '',
                tabName: '',
                autoSync: sourceData.autoSync !== false,
                lastSyncTime: null,
                lastSyncTimestamp: 0
            };
            saveProfileData(profile.id, restoredData);
            saveProfiles([...existingProfiles, profile]);
            refreshSingleProfileBackupOptions();
            renderProfileManager();
            renderProfileSwitcher();
            const savedProfile = getProfiles().find(item => item.id === profile.id);
            if (!savedProfile) throw new Error('The profile data could not be saved. Check available browser storage and try again.');
            pushUndo(`Profile import: ${name}`, () => {
                const importedData = loadProfileData(profile.id) || restoredData;
                saveProfiles(getProfiles().filter(item => item.id !== profile.id));
                localStorage.removeItem(profileStorageKey(profile.id));
                addToRecentlyDeleted({ type: 'profile', id: profile.id, name, color: profile.color, archived: profile.archived, archivedAt: profile.archivedAt, transactions: importedData.transactions || [], data: importedData, source: 'Profile import undo' });
                if (state.activeProfileId === profile.id) {
                    const next = getProfiles().find(item => item.archived !== true) || getProfiles()[0];
                    if (next) { state.activeProfileId = next.id; localStorage.setItem('lf_active_profile', next.id); loadActiveProfileIntoState(); }
                }
                renderProfileManager(); renderProfileSwitcher(); renderApp();
            });
            // A profile import is a real local change, so immediately provision
            // its own cloud tab and sync its transactions/reconcile settings.
            // The imported backup's old tab identifiers are deliberately cleared
            // above to prevent writing into the source profile's cloud tab.
            let cloudSyncResult = null;
            if (getMasterUrl()) {
                try {
                    await ensureUserWorkspace();
                    cloudSyncResult = await syncProfile(profile);
                } catch (syncError) {
                    console.warn('Imported profile cloud sync failed:', syncError);
                    cloudSyncResult = { synced: false };
                }
            }

            closeBackupActionPanels();
            const importedSummary = `"${name}" was added with ${restoredData.transactions.length} transaction(s)${profile.archived ? ' and restored as archived' : ''}. Existing profiles and transactions were preserved.`;
            if (cloudSyncResult?.synced) {
                showModal('success', 'Profile Imported and Synced', `${importedSummary} Its profile data and transactions were synchronized with Google Sheets.`);
            } else if (!getMasterUrl()) {
                showModal('success', 'Profile Imported Locally', `${importedSummary} Google Sheets sync is not configured on this device. Connect the Master URL in Settings to back up this profile to Google Sheets.`);
            } else {
                showModal('error', 'Profile Imported — Sync Failed', `${importedSummary} It is saved on this device, but Google Sheets synchronization failed. Use “Sync Data with Google Sheets” to retry.`);
            }
        }

        async function exportBackup() {
            // Capture the local snapshot first so the user's backup remains safe
            // even if Google Sheets is unavailable or rejects an overwrite.
            const backup = buildBackupPayload();
            let cloudSyncError = null;
            try {
                if (typeof window.overwriteProfilesFromLocal === 'function') {
                    await window.overwriteProfilesFromLocal();
                }
            } catch (error) {
                cloudSyncError = error;
                console.error('Full backup cloud overwrite failed:', error);
            }

            try {
                const filename = 'LedgerFlow_Backup_' + new Date().toISOString().split('T')[0] + '.json';
                const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
                await saveExportBlob(blob, filename, 'application/json');
                if (cloudSyncError) {
                    showModal('error', 'Backup Saved — Cloud Sync Failed', `Saved ${filename}, but Google Sheets was not fully updated: ${cloudSyncError.message || 'Unknown sync error'}. Your downloaded backup is safe; retry after fixing the cloud connection.`);
                } else {
                    showModal('success', 'Backup Exported and Synced', `Saved ${filename}. All ${backup.profiles.length} profile(s) were overwritten in Google Sheets and verified.`);
                }
            } catch (error) {
                console.error('Backup export failed:', error);
                showModal('error', 'Backup Export Failed', error?.message || 'Unable to save the backup file.');
            }
        }

        function showRestorePreviewModal(backup, onConfirm, mode = 'replace') {
            const modal = document.getElementById('restore-preview-modal');
            const content = document.getElementById('restore-preview-content');
            const confirm = document.getElementById('confirm-restore-btn');
            if (!modal || !content || !confirm) { showModal('error', 'Preview Unavailable', 'The restore preview could not be opened. No data was changed.'); return; }
            const currentProfiles = getProfiles();
            const currentCount = currentProfiles.reduce((n, p) => n + (loadProfileData(p.id)?.transactions || []).length, 0);
            const incomingCount = backup.profiles.reduce((n, p) => n + (Array.isArray(p.data?.transactions) ? p.data.transactions.length : 0), 0);
            const dates = backup.profiles.flatMap(p => (Array.isArray(p.data?.transactions) ? p.data.transactions : []).map(tx => tx.date).filter(Boolean)).sort();
            const currentNames = new Set(currentProfiles.map(p => String(p.name || '').toLowerCase()));
            const incomingNames = new Set(backup.profiles.map(p => String(p.name || '').toLowerCase()));
            const added = [...incomingNames].filter(name => !currentNames.has(name)).length;
            const removed = [...currentNames].filter(name => !incomingNames.has(name)).length;
            const dateRange = dates.length ? `${dates[0]} to ${dates[dates.length - 1]}` : 'No transaction dates';
            const delta = incomingCount - currentCount;
            const modeDescription = mode === 'add' ? 'This backup will be added as a new profile. Existing profiles and transactions will be preserved.' : 'Restoring this backup will replace all profiles and ledger data currently stored on this device.';
            const profileDifference = mode === 'add' ? `${[...incomingNames].filter(name => currentNames.has(name)).length} profile name conflict(s); the imported profile will be renamed if needed` : `${added} new name(s), ${removed} current name(s) absent from backup`;
            content.innerHTML = `<p class="mb-3 text-slate-700 dark:text-slate-200">${modeDescription}</p><div class="grid grid-cols-2 gap-3"><div class="rounded-xl bg-slate-50 dark:bg-slate-900 p-3"><div class="text-xs text-slate-500">Profiles in backup</div><div class="text-xl font-bold">${backup.profiles.length}</div></div><div class="rounded-xl bg-slate-50 dark:bg-slate-900 p-3"><div class="text-xs text-slate-500">Transactions in backup</div><div class="text-xl font-bold">${incomingCount.toLocaleString('en-IN')}</div></div></div><div class="mt-4 space-y-2"><p><strong>Date range:</strong> ${escapeHTML(dateRange)}</p><p><strong>Current data:</strong> ${currentProfiles.length} profile(s), ${currentCount.toLocaleString('en-IN')} transaction(s)</p><p><strong>Transaction difference:</strong> ${mode === 'add' ? 'Will be added: ' + incomingCount.toLocaleString('en-IN') : (delta >= 0 ? '+' : '') + delta.toLocaleString('en-IN')}</p><p><strong>Profile differences:</strong> ${profileDifference}</p></div><p class="mt-4 rounded-xl border border-amber-300 dark:border-amber-700 p-3 text-amber-800 dark:text-amber-200 font-semibold">An automatic local backup of every current profile will be created before restoring. The restore will not continue if that backup fails.</p><p class="mt-3 text-xs text-slate-500">${mode === 'add' ? 'This operation adds a profile without replacing current data.' : 'This is a replacement, not a merge. Confirm only if these differences are expected.'}</p>`;
            confirm.onclick = () => { modal.classList.add('hidden'); onConfirm(); };
            modal.classList.remove('hidden');
        }

        function closeRestorePreviewModal() {
            document.getElementById('restore-preview-modal')?.classList.add('hidden');
        }

        // Delegate from document because this script executes before the modal markup
        // is parsed. This reliably handles mouse, pen, and touch outside the dialog.
        if (!document.documentElement.dataset.restorePreviewOutsideDismissBound) {
            document.documentElement.dataset.restorePreviewOutsideDismissBound = 'true';
            document.addEventListener('pointerdown', (event) => {
                const modal = document.getElementById('restore-preview-modal');
                if (!modal || modal.classList.contains('hidden')) return;
                const dialog = modal.firstElementChild;
                if (event.target === modal || (dialog && !dialog.contains(event.target))) {
                    closeRestorePreviewModal();
                }
            }, true);
        }

        function importBackup(event, expectedType = 'any') {
            const inputId = event && event.target ? event.target.id : 'import-backup-input';
            const reset = () => resetImportInput(inputId);
            const file = event.target.files && event.target.files[0];
            if (!file) return;
            // The selected file is now being processed; remove the inline warning.
            // The restore confirmation and final result modal render above the options modal.
            const warning = document.getElementById('backup-import-warning');
            if (warning) warning.classList.add('hidden');
            const reader = new FileReader();
            reader.onload = () => {
                let backup;
                try { backup = JSON.parse(reader.result); }
                catch (e) { showModal('error', 'Invalid Backup', 'The selected file is not valid JSON.'); reset(); return; }

                const isSingleProfileBackup = backup && backup.app === 'LedgerFlow' && backup.backupType === 'profile' && backup.profile && typeof backup.profile === 'object' && backup.profile.data && typeof backup.profile.data === 'object';
                const isFullBackup = backup && backup.app === 'LedgerFlow' && Array.isArray(backup.profiles) && backup.profiles.length > 0;
                if (!isSingleProfileBackup && !isFullBackup) {
                    showModal('error', 'Invalid Backup', 'This file is not a valid LedgerFlow full backup or single-profile backup.');
                    reset();
                    return;
                }
                if (expectedType === 'profile' && !isSingleProfileBackup) {
                    showModal('error', 'Choose a Profile Backup', 'This import option accepts only a single-profile JSON backup. Your ledger has not been changed.');
                    reset();
                    return;
                }
                if (expectedType === 'full' && !isFullBackup) {
                    showModal('error', 'Choose a Full Backup', 'This import option accepts only a complete LedgerFlow backup. Your ledger has not been changed.');
                    reset();
                    return;
                }

                if (isSingleProfileBackup) {
                    showRestorePreviewModal({ profiles: [backup.profile] }, async () => {
                        try {
                            if (typeof createLocalBackupsForAllProfiles !== 'function') throw new Error('The safety backup service is not available. No data was changed.');
                            createLocalBackupsForAllProfiles('before-single-profile-restore');
                            await addRestoredProfile(backup.profile);
                        } catch (error) {
                            console.error('Single-profile restore failed:', error);
                            showModal('error', 'Profile Restore Failed', error?.message || 'Unable to restore this profile.');
                        }
                    }, 'add');
                    reset();
                    return;
                }

                showRestorePreviewModal(backup, () => {
                    try {
                        if (typeof createLocalBackupsForAllProfiles !== 'function') {
                            throw new Error('The safety backup service is not available. No data was changed.');
                        }
                        var preRestoreSafetyBackups = createLocalBackupsForAllProfiles('before-full-restore');
                    } catch (backupError) {
                        showModal('error', 'Safety Backup Failed', backupError.message || 'The restore was cancelled.');
                        return;
                    }

                    // Restore the shared Master URL (if the backup carried one).
                    if (typeof backup.masterUrl === 'string') setMasterUrl(backup.masterUrl);
                    // Adopt the backup's namespace code ONLY when this device
                    // isn't signed in — a signed-in account keeps its own
                    // workspace uid so restored profiles reconnect there.
                    if (!isSignedIn() && typeof backup.uid === 'string' && /^[A-Za-z0-9]{8}$/.test(backup.uid)) {
                        localStorage.setItem('lf_uid', backup.uid.toUpperCase());
                    }
                    localStorage.removeItem('lf_deleted_profiles');
                    const newProfiles =
                        backup.profiles.map(
                            p => ({
                                id:
                                    crypto.randomUUID(),

                                name:
                                    (
                                        p.name ||
                                        'Profile'
                                    ).slice(0, 40),

                                color:
                                    typeof p.color ===
                                    'number'
                                        ? p.color
                                        : 0,

                                createdAt:
                                    p.createdAt ||
                                    Date.now(),

                                archived:
                                    p.archived ===
                                    true,

                                archivedAt:
                                    p.archivedAt ||
                                    null
                            })
                        );

                    // Ensure at least one restored
                    // profile is active.
                    if (
                        !newProfiles.some(
                            profile =>
                                profile.archived !==
                                true
                        ) &&
                        newProfiles.length > 0
                    ) {
                        newProfiles[0].archived =
                            false;

                        newProfiles[0].archivedAt =
                            null;
                    }

                    // Keep the replaced profiles recoverable for 30 days as well as in the automatic safety backup.
                    const profilesBeingReplaced = getProfiles();
                    const previousActiveProfileId = state.activeProfileId;
                    const replacedRecoveryIds = [];
                    for (const oldProfile of profilesBeingReplaced) {
                        const oldData = loadProfileData(oldProfile.id) || {};
                        const recoveryId = crypto.randomUUID();
                        replacedRecoveryIds.push(recoveryId);
                        addToRecentlyDeleted({ recoveryId, type: 'profile', id: oldProfile.id, name: oldProfile.name, color: oldProfile.color, archived: oldProfile.archived === true, archivedAt: oldProfile.archivedAt || null, transactions: Array.isArray(oldData.transactions) ? oldData.transactions : [], data: oldData, replacedByBackupRestore: true });
                    }
                    pushUndo('Full backup restored', () => {
                        removeRecentlyDeleted(replacedRecoveryIds);
                        const backupById = new Map((preRestoreSafetyBackups || []).map(item => [item.profileId, item]));
                        for (const oldProfile of profilesBeingReplaced) {
                            const safety = backupById.get(oldProfile.id);
                            if (safety?.settings) saveProfileData(oldProfile.id, safety.settings);
                        }
                        saveProfiles(profilesBeingReplaced);
                        state.activeProfileId = profilesBeingReplaced.some(item => item.id === previousActiveProfileId) ? previousActiveProfileId : profilesBeingReplaced[0]?.id;
                        if (state.activeProfileId) { localStorage.setItem('lf_active_profile', state.activeProfileId); loadActiveProfileIntoState(); }
                        renderProfileManager(); renderProfileSwitcher(); renderApp();
                        showModal('success', 'Restore Undone', 'Your profiles and ledger data from before the backup restore have been reinstated.');
                    });
                    // Wipe old profile blobs, then write the restored ones with fresh ids
                    getProfiles().forEach(p => localStorage.removeItem(profileStorageKey(p.id)));
                    newProfiles.forEach((p, i) => {
                        const src = backup.profiles[i].data || {};
                        saveProfileData(p.id, {
                            transactions: Array.isArray(src.transactions) ? src.transactions : [],
                            reconcileDate: src.reconcileDate || '',
                            reconcileEnabled: normalizeBooleanSetting(
                                src.reconcileEnabled,
                                true
                            ),
                            sheetId: src.sheetId || '',
                            sheetUrl: src.sheetUrl || '',
                            tabName: src.tabName || '',
                            autoSync: src.autoSync !== false,
                            lastSyncTime: src.lastSyncTime || null,
                            lastSyncTimestamp: src.lastSyncTimestamp || 0
                        });
                    });
                    saveProfiles(newProfiles);

                    const firstActiveProfile =
                        newProfiles.find(
                            profile =>
                                profile.archived !==
                                true
                        );

                    state.activeProfileId =
                        firstActiveProfile
                            ? firstActiveProfile.id
                            : newProfiles[0].id;

                    localStorage.setItem(
                        'lf_active_profile',
                        state.activeProfileId
                    );

                    loadActiveProfileIntoState();
                    buildCalendarSelectors();
                    renderProfileManager();
                    renderApp();
                    switchTab('dashboard');
                    closeBackupActionPanels();
                    showModal('success', 'Full Backup Imported Successfully', `Restored ${newProfiles.length} profile(s) and their ledger data. All previous local profiles and data were replaced.`);
                });
                reset();
            };
            reader.readAsText(file);
        }

        function resetImportInput(inputId = 'import-backup-input') {
            const input = document.getElementById(inputId);
            if (input) input.value = '';
        }

        // Diagnostics display
        function updateDiagnosticsDisplay() {
            const diagStatus = document.getElementById('diag-status');
            const diagTime = document.getElementById('diag-time');
            if (diagStatus) {
                if (state.syncPending) { diagStatus.innerText = "Synchronizing..."; diagStatus.className = "font-bold text-amber-600"; }
                else if (state.lastSyncTime) { diagStatus.innerText = "Linked with Sheet Database"; diagStatus.className = "font-bold text-emerald-600 dark:text-emerald-400"; }
                else { diagStatus.innerText = "Offline Local Cache Mode"; diagStatus.className = "font-bold text-slate-500"; }
            }
            if (diagTime) diagTime.innerText = state.lastSyncTime || "Never synced";
        }

        // Modal system
        function showModal(type, title, description, actionText = 'OK', confirmCallback = null) {
            const modal = document.getElementById('custom-modal');
            const iconContainer = document.getElementById('modal-icon-container');
            const mTitle = document.getElementById('modal-title');
            const mDesc = document.getElementById('modal-description');
            const mActions = document.getElementById('modal-actions');
            if (!modal || !iconContainer || !mTitle || !mDesc || !mActions) return;

            mTitle.innerText = title;
            mDesc.innerText = description;

            if (type === 'info') {
                iconContainer.className = "mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 mb-4";
                iconContainer.innerHTML = '<svg class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v7.5h7.5M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z" /></svg>';
                window.modalConfirmAction = () => {
                    if (confirmCallback) confirmCallback();
                    closeModal();
                };
                mActions.innerHTML = `
                    <button onclick="closeModal()" class="flex-1 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-100 font-semibold py-2.5 px-4 rounded-xl transition-all text-sm">Later</button>
                    <button onclick="modalConfirmAction()" class="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 px-4 rounded-xl transition-all text-sm">${actionText}</button>
                `;
            } else if (type === 'success') {
                iconContainer.className = "mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 mb-4";
                iconContainer.innerHTML = '<svg class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="m4.5 12.75 6 6 9-13.5" /></svg>';
                mActions.innerHTML = `<button onclick="closeModal()" class="w-full bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white font-bold py-2.5 px-4 rounded-xl transition-all text-sm">${actionText}</button>`;
            } else if (type === 'error') {
                iconContainer.className = "mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-rose-100 dark:bg-rose-950 text-rose-600 dark:text-rose-400 mb-4";
                iconContainer.innerHTML = '<svg class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z" /></svg>';
                mActions.innerHTML = `<button onclick="closeModal()" class="w-full bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white font-bold py-2.5 px-4 rounded-xl transition-all text-sm">${actionText}</button>`;
            } else if (type === 'confirm') {
                iconContainer.className = "mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-amber-100 dark:bg-amber-950 text-amber-600 dark:text-amber-400 mb-4";
                iconContainer.innerHTML = '<svg class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.008v.008H12v-.008Z" /></svg>';
                // Close the confirmation first so a success/error modal opened by the
                // callback remains visible instead of being immediately hidden.
                window.modalConfirmAction = () => {
                    closeModal();
                    if (confirmCallback) confirmCallback();
                };
                mActions.innerHTML = `
                    <button onclick="closeModal()" class="flex-1 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-300 font-semibold py-2.5 px-4 rounded-xl transition-all text-sm">Cancel</button>
                    <button onclick="modalConfirmAction()" class="flex-1 bg-rose-600 hover:bg-rose-700 text-white font-bold py-2.5 px-4 rounded-xl transition-all text-sm">${actionText}</button>
                `;
            }
            modal.classList.remove('hidden');
        }

        function closeModal() {
            const modal = document.getElementById('custom-modal');
            if (modal) modal.classList.add('hidden');
            window.modalConfirmAction = null;
        }

        // Initialize App
        // Replay the spring value-pop only when an element's rendered text
        // actually changed (so filter/search re-renders never re-pop totals).
        function popStat(el) {
            if (!el) return;
            if (el.dataset.v !== el.textContent) {
                el.dataset.v = el.textContent;
                el.classList.remove('lf-pop');
                void el.offsetWidth; // force reflow so the animation restarts
                el.classList.add('lf-pop');
            }
        }

        // Animated counter: smoothly counts from old value to new value.
        // Stores previous value per element ID so re-renders animate the diff.
    const _animPrev = {};

    function updateMetricAmountScrolling() {
        const amountIds = [
            'total-received',
            'total-payments',
            'total-balance'
        ];

        amountIds.forEach((id) => {
            const amountElement = document.getElementById(id);

            if (!amountElement) {
                return;
            }

            const container = amountElement.parentElement;

            if (!container || !container.classList.contains('metric-amount-scroll')) {
                return;
            }

            container.classList.remove('is-overflowing');
            amountElement.style.removeProperty('--metric-scroll-distance');

            const amountWidth = amountElement.scrollWidth;
            const containerWidth = container.clientWidth;
            const overflowWidth = amountWidth - containerWidth;

            if (overflowWidth > 1) {
                amountElement.style.setProperty(
                    '--metric-scroll-distance',
                    `-${overflowWidth}px`
                );

                container.classList.add('is-overflowing');
            }
        });
    }
        
    function updateMobileDetailAmountScrolling() {
        const amountContainers = document.querySelectorAll(
            '.lf-mobile-detail-amount'
        );

        amountContainers.forEach((container) => {
            const content = container.querySelector(
                '.lf-mobile-detail-amount-content'
            );

            if (!content) {
                return;
            }

            container.classList.remove('is-overflowing');

            content.style.removeProperty(
                '--mobile-detail-scroll-distance'
            );

            const availableWidth =
                container.clientWidth -
                parseFloat(
                    getComputedStyle(container).paddingLeft
                ) -
                parseFloat(
                    getComputedStyle(container).paddingRight
                );

            const contentWidth = content.scrollWidth;

            const overflowWidth =
                contentWidth - availableWidth;

            if (overflowWidth > 1) {
                content.style.setProperty(
                    '--mobile-detail-scroll-distance',
                    `-${overflowWidth}px`
                );

                container.classList.add('is-overflowing');
            }
        });
    }

    function updateTransactionAmountScrolling() {
        const amountCells = document.querySelectorAll(
            'table.lf-tbl td.lf-tbl-amount'
        );

        amountCells.forEach((cell) => {
            const amountElement = cell.querySelector('span');

            if (!amountElement) {
                return;
            }

            cell.classList.remove('is-overflowing');

            amountElement.style.removeProperty(
                '--transaction-amount-scroll-distance'
            );

            const cellWidth = cell.clientWidth;
            const amountWidth = amountElement.scrollWidth;
            const overflowWidth = amountWidth - cellWidth;

            if (overflowWidth > 1) {
                amountElement.style.setProperty(
                    '--transaction-amount-scroll-distance',
                    `-${overflowWidth}px`
                );

                cell.classList.add('is-overflowing');
            }
        });
    }

    function animateValue(el, target, suffix) {
        if (!el) return;

        const id = el.id || Math.random().toString(36);
        const prev = _animPrev[id] ?? 0;
        _animPrev[id] = target;

        if (prev === target) {
            // Still ensure final text is correct
            el.textContent = (suffix === '%')
                ? target.toFixed(1) + '%'
                : formatCurrency(target);

            requestAnimationFrame(updateMetricAmountScrolling);
            return;
        }

        const duration = Math.min(
            700,
            Math.max(300, Math.abs(target - prev) * 0.3)
        );

        const start = performance.now();
        const isNeg = target < 0;
        const from = Math.abs(prev);
        const to = Math.abs(target);

        function tick(now) {
            const p = Math.min((now - start) / duration, 1);
            const eased = 1 - Math.pow(1 - p, 3);
            const current = from + (to - from) * eased;

            if (suffix === '%') {
                el.textContent = current.toFixed(1) + '%';
            } else {
                el.textContent = formatCurrency(
                    isNeg ? -current : current
                );
            }

            if (p < 1) {
                requestAnimationFrame(tick);
            } else {
                el.textContent = (suffix === '%')
                    ? target.toFixed(1) + '%'
                    : formatCurrency(target);

                popStat(el);
                requestAnimationFrame(updateMetricAmountScrolling);
            }
        }

        requestAnimationFrame(tick);
    }

    window.addEventListener('resize', () => {
        requestAnimationFrame(() => {
            updateMetricAmountScrolling();
            updateMobileDetailAmountScrolling();
            updateTransactionAmountScrolling();
        });
    });

        // 3D card tilt: pointer-following rotation. Inline transforms are
        // intentionally applied with !important so older card hover rules cannot
        // override the live pointer rotation.
        function initCardTilt() {
            const cards = Array.from(document.querySelectorAll('[data-tilt]'));
            if (!cards.length || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

            const maxTilt = 9;
            const perspective = 1200;

            cards.forEach((card) => {
                if (card.dataset.tiltBound === 'true') return;
                card.dataset.tiltBound = 'true';
                let frame = null;

                const applyTransform = (value) => {
                    card.style.setProperty('transform', value, 'important');
                };

                const reset = () => {
                    if (frame) cancelAnimationFrame(frame);
                    frame = null;
                    card.style.setProperty('transition', 'transform 420ms cubic-bezier(0.16, 1, 0.3, 1), box-shadow 320ms ease', 'important');
                    applyTransform(`perspective(${perspective}px) rotateX(0deg) rotateY(0deg) translateY(0) scale(1)`);
                    card.style.removeProperty('--gx');
                    card.style.removeProperty('--gy');
                };

                card.addEventListener('pointerenter', (event) => {
                    if (event.pointerType === 'touch') return;
                    card.style.setProperty('transform-style', 'preserve-3d', 'important');
                }, { passive: true });

                card.addEventListener('pointermove', (event) => {
                    if (event.pointerType === 'touch') return;
                    const rect = card.getBoundingClientRect();
                    if (!rect.width || !rect.height) return;

                    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
                    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
                    const rotateX = (0.5 - y) * maxTilt;
                    const rotateY = (x - 0.5) * maxTilt;
                    const transform = `perspective(${perspective}px) rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg) translateY(-7px) scale(1.015)`;

                    card.style.setProperty('--gx', `${(x * 100).toFixed(2)}%`);
                    card.style.setProperty('--gy', `${(y * 100).toFixed(2)}%`);
                    if (frame) cancelAnimationFrame(frame);
                    frame = requestAnimationFrame(() => {
                        card.style.setProperty('transition', 'transform 70ms linear, box-shadow 180ms ease', 'important');
                        applyTransform(transform);
                    });
                }, { passive: true });

                card.addEventListener('pointerleave', reset, { passive: true });
                card.addEventListener('pointercancel', reset, { passive: true });
            });
        }

    window.addEventListener('load', () => {
            /*
             * Use the device's LOCAL date instead of toISOString().
             *
             * toISOString() uses UTC and can produce the wrong calendar date
             * depending on the user's timezone.
             */
            const getTodayLocal = () => {
                const now = new Date();
    
                const year =
                    now.getFullYear();
    
                const month =
                    String(
                        now.getMonth() + 1
                    ).padStart(2, '0');
    
                const day =
                    String(
                        now.getDate()
                    ).padStart(2, '0');
    
                return `${year}-${month}-${day}`;
            };
    
            /*
             * Prevent the same date input from receiving duplicate listeners.
             */
            const futureDateListenersBound =
                new WeakSet();
    
            /*
             * Apply the future-date restriction to one input.
             */
            const restrictDateInput =
                (input) => {
                    if (
                        !input ||
                        input.type !== 'date'
                    ) {
                        return;
                    }
    
                    const today =
                        getTodayLocal();
    
                    /*
                     * Always refresh max because the application may remain
                     * open overnight.
                     */
                    input.max =
                        today;
    
                    /*
                     * Immediately correct an existing future value.
                     */
                    if (
                        input.value &&
                        input.value > today
                    ) {
                        input.value =
                            today;
                    }
    
                    /*
                     * Add event listeners only once per input.
                     */
                    if (
                        futureDateListenersBound.has(
                            input
                        )
                    ) {
                        return;
                    }
    
                    futureDateListenersBound.add(
                        input
                    );
    
                    const preventFutureDate =
                        () => {
                            const currentToday =
                                getTodayLocal();
    
                            /*
                             * Keep the native mobile calendar restricted even
                             * if the page remains open until the next day.
                             */
                            input.max =
                                currentToday;
    
                            if (
                                input.value &&
                                input.value >
                                    currentToday
                            ) {
                                input.value =
                                    currentToday;
    
                                input.dispatchEvent(
                                    new Event(
                                        'change',
                                        {
                                            bubbles:
                                                true
                                        }
                                    )
                                );
                            }
                        };
    
                    /*
                     * input handles manual changes while change handles native
                     * desktop and mobile date pickers.
                     */
                    input.addEventListener(
                        'input',
                        preventFutureDate
                    );
    
                    input.addEventListener(
                        'change',
                        preventFutureDate
                    );
    
                    /*
                     * Some mobile browsers update the value immediately before
                     * focus leaves the native date picker.
                     */
                    input.addEventListener(
                        'blur',
                        preventFutureDate
                    );
    
                    /*
                     * Reapply max whenever the native mobile picker is opened.
                     */
                    input.addEventListener(
                        'focus',
                        () => {
                            input.max =
                                getTodayLocal();
                        }
                    );
                };
    
            /*
             * Apply restrictions to every current date input.
             */
            const restrictAllFutureDates =
                () => {
                    document
                        .querySelectorAll(
                            'input[type="date"]'
                        )
                        .forEach(
                            restrictDateInput
                        );
                };
    
            restrictAllFutureDates();
    
            /*
             * Explicitly protect all currently known date fields.
             *
             * These IDs remain protected even if their type attribute or
             * surrounding UI is changed later.
             */
            [
                'tx-date',
    
                'reconcile-date',
    
                'filter-from-date',
    
                'filter-to-date',
    
                'report-filter-from-date',
    
                'report-filter-to-date',
    
                'export-from',
    
                'export-to'
            ].forEach(
                (id) => {
                    const input =
                        document.getElementById(
                            id
                        );
    
                    if (
                        input
                    ) {
                        restrictDateInput(
                            input
                        );
                    }
                }
            );
    
            /*
             * Detect date inputs created or replaced dynamically after page
             * startup, including mobile-specific UI rendering.
             */
            const dateInputObserver =
                new MutationObserver(
                    (mutations) => {
                        mutations.forEach(
                            (mutation) => {
                                mutation
                                    .addedNodes
                                    .forEach(
                                        (node) => {
                                            if (
                                                node.nodeType !==
                                                Node.ELEMENT_NODE
                                            ) {
                                                return;
                                            }
    
                                            if (
                                                node.matches &&
                                                node.matches(
                                                    'input[type="date"]'
                                                )
                                            ) {
                                                restrictDateInput(
                                                    node
                                                );
                                            }
    
                                            if (
                                                node.querySelectorAll
                                            ) {
                                                node
                                                    .querySelectorAll(
                                                        'input[type="date"]'
                                                    )
                                                    .forEach(
                                                        restrictDateInput
                                                    );
                                            }
                                        }
                                    );
                            }
                        );
    
                        /*
                         * Also recheck existing inputs because application
                         * rendering code may modify max or value attributes.
                         */
                        restrictAllFutureDates();
                    }
                );
    
            dateInputObserver.observe(
                document.body,
                {
                    childList:
                        true,
    
                    subtree:
                        true
                }
            );
    
            /*
             * Prevent application code from removing the max restriction.
             */
            window.setInterval(
                restrictAllFutureDates,
                1000
            );
    
            const txDateInput =
                document.getElementById(
                    'tx-date'
                );
    
            if (
                txDateInput
            ) {
                const today =
                    getTodayLocal();
    
                txDateInput.max =
                    today;
    
                /*
                 * Only set today's date for an empty Add Transaction form.
                 * Do not overwrite an existing transaction while editing.
                 */
                if (
                    !txDateInput.value
                ) {
                    txDateInput.value =
                        today;
                }
            }
    
            const reconcileDateInput =
                document.getElementById(
                    'reconcile-date'
                );
    
            if (
                reconcileDateInput
            ) {
                reconcileDateInput.max =
                    getTodayLocal();
            }

        // Automatically follow the device's default color scheme preference.
        // Theme is local-only and is never stored or synchronized.
        const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        document.documentElement.classList.toggle('dark', prefersDark);

        // Profile bootstrap: migrate any legacy single-ledger data into a
        // default 'Personal' profile, then restore the active profile.
        migrateLegacyData();
        state.activeProfileId =
            localStorage.getItem(
                'lf_active_profile'
            );

        const profiles = getProfiles();

        const activeProfiles =
            profiles.filter(
                profile =>
                    profile.archived !== true
            );

        const currentProfile =
            profiles.find(
                profile =>
                    profile.id ===
                    state.activeProfileId
            );

        if (
            !state.activeProfileId ||
            !currentProfile ||
            currentProfile.archived === true
        ) {
            state.activeProfileId =
                activeProfiles.length
                    ? activeProfiles[0].id
                    : null;

            if (state.activeProfileId) {
                localStorage.setItem(
                    'lf_active_profile',
                    state.activeProfileId
                );
            }
        }

        loadActiveProfileIntoState();

        // Always start the Dashboard on the current calendar month and year.
        // Do this after restoring the active profile and before renderApp reads
        // the select controls, so a previously saved 'All Months' value cannot
        // overwrite the intended startup period.
        const startupPeriod = new Date();
        state.selectedMonth = String(startupPeriod.getMonth());
        state.selectedYear = String(startupPeriod.getFullYear());
        state.yearUserSelected = false;
        buildCalendarSelectors();

        // Immediately render the locally cached profile data.
        // Cloud synchronization will update the UI later when newer data arrives.
        renderApp();
        
        const today = getTodayLocal();

        const reconcileDateEl = document.getElementById(
            'reconcile-date'
        );
        
        if (reconcileDateEl) {
            reconcileDateEl.value = state.lastCheckedDate;
            reconcileDateEl.max = today;
        
            // Ensure a future date restored from saved data
            // cannot remain in local storage.
            if (
                reconcileDateEl.value &&
                reconcileDateEl.value > today
            ) {
                reconcileDateEl.value = today;
                state.lastCheckedDate = today;
                saveState();
            }
        }

            // Force Dashboard to be the initial screen and ensure
            // its navigation tab remains visually selected.
            switchTab('dashboard');
            
            toggleTypeUI('Receive');
            renderProfileManager();
            applyDateValueOverlays();
            
            // Reapply the active Dashboard state after startup rendering.
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    switchTab('dashboard');
                });
            });
            
            // Ensure scripts that finish loading after the main application
            // cannot leave the Dashboard panel and navigation out of sync.
            window.addEventListener(
                'load',
                () => {
                    switchTab('dashboard');
                },
                { once: true }
            );
            // Keep the green logo screen visible until the dashboard has had a
            // chance to render. This bridges the Android system splash and the
            // WebView's first paint so no black or blank frame is exposed.
            let startupSplashFinished = false;
            const finishStartupSplash = () => {
                if (startupSplashFinished) return;
                startupSplashFinished = true;
                requestAnimationFrame(() => {
                    requestAnimationFrame(() => {
                        const splash = document.getElementById('startup-splash');
                        if (splash) splash.classList.add('lf-hidden');
                        document.body.classList.remove('lf-splashing');
                    });
                });
            };

            // Do not call startupSync() here. This inline script still contains
            // the legacy synchronization implementation. The current cloud
            // implementation is loaded below from js/auto-cloud.js and starts
            // after the window load event.
            if (document.readyState === 'complete') {
                finishStartupSplash();
            } else {
                window.addEventListener('load', finishStartupSplash, { once: true });
                // Never keep the splash indefinitely if a third-party resource stalls.
                window.setTimeout(finishStartupSplash, 1800);
            }

            // Task #7: enable the 3D tilt cards (desktop only, auto-skipped on
            // touch + reduced-motion), and let the theme icon's spin re-trigger.
            initCardTilt();
            const tbtn = document.getElementById('theme-toggle-btn');

            // Transaction table: JS-driven description column width so
            // Chrome's table-layout:fixed calc/auto halving bug doesn't truncate it.
            // Runs on load, resize, and after every table render.
            function resizeTableDescCol() {
                // Responsive CSS owns all transaction-table column sizing.
            }
            // Debounced resize
            let resizeTimer;
            window.addEventListener('resize', () => {
                clearTimeout(resizeTimer);
                resizeTimer = setTimeout(resizeTableDescCol, 50);
            });
            // Initial call after everything is laid out
            setTimeout(resizeTableDescCol, 0);
            if (tbtn) {
                tbtn.addEventListener('animationend', () => tbtn.classList.remove('lf-spin'));
            }

            // Keep the mobile dd-mm-yyyy date overlays fresh when a date value
            // changes via the native picker, and when the viewport crosses the
            // mobile/desktop breakpoint.
            document.addEventListener('change', (e) => {
                if (e.target && e.target.type === 'date') applyDateValueOverlays();
            });
            if (typeof MOBILE_DATE_QUERY.addEventListener === 'function') {
                MOBILE_DATE_QUERY.addEventListener('change', applyDateValueOverlays);
            } else if (MOBILE_DATE_QUERY.addListener) {
                MOBILE_DATE_QUERY.addListener(applyDateValueOverlays);
            }
        });

        // Lightweight global toast used by native update flows.
        // Some Android paths can execute before the optional toast component is
        // initialized, so keep this function dependency-free and always safe.
        function showToast(message, duration = 3200) {
            const existing = document.getElementById('ledgerflow-runtime-toast');
            if (existing) existing.remove();
            const toast = document.createElement('div');
            toast.id = 'ledgerflow-runtime-toast';
            toast.setAttribute('role', 'status');
            toast.className = 'fixed left-1/2 bottom-6 z-[2000] -translate-x-1/2 max-w-[calc(100vw-2rem)] rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white shadow-2xl';
            toast.textContent = String(message || '');
            document.body.appendChild(toast);
            window.setTimeout(() => toast.remove(), Math.max(1200, Number(duration) || 3200));
        }

        const LEDGERFLOW_APK_URL = 'https://ledgerflow-pink.vercel.app/LedgerFlow-2.3.15.apk';
        const LEDGERFLOW_RELEASE_API = 'https://api.github.com/repos/aayushj50/LedgerFlow/releases/latest';
        const LEDGERFLOW_APP_VERSION = '2.3.33';

        function compareVersions(a, b) {
            const normalize = (value) => String(value || '')
                .trim()
                .replace(/^v/i, '')
                .split('-')[0]
                .split('.')
                .map((part) => Number.parseInt(part, 10) || 0);
            const left = normalize(a);
            const right = normalize(b);
            const length = Math.max(left.length, right.length);
            for (let index = 0; index < length; index += 1) {
                const difference = (left[index] || 0) - (right[index] || 0);
                if (difference !== 0) return difference;
            }
            return 0;
        }

        async function getNativeLedgerFlowVersion() {
            try {
                const appVersionPlugin = window.Capacitor?.Plugins?.AppVersion;
                if (!appVersionPlugin?.getVersion) return null;
                const result = await appVersionPlugin.getVersion();
                return result?.version || null;
            } catch (error) {
                console.warn('Native version lookup failed:', error);
                return null;
            }
        }

        function isNativeLedgerFlowApp() {
            try {
                if (typeof window.Capacitor?.isNativePlatform === 'function') {
                    return window.Capacitor.isNativePlatform();
                }
                return window.Capacitor?.getPlatform?.() === 'android';
            } catch {
                return false;
            }
        }

        function configureAndroidDownloadAvailability() {
            const isNative = isNativeLedgerFlowApp();
            const downloadCard = document.getElementById('android-app-download-card');
            const authDownloadButton = document.getElementById('auth-android-download-btn');
            const appVersionSection = document.getElementById('ledgerflow-app-version-section');
            if (downloadCard) downloadCard.classList.toggle('hidden', isNative);
            if (authDownloadButton) authDownloadButton.classList.toggle('hidden', isNative);
            // Version and update controls are app-only; never show them on web/PWA.
            if (appVersionSection) appVersionSection.classList.toggle('hidden', !isNative);
        }

        const LEDGERFLOW_UPDATE_CONFIG_URL = '/app-update.json';
        const LEDGERFLOW_DOWNLOAD_PAGE_URL = 'https://ledgerflow-pink.vercel.app/?tab=settings&scroll=android-app-download-card#android-app-download-card';

        const LEDGERFLOW_PENDING_NATIVE_UPDATE_KEY = 'ledgerflow-pending-native-update';
        let ledgerFlowNativeUpdateRetryTimer = null;

        async function openLedgerFlowDownloadPage(update = null) {
            // Native Android builds download the APK inside LedgerFlow and then
            // hand it directly to Android's package installer. Android requires
            // the user to approve installation and, on first use, allow this app
            // to install unknown apps. After that permission is granted, the
            // pending update automatically resumes when the app is reopened.
            if (isNativeLedgerFlowApp()) {
                const updater = window.Capacitor?.Plugins?.ApkUpdater;
                const configuredApkUrl = String(update?.apkUrl || LEDGERFLOW_UPDATE_CONFIG_URL.replace(/app-update\.json.*$/i, 'LedgerFlow.apk'));
                const separator = configuredApkUrl.includes('?') ? '&' : '?';
                const apkUrl = `${configuredApkUrl}${separator}ledgerflow_update=${encodeURIComponent(String(update?.version || 'latest'))}-${Date.now()}`;
                if (!updater?.installFromUrl) {
                    showModal('error', 'Update Unavailable', 'The native update service is not available in this installed version. Please install the next update manually once.');
                    return;
                }

                try {
                    localStorage.setItem(LEDGERFLOW_PENDING_NATIVE_UPDATE_KEY, JSON.stringify({
                        apkUrl,
                        sha256: String(update?.sha256 || ''),
                        requestedAt: Date.now()
                    }));
                    showToast('Downloading the latest LedgerFlow update…');
                    const result = await updater.installFromUrl({ url: apkUrl, version: String(update?.version || 'latest'), sha256: String(update?.sha256 || '') });
                    if (result?.permissionRequired) {
                        showToast('Allow “Install unknown apps” for LedgerFlow. The update will continue automatically when you return.');
                        return;
                    }
                    localStorage.removeItem(LEDGERFLOW_PENDING_NATIVE_UPDATE_KEY);
                    return;
                } catch (error) {
                    localStorage.removeItem(LEDGERFLOW_PENDING_NATIVE_UPDATE_KEY);
                    console.warn('Native update installation failed:', error);
                    showModal('error', 'Update Download Failed', error?.message || 'LedgerFlow could not download the update. Please try again.');
                    return;
                }
            }

            window.location.assign(LEDGERFLOW_DOWNLOAD_PAGE_URL);
        }

        async function startLedgerFlowUpdate(update = window.__ledgerflowPendingUpdate) {
            if (!update?.apkUrl) {
                await checkLedgerFlowUpdate(true);
                update = window.__ledgerflowPendingUpdate;
            }
            if (!update?.apkUrl) {
                showModal('error', 'Update Unavailable', 'The latest APK download is not configured yet.');
                return;
            }
            await openLedgerFlowDownloadPage(update);
        }

        async function resumePendingLedgerFlowUpdate() {
            if (!isNativeLedgerFlowApp()) return;
            if (ledgerFlowNativeUpdateRetryTimer) {
                clearTimeout(ledgerFlowNativeUpdateRetryTimer);
                ledgerFlowNativeUpdateRetryTimer = null;
            }
            let pending;
            try {
                pending = JSON.parse(localStorage.getItem(LEDGERFLOW_PENDING_NATIVE_UPDATE_KEY) || 'null');
            } catch {
                localStorage.removeItem(LEDGERFLOW_PENDING_NATIVE_UPDATE_KEY);
                return;
            }
            if (!pending?.apkUrl || Date.now() - Number(pending.requestedAt || 0) > 15 * 60 * 1000) {
                localStorage.removeItem(LEDGERFLOW_PENDING_NATIVE_UPDATE_KEY);
                return;
            }
            const updater = window.Capacitor?.Plugins?.ApkUpdater;
            if (!updater?.getInstallPermissionStatus || !updater?.installFromUrl) return;
            try {
                const status = await updater.getInstallPermissionStatus();
                if (!status?.granted) return;
                localStorage.removeItem(LEDGERFLOW_PENDING_NATIVE_UPDATE_KEY);
                showToast('Permission granted. Downloading your update…');
                await updater.installFromUrl({ url: pending.apkUrl, sha256: String(pending.sha256 || '') });
            } catch (error) {
                console.warn('Pending native update retry failed:', error);
                localStorage.removeItem(LEDGERFLOW_PENDING_NATIVE_UPDATE_KEY);
                showModal('error', 'Update Download Failed', error?.message || 'LedgerFlow could not resume the update.');
            }
        }

        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && isNativeLedgerFlowApp()) {
                ledgerFlowNativeUpdateRetryTimer = setTimeout(resumePendingLedgerFlowUpdate, 700);
            }
        });
        window.addEventListener('focus', () => {
            if (isNativeLedgerFlowApp()) {
                ledgerFlowNativeUpdateRetryTimer = setTimeout(resumePendingLedgerFlowUpdate, 700);
            }
        });

        function showLedgerFlowUpdateNotice(update, installedVersion) {
            const latestVersion = String(update?.version || '').replace(/^v/i, '');
            if (!latestVersion) return;

            const noticeKey = `ledgerflow-update-notice-${installedVersion}-${latestVersion}`;
            if (sessionStorage.getItem(noticeKey) === 'shown') return;
            sessionStorage.setItem(noticeKey, 'shown');

            window.__ledgerflowPendingUpdate = update;
            const updateButton = document.getElementById('ledgerflow-update-now-btn');
            if (updateButton) updateButton.classList.remove('hidden');
            const notes = update?.releaseNotes || {};
            const releaseLines = [
                ...(Array.isArray(notes.newFeatures) ? notes.newFeatures.map(item => `• ${item}`) : []),
                ...(Array.isArray(notes.improvements) ? notes.improvements.map(item => `• ${item}`) : []),
                ...(Array.isArray(notes.bugFixes) ? notes.bugFixes.map(item => `• ${item}`) : [])
            ];
            const popupMessage = [
                update?.message || `You are using version ${installedVersion}. Update now to download and install the latest APK.`,
                releaseLines.length ? `\nWhat's new in ${latestVersion}:\n${releaseLines.join('\n')}` : ''
            ].filter(Boolean).join('\n');
            showModal(
                'info',
                `LedgerFlow ${latestVersion} is available`,
                popupMessage,
                'Update Now',
                () => startLedgerFlowUpdate(update)
            );
        }

        function renderLedgerFlowUpdateStatus(installedVersion, latestVersion, hasUpdate) {
            const status = document.getElementById('ledgerflow-update-status');
            const dot = document.getElementById('ledgerflow-update-status-dot');
            const updateButton = document.getElementById('ledgerflow-update-now-btn');
            if (updateButton) updateButton.classList.toggle('hidden', !hasUpdate);
            if (status) {
                status.textContent = hasUpdate
                    ? `A new version (${latestVersion}) is available. You are currently using ${installedVersion}.`
                    : latestVersion
                        ? `You are up to date. Version ${installedVersion} is the latest available release.`
                        : 'The latest release version could not be determined.';
            }
            if (dot) {
                dot.className = `mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${hasUpdate ? 'bg-amber-500' : latestVersion ? 'bg-emerald-500' : 'bg-rose-500'}`;
            }
        }

        function renderLedgerFlowReleaseNotes(update) {
            const container = document.getElementById('ledgerflow-release-notes');
            if (!container) return;
            const notes = update?.releaseNotes || {};
            const sections = [
                ['New Features', notes.newFeatures || []],
                ['Enhanced', notes.improvements || []],
                ['Bug Fixes', notes.bugFixes || []]
            ].filter(([, items]) => Array.isArray(items) && items.length);
            if (!sections.length) { container.innerHTML = '<p class="text-xs text-slate-500 dark:text-slate-400">Release details will appear here when an update is published.</p>'; return; }
            container.innerHTML = sections.map(([title, items]) => `<div class="rounded-xl border border-slate-100 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900"><div class="text-[11px] font-bold text-slate-700 dark:text-slate-200">${title}</div><ul class="mt-2 space-y-1 text-xs leading-5 text-slate-500 dark:text-slate-400">${items.map(item => `<li>• ${String(item)}</li>`).join('')}</ul></div>`).join('');
        }

        async function showLedgerFlowPostUpdateNotes(update, installedVersion) {
            if (!update?.releaseNotes) return;
            const version = String(installedVersion || '').replace(/^v/i, '');
            const key = 'ledgerflow-last-release-notes-version';
            if (localStorage.getItem(key) === version) return;
            localStorage.setItem(key, version);
            const notes = update.releaseNotes;
            const lines = [
                ...(notes.newFeatures || []).map(item => `New: ${item}`),
                ...(notes.improvements || []).map(item => `Enhanced: ${item}`),
                ...(notes.bugFixes || []).map(item => `Fixed: ${item}`)
            ];
            if (!lines.length) return;
            showModal('success', `LedgerFlow ${version} Updated`, `What's new:\n\n${lines.map(item => `• ${item}`).join('\n')}`, 'Got it');
        }

        async function checkLedgerFlowUpdate(manual = false) {
            // APK version checks and update actions belong exclusively to the native Android app.
            if (!isNativeLedgerFlowApp()) return;
            if (manual) {
                const status = document.getElementById('ledgerflow-update-status');
                if (status) status.textContent = 'Checking for updates…';
            }
            let update = null;
            // Show the installed version even if the release endpoint is temporarily unavailable.
            const nativeVersion = isNativeLedgerFlowApp() ? await getNativeLedgerFlowVersion() : null;
            // Android PackageManager is authoritative for the installed APK.
            // The bundled web version is only the fallback for the website/PWA.
            const installedVersion = String(nativeVersion || LEDGERFLOW_APP_VERSION).replace(/^v/i, '').trim();
            const currentEl = document.getElementById('ledgerflow-current-version');
            if (currentEl) currentEl.textContent = installedVersion;
            try {
                const response = await fetch(`${LEDGERFLOW_UPDATE_CONFIG_URL}?t=${Date.now()}`, { cache: 'no-store', headers: { Accept: 'application/json' } });
                if (!response.ok) throw new Error(`Update configuration lookup failed (${response.status})`);
                update = await response.json();
                const latestVersion = String(update?.version || '').replace(/^v/i, '');
                const latestEl = document.getElementById('ledgerflow-latest-version');
                const badge = document.getElementById('ledgerflow-update-version-badge');
                if (latestEl) latestEl.textContent = latestVersion || 'Unavailable';
                if (badge) badge.textContent = `Version ${installedVersion}`;
                renderLedgerFlowReleaseNotes(update);
                const hasUpdate = Boolean(latestVersion && compareVersions(latestVersion, installedVersion) > 0);
                renderLedgerFlowUpdateStatus(installedVersion, latestVersion, hasUpdate);
                if (hasUpdate) {
                    window.__ledgerflowPendingUpdate = update;
                    if (isNativeLedgerFlowApp()) showLedgerFlowUpdateNotice(update, installedVersion);
                    else if (manual) showModal('info', `LedgerFlow ${latestVersion} is available`, update?.message || 'A newer Android APK is available. Use Update Now to continue.');
                } else {
                    window.__ledgerflowPendingUpdate = null;
                    await showLedgerFlowPostUpdateNotes(update, installedVersion);
                    if (manual) showModal('success', 'You are up to date', `LedgerFlow ${installedVersion} is the latest version.`);
                }
            } catch (error) {
                console.warn('LedgerFlow update check failed:', error);
                const latestEl = document.getElementById('ledgerflow-latest-version');
                if (latestEl) latestEl.textContent = 'Unable to check';
                const status = document.getElementById('ledgerflow-update-status');
                const dot = document.getElementById('ledgerflow-update-status-dot');
                if (status) status.textContent = 'Unable to check for updates. Check your internet connection and try again.';
                if (dot) dot.className = 'mt-1 h-2.5 w-2.5 shrink-0 rounded-full bg-rose-500';
                if (manual) showModal('error', 'Update Check Failed', 'LedgerFlow could not check for updates. Please try again later.');
            }
        }

        configureAndroidDownloadAvailability();

        window.addEventListener('load', () => {
            configureAndroidDownloadAvailability();
            if (isNativeLedgerFlowApp()) {
                setTimeout(() => checkLedgerFlowUpdate(false), 1200);
            }
        });

        // PWA Install Prompt
        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            deferredPrompt = e;
            const installBtn = document.getElementById('pwa-install-btn');
            if (installBtn) installBtn.classList.remove('hidden');
            const mobInstallBtn = document.getElementById('mobile-install-btn');
            if (mobInstallBtn) mobInstallBtn.classList.remove('hidden');
        });

        async function requestInstall() {
            if (!deferredPrompt) {
                showModal(
                    "info",
                    "Install Unavailable",
                    "Your browser isn't currently offering the install prompt."
                );
                return;
            }

            deferredPrompt.prompt();

            const { outcome } = await deferredPrompt.userChoice;

            if (outcome === "accepted") {
                const installBtn = document.getElementById("pwa-install-btn");
                if (installBtn) installBtn.classList.add("hidden");
                const mobInstallBtn = document.getElementById("mobile-install-btn");
                if (mobInstallBtn) mobInstallBtn.classList.add("hidden");

                showModal(
                    "success",
                    "Installed",
                    "LedgerFlow has been installed successfully."
                );
            }

            deferredPrompt = null;
        }

        const installBtn = document.getElementById("pwa-install-btn");
        if (installBtn) installBtn.addEventListener("click", requestInstall);

        window.addEventListener("appinstalled", () => {

            deferredPrompt = null;

            const installBtn = document.getElementById("pwa-install-btn");
            if (installBtn) installBtn.classList.add("hidden");

            const mobInstallBtn = document.getElementById("mobile-install-btn");
            if (mobInstallBtn) mobInstallBtn.classList.add("hidden");

        });
    