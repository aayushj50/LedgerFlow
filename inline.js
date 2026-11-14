
        tailwind.config = {
            darkMode: 'class',
            theme: {
                extend: {
                    fontFamily: {
                        sans: ['Plus Jakarta Sans', 'sans-serif'],
                    },
                },
            },
        }
    


        // Desktop guard: never allow the mobile startup splash to participate in
        // first-paint or startup timing on screens wider than 639px.
        if (window.innerWidth > 639) {
            document.body.classList.remove('lf-splashing');
            const desktopSplash = document.getElementById('startup-splash');
            if (desktopSplash) desktopSplash.classList.add('lf-hidden');
        }
    


        // Application State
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
            activeProfileId: null,
            filterFromDate: '',
            filterToDate: '',
            selectedTx: []
        };

        // Reports filter state (independent from dashboard filters)
        let reportMonth = String(new Date().getMonth());
        let reportYear = String(new Date().getFullYear());
        let reportYearUserSelected = false;

        let reportsRatioChart = null;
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
            try { return JSON.parse(localStorage.getItem('lf_profiles') || '[]'); } catch (e) { return []; }
        }

        function saveProfiles(profiles) {
            localStorage.setItem('lf_profiles', JSON.stringify(profiles));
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
        
            state.reconcileEnabled = normalizeBooleanSetting(
                state.reconcileEnabled,
                true
            );
        
            const existingProfileData = loadProfileData(state.activeProfileId);
            saveProfileData(state.activeProfileId, {
                ...existingProfileData,
                transactions: state.transactions,
                reconcileDate: state.lastCheckedDate,
                reconcileEnabled: state.reconcileEnabled,
                sheetId: state.sheetId,
                sheetUrl: state.sheetUrl,
                tabName: state.tabName,
                autoSync: state.autoSync,
                lastSyncTime: state.lastSyncTime,
                lastSyncTimestamp: state.lastSyncTimestamp
            });
        }

        // Load the active profile's data blob into state
        function loadActiveProfileIntoState() {
            const data = state.activeProfileId
                ? loadProfileData(state.activeProfileId)
                : {};
        
            state.transactions = sanitizeTransactions(data.transactions || []);
            state.lastCheckedDate = normalizeReconcileDate(data.reconcileDate) || '';
        
            state.reconcileEnabled = normalizeBooleanSetting(
                data.reconcileEnabled,
                true
            );
        
            state.sheetId = data.sheetId || '';
            state.sheetUrl = data.sheetUrl || '';
            state.tabName = data.tabName || '';
            state.autoSync = data.autoSync !== false;
            state.lastSyncTime = data.lastSyncTime || null;
            state.lastSyncTimestamp = data.lastSyncTimestamp || 0;
            state.syncPending = false;
        
            populateSyncSettingsUI();
        }

        // One-time migration: turn any existing single-ledger data into a
        // default 'Personal' profile, then drop the legacy keys.
        function migrateLegacyData() {
            if (localStorage.getItem('lf_profiles')) {
                return false;
            }
        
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
             * A fresh device must wait for Google Sheets profile discovery.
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
        }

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

            populateProfileList(document.getElementById('profile-menu-list'));
            populateProfileList(document.getElementById('mobile-profile-list'));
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
            getProfiles().forEach(p => {
                const isActive = p.id === state.activeProfileId;
                const bal = profileNetBalance(loadProfileData(p.id));
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.onclick = () => { closeProfileMenu(); closeMobileMenu(); switchProfile(p.id); };
                btn.className = "w-full flex items-center gap-2.5 px-3 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors" + (isActive ? " bg-emerald-50/60 dark:bg-emerald-950/30" : "");
                const avatar = document.createElement('span');
                avatar.className = "w-6 h-6 rounded-full text-white flex items-center justify-center text-[10px] font-bold flex-shrink-0";
                avatar.style.background = PROFILE_COLORS[p.color % PROFILE_COLORS.length];
                avatar.textContent = (p.name || '?').charAt(0).toUpperCase();
                const label = document.createElement('span');
                label.className = "text-xs font-semibold text-slate-700 dark:text-slate-200 truncate flex-1";
                label.textContent = p.name;
                const balance = document.createElement('span');
                balance.className = "text-[10px] font-bold whitespace-nowrap flex-shrink-0 " + (bal > 0 ? "text-emerald-600 dark:text-emerald-400" : (bal < 0 ? "text-rose-600 dark:text-rose-400" : "text-slate-400 dark:text-slate-500"));
                balance.textContent = formatNetBalance(bal);
                const badge = document.createElement('span');
                badge.className = "text-[10px] font-bold " + (isActive ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400");
                badge.textContent = isActive ? '●' : '';
                btn.appendChild(avatar); btn.appendChild(label); btn.appendChild(balance); btn.appendChild(badge);
                list.appendChild(btn);
            });
        }

        function toggleProfileMenu(event) {
            event.stopPropagation();
            const menu = document.getElementById('profile-menu');
            if (menu) menu.classList.toggle('hidden');
        }

        function closeProfileMenu() {
            const menu = document.getElementById('profile-menu');
            if (menu) menu.classList.add('hidden');
        }

        // Mobile hamburger menu
        function toggleMobileMenu(event) {
            event.stopPropagation();
            const menu = document.getElementById('mobile-menu');
            if (!menu) return;
            menu.classList.toggle('open');
            closeProfileMenu();
        }

        function closeMobileMenu() {
            const menu = document.getElementById('mobile-menu');
            if (menu) menu.classList.remove('open');
        }

        async function switchProfile(id) {
            if (id === state.activeProfileId) { closeProfileMenu(); return; }
            const target = getProfiles().find(p => p.id === id);
            if (!target) return;

            saveState();
            state.activeProfileId = id;
            localStorage.setItem('lf_active_profile', id);
            loadActiveProfileIntoState();

            // Repair a stale duplicate cloud link immediately when switching
            // profiles, before any transaction can be read or written.
            await ensureProfileTabIsUnique(id);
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
            if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                setTimeout(() => renderProfileManager(), 300);
            }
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

        // Toggle dark mode
        function toggleDarkMode() {
            const root = document.documentElement;
            const isDark = root.classList.toggle('dark');
            localStorage.setItem('accounting_dark_mode', isDark ? 'true' : 'false');
            if (!state.settings) state.settings = {};
            state.settings.theme = isDark ? 'dark' : 'light';
            if (state.autoSync) scheduleUpload();
            const preservedScrollX = window.scrollX;
            const preservedScrollY = window.scrollY;
            renderApp();
            requestAnimationFrame(() => {
                window.scrollTo({ left: preservedScrollX, top: preservedScrollY, behavior: 'auto' });
            });
            // Task #7: spin the theme icon once on every flip (re-triggerable).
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

        function handleReportYearChange(value) {
            reportYear = String(value ?? '');
            reportYearUserSelected = true;
            renderReportsAnalytics();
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
            if (!reportYearUserSelected && reportMonth !== 'all') {
                reportYear = currentYearValue;
                reportYearUserSelected = false;
            } else if (reportYear !== '' && !availableYears.has(String(reportYear)) && reportMonth !== 'all') {
                reportYear = currentYearValue;
                reportYearUserSelected = false;
            }
            if (state.selectedMonth === '') state.selectedMonth = String(now.getMonth());

            if (reportMonth === '') reportMonth = String(now.getMonth());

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

            const reportFilterMonth = document.getElementById('report-filter-month');
            if (reportFilterMonth) reportFilterMonth.value = reportMonth;
            if (reportYearSelector) reportYearSelector.value = reportYear;

        }

        // Switch application panels
        // Switch application panels
        function switchTab(tabId) {
            ['dashboard', 'reports', 'settings'].forEach(t => {
                const panel = document.getElementById('panel-' + t);
                const tabBtn = document.getElementById('tab-' + t);
                if (panel && tabBtn) {
                    if (t === tabId) {
                        panel.classList.remove('hidden');
                        tabBtn.className = "border-b-2 border-transparent text-emerald-600 dark:text-emerald-400 py-4 px-1 text-sm font-semibold flex items-center space-x-2 transition-all lf-tab-active";
                    } else {
                        panel.classList.add('hidden');
                        tabBtn.className = "border-b-2 border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300 py-4 px-1 text-sm font-semibold flex items-center space-x-2 transition-all";
                    }
                }
            });
            if (tabId === 'settings') {
                renderRecentlyDeletedSection();
            }
            if (tabId === 'reports') {
                // Wait until the now-visible Reports panel has completed layout
                // before creating the chart. This is important on desktop, where
                // a chart initialized while display:none can otherwise skip its
                // entrance animation.
                requestAnimationFrame(() => {
                    requestAnimationFrame(() => {
                        renderReportsAnalytics();
                    });
                });
            }
        }

        // Show all time data - Dashboard
        function showAllTimeData() {
            const filterMonth = document.getElementById('filter-month');
            const filterYear = document.getElementById('filter-year');
            const monthYearFilter = document.getElementById('month-year-filter');
            const dateRangeFilter = document.getElementById('date-range-filter');

            const isCurrentlyAllTime =
                filterMonth &&
                filterMonth.value === 'all';

            // Show month/year filter, hide date range
            if (monthYearFilter) {
                monthYearFilter.classList.remove('hidden');
            }

            if (dateRangeFilter) {
                dateRangeFilter.classList.add('hidden');
            }

            // Reset filter mode button text
            const filterModeText =
                document.getElementById('filter-mode-text');

            if (filterModeText) {
                filterModeText.innerText = 'Date Range';
            }

            if (isCurrentlyAllTime) {
                // Second click: return to the current month and year
                const now = new Date();

                const currentMonth =
                    String(
                        now.getMonth()
                    );

                const currentYear =
                    String(
                        now.getFullYear()
                    );

                if (filterMonth) {
                    filterMonth.value =
                        currentMonth;
                }

                if (filterYear) {
                    filterYear.value =
                        currentYear;
                }

                state.selectedMonth =
                    currentMonth;

                state.selectedYear =
                    currentYear;

                state.yearUserSelected =
                    false;
            } else {
                // First click: show all-time data
                if (filterMonth) {
                    filterMonth.value =
                        'all';
                }

                if (filterYear) {
                    filterYear.value =
                        '';
                }

                state.selectedMonth =
                    'all';

                state.selectedYear =
                    '';
            }

            renderApp();
        }

        // Show all time data - Reports
        function showReportAllTimeData() {
            const reportFilterMonth =
                document.getElementById(
                    'report-filter-month'
                );

            const reportFilterYear =
                document.getElementById(
                    'report-filter-year'
                );

            const monthYearFilter =
                document.getElementById(
                    'report-month-year-filter'
                );

            const dateRangeFilter =
                document.getElementById(
                    'report-date-range-filter'
                );

            const isCurrentlyAllTime =
                reportFilterMonth &&
                reportFilterMonth.value === 'all';

            // Show month/year filter, hide date range
            if (monthYearFilter) {
                monthYearFilter.classList.remove(
                    'hidden'
                );
            }

            if (dateRangeFilter) {
                dateRangeFilter.classList.add(
                    'hidden'
                );
            }

            // Reset filter mode button text
            const filterModeText =
                document.getElementById(
                    'report-filter-mode-text'
                );

            if (filterModeText) {
                filterModeText.innerText =
                    'Date Range';
            }

            if (isCurrentlyAllTime) {
                // Second click: return to the current month and year
                const now =
                    new Date();

                const currentMonth =
                    String(
                        now.getMonth()
                    );

                const currentYear =
                    String(
                        now.getFullYear()
                    );

                if (reportFilterMonth) {
                    reportFilterMonth.value =
                        currentMonth;
                }

                if (reportFilterYear) {
                    reportFilterYear.value =
                        currentYear;
                }

                reportMonth =
                    currentMonth;

                reportYear =
                    currentYear;

                reportYearUserSelected =
                    false;
            } else {
                // First click: show all-time data
                if (reportFilterMonth) {
                    reportFilterMonth.value =
                        'all';
                }

                if (reportFilterYear) {
                    reportFilterYear.value =
                        '';
                }

                reportMonth =
                    'all';

                reportYear =
                    '';
            }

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
            const monthYearFilter = document.getElementById('report-month-year-filter');
            const dateRangeFilter = document.getElementById('report-date-range-filter');
            const filterModeText = document.getElementById('report-filter-mode-text');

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
            renderReportsAnalytics();
        }

        // Scroll handler for showing/hiding scroll-to-top button
        window.addEventListener('scroll', function() {
            const scrollToTopBtn = document.getElementById('scroll-to-top-btn');
            const scrollTop = window.pageYOffset || document.documentElement.scrollTop;

            // Show scroll-to-top button when scrolled down more than 300px
            if (scrollTop > 300) {
                scrollToTopBtn.classList.remove('hidden');
            } else {
                scrollToTopBtn.classList.add('hidden');
            }
        });

        // Close the profile dropdown on outside click / Escape
        document.addEventListener('click', (e) => {
            const menu = document.getElementById('profile-menu');
            const btn = document.getElementById('profile-menu-btn');
            if (menu && btn && !menu.contains(e.target) && !btn.contains(e.target)) {
                menu.classList.add('hidden');
            }
            const mobMenu = document.getElementById('mobile-menu');
            const mobBtn = document.getElementById('hamburger-btn');
            if (mobMenu && mobBtn && !mobMenu.contains(e.target) && !mobBtn.contains(e.target)) {
                mobMenu.classList.remove('open');
            }
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { closeProfileMenu(); closeMobileMenu(); }
        });

        // Toggle type UI in form
        function toggleTypeUI(type) {
            const rxBtn = document.getElementById('type-receive-label');
            const pmBtn = document.getElementById('type-payment-label');
            if (rxBtn && pmBtn) {
                const submitBtn = document.getElementById('form-submit-btn');
                if (submitBtn) {
                    submitBtn.classList.remove('lf-success-btn', 'lf-danger-btn');
                    submitBtn.classList.add(type === 'Payment' ? 'lf-danger-btn' : 'lf-success-btn');
                }
                rxBtn.className = "lf-type-btn border-2 border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 rounded-xl px-4 py-3 flex items-center justify-center gap-2 cursor-pointer font-semibold transition-all text-sm";
                pmBtn.className = "lf-type-btn border-2 border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 rounded-xl px-4 py-3 flex items-center justify-center gap-2 cursor-pointer font-semibold transition-all text-sm";
                if (type === 'Receive') {
                    rxBtn.className = "lf-type-btn is-active-receive border-2 border-emerald-500 bg-emerald-50 text-emerald-800 rounded-xl px-4 py-3 flex items-center justify-center gap-2 cursor-pointer font-semibold transition-all text-sm ";
                } else {
                    pmBtn.className = "lf-type-btn is-active-payment border-2 border-rose-500 bg-rose-50 text-rose-800 rounded-xl px-4 py-3 flex items-center justify-center gap-2 cursor-pointer font-semibold transition-all text-sm ";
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
                dot.className = "w-2 h-2 rounded-full bg-rose-500";
            } else if (status === 'offline') {
                badge.className = "cursor-pointer flex items-center space-x-1.5 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-400 border border-rose-200 dark:border-rose-800/40 px-3 py-1.5 rounded-lg text-xs font-semibold";
                dot.className = "w-2 h-2 rounded-full bg-rose-500";
            }
            text.innerText = textString;

            // Keep the mobile menu's sync row in step with the header badge.
            const mDot = document.getElementById('mobile-sync-dot');
            const mText = document.getElementById('mobile-sync-text');
            if (mDot) mDot.className = dot.className;
            if (mText) mText.innerText = textString;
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

        // Keep cloud tabs strictly one-to-one with local profiles.
        // A stale/duplicated tab link can otherwise cause two profiles to
        // read/write the same Google Sheet tab and merge their transactions.
        function hasTabConflict(profileId, tabName) {
            if (!tabName) return false;
            const key = String(tabName).trim().toLowerCase();
            return getProfiles().some(p => {
                if (p.id === profileId) return false;
                const other = loadProfileData(p.id);
                return String(other.tabName || '').trim().toLowerCase() === key;
            });
        }

        async function ensureProfileTabIsUnique(profileId) {
            const blob = loadProfileData(profileId);
            const tab = String(blob.tabName || '').trim();
            if (!tab || !hasTabConflict(profileId, tab)) return true;

            // The first profile that owns the tab keeps it. This profile gets
            // its own tab based on its profile name.
            blob.tabName = '';
            blob.sheetId = '';
            blob.sheetUrl = '';
            saveProfileData(profileId, blob);

            const provisioned = await provisionProfileTab(profileId);
            if (!provisioned) return false;

            // A concurrent/legacy link must never be accepted if it still
            // points at another profile's tab.
            const refreshed = loadProfileData(profileId);
            return !!refreshed.tabName && !hasTabConflict(profileId, refreshed.tabName);
        }

        function resolveSyncTarget() {
            // Never sync an active profile through another profile's tab.
            if (state.activeProfileId && state.tabName && hasTabConflict(state.activeProfileId, state.tabName)) {
                return null;
            }
            // 1. Profile linked to a tab in the master sheet (v3).
            if (state.tabName && getMasterUrl()) return { mode: 'master', url: getMasterUrl(), sheetId: '', tab: state.tabName };
            // 2. Legacy v2 profile with its own separate spreadsheet.
            if (state.sheetId && getMasterUrl()) return { mode: 'master', url: getMasterUrl(), sheetId: state.sheetId, tab: '' };
            // 3. Nothing yet → master mode; provision on demand.
            if (getMasterUrl()) return { mode: 'master', url: getMasterUrl(), sheetId: '', tab: '' };
            return null;
        }

        // Create (on demand) the profile's tab in the master spreadsheet
        // via the master backend, persist tabName/sheetUrl to the blob, and
        // refresh in-memory state when provisioning the active profile.
        async function provisionProfileTab(profileId) {
            const masterUrl = getMasterUrl();
            if (!masterUrl) return null;
            const profile = profileId ? getProfiles().find(p => p.id === profileId) : getActiveProfile();
            const profileName = (profile && profile.name) || 'LedgerFlow';
            try {
                const response = await fetch(`${masterUrl}?action=provision&name=${encodeURIComponent(profileName)}&uid=${getUserId()}${authQuery()}`);
                const result = await safeParseJSON(response);
                if (handleAuthFailure(result)) return null;
                if (!result || result.status !== 'success' || !result.tabName) throw new Error(result?.message || 'Tab provisioning failed.');
                const blobId = profileId || state.activeProfileId;
                const blob = loadProfileData(blobId);
                blob.tabName = result.tabName;
                blob.sheetId = '';
                blob.sheetUrl = result.url || '';
                saveProfileData(blobId, blob);
                if (!profileId) {
                    state.tabName = blob.tabName;
                    state.sheetUrl = blob.sheetUrl;
                    state.sheetId = '';
                }
                return blob.tabName;
            } catch (err) {
                console.warn('Tab provisioning failed:', err);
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
                target.tab = await provisionProfileTab();
            }
            return !!target.tab || !!target.sheetId;
        }

        // Write payload for a resolved target (adds tab or sheetId).
        function syncWriteBody(target) {
            state.reconcileEnabled = normalizeBooleanSetting(
                state.reconcileEnabled,
                true
            );
        
            const body = {
                action: "write",
                uid: getUserId(),
                data: {
                    transactions: state.transactions,
                    settings: {
                        theme: document.documentElement.classList.contains("dark")
                            ? "dark"
                            : "light",
                        reconcileDate:
                            normalizeReconcileDate(state.lastCheckedDate) || "",
                        reconcileEnabled: state.reconcileEnabled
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
            const masterUrl = getMasterUrl();
            if (!masterUrl) return { id: profile.id, name: profile.name, synced: false, reason: 'no-url' };
            const blob = loadProfileData(profile.id);

            // Repair legacy/accidental duplicate links before reading. Each
            // profile must own a different cloud tab.
            if (blob.tabName && hasTabConflict(profile.id, blob.tabName)) {
                blob.tabName = '';
                blob.sheetId = '';
                blob.sheetUrl = '';
                saveProfileData(profile.id, blob);
            }

            let tab = blob.tabName || '';
            let sheet = blob.sheetId || '';

            // No tab/sheetId yet → provision this profile's tab on demand.
            if (!tab && !sheet) {
                const provisioned = await provisionProfileTab(profile.id);
                if (!provisioned) return { id: profile.id, name: profile.name, synced: false, reason: 'provision' };
                const refreshed = loadProfileData(profile.id);
                blob.tabName = refreshed.tabName;
                blob.sheetUrl = refreshed.sheetUrl;
                tab = refreshed.tabName;
            }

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
                        settings: { theme: document.documentElement.classList.contains("dark") ? "dark" : "light", reconcileDate: normalizeReconcileDate(blob.reconcileDate) || "", reconcileEnabled: blob.reconcileEnabled !== false }
                    }
                };
                Object.assign(body, authFields());
                if (tab) body.tab = tab; else body.sheetId = sheet;
                await fetch(masterUrl, { method: 'POST', mode: 'no-cors', cache: 'no-cache', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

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
            for (const p of getProfiles()) {
                if (p.id === excludeId) continue;
                results.push(await syncProfile(p));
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
        async function adoptCloudProfiles(cloudProfiles) {
            const profiles = getProfiles();
            const blobs = new Map(profiles.map(p => [p.id, loadProfileData(p.id)]));
            const localTabs = new Set();
            const localByName = new Map();
            const localByTab = new Map();
            for (const p of profiles) {
                localByName.set(String(p.name || '').toLowerCase(), p);
                const t = blobs.get(p.id).tabName;
                if (t) { localTabs.add(t.toLowerCase()); localByTab.set(t.toLowerCase(), p); }
            }
            let added = 0;
            let linked = 0;
            const coveredOld = new Set(); // old tab names claimed by a rename adoption

            // Pass 1: a cloud tab was renamed (renamedFrom = old name). The
            // local profile still linked to that OLD tab IS this cloud
            // profile — align its name + tab and keep its data.
            for (const cp of cloudProfiles) {
                if (!cp || !cp.name || !cp.renamedFrom) continue;

                const oldKey =
                    String(
                        cp.renamedFrom
                    ).toLowerCase();

                const local =
                    localByTab.get(
                        oldKey
                    );

                if (!local) continue;

                /*
                 * Preserve archive information from the cloud when a profile
                 * is adopted after being renamed on another device.
                 */
                if (
                    Object.prototype.hasOwnProperty.call(
                        cp,
                        'archived'
                    )
                ) {
                    local.archived =
                        cp.archived ===
                        true;

                    local.archivedAt =
                        cp.archivedAt
                            ? Number(
                                cp.archivedAt
                            )
                            : null;

                    local.updatedAt =
                        Number(
                            cp.updatedAt ||
                            local.updatedAt ||
                            Date.now()
                        );
                }

                const blob =
                    blobs.get(
                        local.id
                    );

                blob.tabName =
                    cp.tab ||
                    cp.name;

                blob.sheetUrl =
                    cp.url ||
                    blob.sheetUrl ||
                    '';

                saveProfileData(
                    local.id,
                    blob
                );
                // If the ACTIVE profile was renamed on another device, refresh
                // the in-memory target too so this sync reads the NEW tab.
                if (local.id === state.activeProfileId) {
                    state.tabName = cp.tab || cp.name;
                    state.sheetUrl = cp.url || '';
                    state.sheetId = '';
                    saveState();
                }
                localTabs.delete(oldKey);
                localTabs.add((cp.tab || cp.name).toLowerCase());
                localByTab.delete(oldKey);
                localByTab.set((cp.tab || cp.name).toLowerCase(), local);
                if (String(local.name || '').toLowerCase() !== cp.name.toLowerCase() && !profileNameTaken(cp.name, local.id)) {
                    local.name = cp.name.slice(0, 40);
                }
                localByName.set(cp.name.toLowerCase(), local);
                coveredOld.add(cp.name.toLowerCase());
                linked++;
            }

            // Pass 2: name match → link a never-synced tab; otherwise ignore
            // tabs already owned or superseded by a rename; otherwise create.
            for (const cp of cloudProfiles) {
                if (!cp || !cp.name) continue;
                const lower = cp.name.toLowerCase();
                if (coveredOld.has(lower)) continue; // adopted via a rename above
                const existing = localByName.get(lower);
                if (existing) {
                    /*
                     * Google Sheets is authoritative for archive state.
                     *
                     * This prevents an archived profile from becoming active
                     * when the same profile is discovered on another device.
                     */
                    if (
                        Object.prototype.hasOwnProperty.call(
                            cp,
                            'archived'
                        )
                    ) {
                        existing.archived =
                            cp.archived ===
                            true;

                        existing.archivedAt =
                            cp.archivedAt
                                ? Number(
                                    cp.archivedAt
                                )
                                : null;

                        existing.updatedAt =
                            Number(
                                cp.updatedAt ||
                                existing.updatedAt ||
                                Date.now()
                            );
                    }


                                        const blob = blobs.get(existing.id);


                                        const cloudTab = String(cp.tab || cp.name || '').trim();


                                        const previousTab = String(blob.tabName || '').trim();


                                        const cloudTabKey = cloudTab.toLowerCase();


                                        const previousTabKey = previousTab.toLowerCase();


                    


                                        if (cloudTab && previousTabKey !== cloudTabKey) {


                                            if (previousTabKey) {


                                                localTabs.delete(previousTabKey);


                                                localByTab.delete(previousTabKey);


                                            }


                    


                                            blob.tabName = cloudTab;


                                            blob.sheetUrl = cp.url || blob.sheetUrl || '';


                                            saveProfileData(existing.id, blob);


                                            localTabs.add(cloudTabKey);


                                            localByTab.set(cloudTabKey, existing);


                                            linked++;


                    


                                            // Keep the active profile's in-memory sync target aligned


                                            // with the canonical Google Sheets tab before it is read.


                                            if (existing.id === state.activeProfileId) {


                                                state.tabName = cloudTab;


                                                state.sheetUrl = cp.url || blob.sheetUrl || '';


                                                state.sheetId = '';


                                            }


                                        }


                    

                    /*
                     * Save archive-state changes even when the tab was already
                     * linked locally.
                     */
                    saveProfiles(
                        profiles
                    );

                    continue;
                }
                if (localTabs.has((cp.tab || cp.name).toLowerCase())) continue; // a profile already owns this tab
                if (getDeletedProfiles().includes(lower)) {
                    // Ghost-protection deny-list blocks a deleted profile's
                    // resurrection — but the cloud tab may be a profile
                    // RE-CREATED on another device that is in real use. Re-adopt
                    // (and clear the mark) only if it holds real transactions;
                    // an empty ghost tab stays blocked.
                    if (!(await cloudTabHasRealData(cp))) continue;
                    clearDeletedProfile(cp.name);
                }
                const id = crypto.randomUUID();
                profiles.push({
                    id,
                    name:
                        cp.name.slice(
                            0,
                            40
                        ),

                    color:
                        Number(
                            cp.color ??
                            (
                                profiles.length +
                                added
                            ) %
                            PROFILE_COLORS.length
                        ),

                    createdAt:
                        Date.now(),

                    /*
                     * Preserve archive state when a profile is first
                     * discovered on another device.
                     */
                    archived:
                        cp.archived ===
                        true,

                    archivedAt:
                        cp.archivedAt
                            ? Number(
                                cp.archivedAt
                            )
                            : null,

                    updatedAt:
                        Number(
                            cp.updatedAt ||
                            Date.now()
                        )
                });
                saveProfileData(
                    id,
                    {
                        transactions: [],
                        reconcileDate: '',
                        reconcileEnabled: null,
                        sheetId: '',
                        sheetUrl: cp.url || '',
                        tabName: cp.tab || cp.name,
                        autoSync: true,
                        lastSyncTime: null,
                        lastSyncTimestamp: 0
                    }
                );
                localTabs.add((cp.tab || cp.name).toLowerCase());
                localByTab.set((cp.tab || cp.name).toLowerCase(), profiles[profiles.length - 1]);
                localByName.set(lower, profiles[profiles.length - 1]);
                added++;
            }
            if (added || linked) {
                saveProfiles(profiles);
                renderProfileManager();
                renderProfileSwitcher();
            }
            return added;
        }

        // Discover cloud profiles, adopt any new ones, then sweep every profile
        // (the newly adopted ones included) so their data is pulled in.
        async function syncAllProfilesWithDiscovery(excludeId) {
            const cloudProfiles = await discoverCloudProfiles();
            if (cloudProfiles.length) await adoptCloudProfiles(cloudProfiles);
            return syncRemainingProfiles(excludeId);
        }

        // Startup Sync
        async function startupSync() {
            updateStatus('syncing', 'Syncing...');
            const darkMode = localStorage.getItem('accounting_dark_mode') === 'true';
            document.documentElement.classList.toggle('dark', darkMode);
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
            // Claim legacy tabs into this device's uid namespace first, then
            // adopt profiles created/renamed on other devices before reading,
            // then re-resolve in case the active profile's tab was renamed here.
            await ensureUserWorkspace();
            await discoverAndAdopt();

            // Repair any duplicate profile-to-tab links before the active
            // profile is read. This is what prevents one profile's records
            // from being pulled into another profile.
            if (state.activeProfileId) {
                const activeBlob = loadProfileData(state.activeProfileId);
                if (activeBlob.tabName && hasTabConflict(state.activeProfileId, activeBlob.tabName)) {
                    activeBlob.tabName = '';
                    activeBlob.sheetId = '';
                    activeBlob.sheetUrl = '';
                    saveProfileData(state.activeProfileId, activeBlob);
                    loadActiveProfileIntoState();
                }
                await ensureProfileTabIsUnique(state.activeProfileId);
                loadActiveProfileIntoState();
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
                if (
                    cloudSettings.reconcileEnabled !== undefined &&
                    cloudSettings.reconcileEnabled !== ''
                ) {
                    state.reconcileEnabled = normalizeBooleanSetting(
                        cloudSettings.reconcileEnabled,
                        true
                    );
                }
                saveState();

                if (cloudSettings.theme === "dark") { document.documentElement.classList.add('dark'); localStorage.setItem('accounting_dark_mode', 'true'); }
                else if (cloudSettings.theme === "light") { document.documentElement.classList.remove('dark'); localStorage.setItem('accounting_dark_mode', 'false'); }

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
            const target = resolveSyncTarget();
            if (!target) return;
            if (!await ensureProvisioned(target)) return;
            state.syncPending = true;
            updateStatus('syncing', 'Syncing...');
            updateDiagnosticsDisplay();
            try {
                await fetch(target.url, {
                    method: 'POST', mode: 'no-cors', cache: 'no-cache',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(syncWriteBody(target))
                });
                state.lastSyncTime = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ', Today';
                saveState();
                state.syncPending = false;
                updateStatus('connected', 'Cloud Connected');
            } catch (err) { state.syncPending = false; updateStatus('offline', 'Offline'); }
            renderApp();
        }

        function scheduleUpload() {
            if (uploadTimer) clearTimeout(uploadTimer);
            uploadTimer = setTimeout(() => autoUpload(), 2000);
        }

        // Manual Sync
        async function triggerImmediateSync() {
            const target = resolveSyncTarget();
            if (!target) { showModal('error', 'Sync Failed', 'No cloud sync configured. Paste the Master URL into Settings once — every profile then gets its own tab in the master sheet automatically.'); return; }
            await ensureUserWorkspace();
            await discoverAndAdopt();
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

                if (result.data && result.data.settings && result.data.settings.reconcileDate) {
                    state.lastCheckedDate = normalizeReconcileDate(result.data.settings.reconcileDate);
                }
                if (
                    result.data &&
                    result.data.settings &&
                    result.data.settings.reconcileEnabled !== undefined &&
                    result.data.settings.reconcileEnabled !== ''
                ) {
                    state.reconcileEnabled = normalizeBooleanSetting(
                        result.data.settings.reconcileEnabled,
                        true
                    );
                }
                saveState();

                state.transactions = mergeWithCloud(state.transactions, cloudList);
                state.lastSyncTimestamp = Date.now();
                saveState();

                await fetch(target2.url, {
                    method: 'POST', mode: 'no-cors', cache: 'no-cache',
                    headers: { 'Content-Type': 'application/json' },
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
                const balanceCardTitle = document.getElementById("balance-card-title");
                if (balanceCardTitle) balanceCardTitle.innerText = "Net Balance (All Time)";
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
                const balanceCardTitle = document.getElementById("balance-card-title");
                if (balanceCardTitle) balanceCardTitle.innerText = `Net Balance (${monthName} ${targetYear})`;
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
                        row.className = (isSelected ? "bg-amber-50/60 dark:bg-amber-950/20 " : "") + "lf-row lf-tx-row hover:bg-slate-50/70 dark:hover:bg-slate-700/50 border-b border-slate-100 dark:border-slate-700 transition-colors duration-150";
                        row.dataset.txId = String(tx.id);
                        row.setAttribute('aria-expanded', 'false');
                        row.addEventListener('click', (event) => {
                            if (event.target.closest('button, input, select, textarea, a, label')) return;
                            openMobileTransactionDetails(tx.id);
                        });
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

                        row.innerHTML = `
                            <td class="lf-tbl-check py-3 px-3 sm:py-4 sm:px-6">
                                <input type="checkbox" class="row-check w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 border-slate-300 dark:bg-slate-900 dark:border-slate-600" data-id="${tx.id}" onclick="event.stopPropagation()" onchange="toggleTxSelect('${tx.id}', this.checked)" ${isSelected ? 'checked' : ''}>
                            </td>
                            <td class="py-3 px-3 sm:py-4 sm:px-6 text-slate-500 dark:text-slate-400 text-xs sm:text-sm whitespace-nowrap">${formattedDate}</td>
                            ${state.reconcileEnabled !== false ? `<td class="lf-tbl-status py-3 px-3 sm:py-4 sm:px-6 whitespace-nowrap">${auditBadge}</td>` : ''}
                            <td class="lf-tbl-type py-3 px-3 sm:py-4 sm:px-6">
                                <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold ${isIncome ? 'bg-emerald-100/70 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-400' : 'bg-rose-100/70 dark:bg-rose-950/60 text-rose-800 dark:text-rose-400'}">
                                    ${isIncome ? 'In' : 'Out'}
                                </span>
                            </td>
                            <td data-sort="description" class="py-3 px-3 sm:py-4 sm:px-6 text-xs sm:text-sm">
                                <div class="font-semibold text-slate-800 dark:text-slate-200 leading-snug text-center" title="${escapeHTML(tx.description)}">${escapeHTML(tx.description)}</div>
                            </td>
                            <td class="lf-tbl-amount py-3 px-3 sm:py-4 sm:px-4 text-center text-xs sm:text-sm ${amountClass} whitespace-nowrap">
                                <span class="lf-tbl-shift-left">${prefix}${formatCurrency(tx.amount)}</span>
                            </td>
                            <td class="lf-tbl-action py-3 px-3 sm:py-4 sm:px-4 text-center whitespace-nowrap">
                                <span class="lf-tbl-shift-left">
                                <button onclick="event.stopPropagation(); editTransaction('${tx.id}')" class="lf-icon-btn text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 p-1.5 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950/50 transition-colors inline-flex items-center mr-1" title="Edit record">
                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="w-4 h-4"><path stroke-linecap="round" stroke-linejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10" /></svg>
                                </button>
                                <button onclick="event.stopPropagation(); deleteTransaction('${tx.id}')" class="lf-icon-btn text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors inline-flex items-center" title="Delete record">
                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="w-4 h-4"><path stroke-linecap="round" stroke-linejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" /></svg>
                                </button>
                            </td>
                        `;
                        // Direct handlers on the row and every transaction cell.
                        // This intentionally does not depend on event delegation.
                        const openDetails = (event) => {
                            if (event && event.target && event.target.closest &&
                                event.target.closest('button, input, select, textarea, a, label')) return;
                            window.openMobileTransactionDetails(tx.id);
                        };
                        row.onclick = openDetails;
                        row.onpointerup = openDetails;
                        row.querySelectorAll('td').forEach(cell => {
                            cell.style.pointerEvents = 'auto';
                            cell.onclick = openDetails;
                            cell.onpointerup = openDetails;
                        });
                        tbody.appendChild(row);
                    });
                }
            }
            updateDiagnosticsDisplay();
            updateSortIndicators();
            applyDateValueOverlays();
            // Keep the per-profile balances in the switcher fresh after every
            // render (add/edit/delete/import/undo/sync all funnel through here).
            renderProfileSwitcher();
            // Recalculate description column width now that table is laid out
            if (typeof resizeTableDescCol === 'function') resizeTableDescCol();
        }

        // Mobile transaction details popup.
        // The compact table remains closed; tapping a transaction opens a
        // dedicated detail card containing every available transaction field.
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
                modal.innerHTML = '<div class="lf-mobile-detail-sheet" onclick="event.stopPropagation()"><div id="mobile-tx-details-content"></div></div>';
                document.body.appendChild(modal);
                content = modal.querySelector('#mobile-tx-details-content');
            }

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

            const dateText = tx.date
                ? new Date(tx.date + 'T00:00:00').toLocaleDateString('en-IN', {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric'
                })
                : '—';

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
                    ${prefix}₹${amount}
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
        }

        window.closeMobileTransactionDetails = function closeMobileTransactionDetails() {
            const modal = document.getElementById('mobile-tx-details-modal');
            if (!modal) return;

            modal.classList.add('hidden');
            modal.setAttribute('aria-hidden', 'true');
            document.body.classList.remove('lf-mobile-modal-open');
        }

        // Fallback transaction-row click delegation.
        // Keeps transaction details clickable after every table re-render.
        document.addEventListener('click', function handleTransactionRowClick(event) {
            if (window.innerWidth <= 767 || window.innerWidth >= 768) {
                if (event.target.closest('button, input, select, textarea, a, label')) return;
                const row = event.target.closest('.lf-tx-row[data-tx-id]');
                if (!row) return;
                if (event.target.closest('#mobile-tx-details-modal')) return;
                openMobileTransactionDetails(row.dataset.txId);
            }
        });

        // Capture-phase fallback: transaction rows remain clickable even if
        // another table handler stops propagation.
        document.addEventListener('pointerup', function (event) {
            const row = event.target.closest('.lf-tx-row[data-tx-id]');
            if (!row) return;
            if (event.target.closest('button, input, select, textarea, a, label')) return;
            if (event.target.closest('#mobile-tx-details-modal')) return;
            openMobileTransactionDetails(row.dataset.txId);
        }, true);

        // Edit Transaction
        function editTransaction(id) {
            const tx = state.transactions.find(t => t.id === id);
            if (!tx) return;
            editingId = id;
            const txDateInput = document.getElementById('tx-date');
            if (txDateInput) txDateInput.value = tx.date;
            const typeRadio = document.querySelector(`input[name="tx-type"][value="${tx.type}"]`);
            if (typeRadio) { typeRadio.checked = true; toggleTypeUI(tx.type); }
            const txDescInput = document.getElementById('tx-description');
            const txAmountInput = document.getElementById('tx-amount');
            if (txDescInput) txDescInput.value = tx.description;
            if (txAmountInput) txAmountInput.value = tx.amount;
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

        // Reports & Analytics — uses independent report filters
        function renderReportsAnalytics() {
            const data = getFilteredReportTransactions();
            renderReportKpis(data);
            destroyReportCharts();

            // Income vs Payments Ratio
            const totalIncome = data.filter(t => t.type === 'Receive').reduce((sum, t) => sum + Number(t.amount || 0), 0);
            const totalPayments = data.filter(t => t.type !== 'Receive').reduce((sum, t) => sum + Number(t.amount || 0), 0);
            const incomeCount = data.filter(t => t.type === 'Receive').length;
            const paymentCount = data.length - incomeCount;
            const avgIncome = incomeCount ? totalIncome / incomeCount : 0;
            const avgExpense = paymentCount ? totalPayments / paymentCount : 0;
            const burnRate = totalIncome > 0 ? (totalPayments / totalIncome) * 100 : (totalPayments > 0 ? 100 : 0);
            const savingsMargin = totalIncome > 0 ? ((totalIncome - totalPayments) / totalIncome) * 100 : 0;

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
                            datasets: [{ data: [totalIncome, totalPayments], backgroundColor: ['#10b981', '#f43f5e'], borderWidth: 2, borderColor: document.documentElement.classList.contains('dark') ? '#1e293b' : '#ffffff' }]
                        },
                        options: { responsive: true, maintainAspectRatio: false, cutout: '58%', animation: { duration: 2200, easing: 'easeOutQuart', animateRotate: true, animateScale: true }, plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { label(context) { return `${context.label}: ${formatCurrency(Number(context.raw || 0))}`; } } } } }
                    });
                }
            }

            // Cash Flow Performance Indicators
            const animate = (element, target, formatter, duration = 1600) => {
                if (!element) return;
                const token = (element.__lfMetricAnimationToken || 0) + 1;
                element.__lfMetricAnimationToken = token;
                const end = Number.isFinite(Number(target)) ? Number(target) : 0;
                const start = performance.now();
                const ease = value => 1 - Math.pow(1 - value, 3);
                const frame = now => {
                    if (element.__lfMetricAnimationToken !== token) return;
                    const progress = Math.min(1, (now - start) / duration);
                    element.textContent = formatter(end * ease(progress));
                    if (progress < 1) requestAnimationFrame(frame);
                };
                element.textContent = formatter(0);
                requestAnimationFrame(frame);
            };
            const avgIncomeText = document.getElementById('avg-income-text');
            const avgExpenseText = document.getElementById('avg-expense-text');
            const burnRateText = document.getElementById('burn-rate-text');
            const savingsText = document.getElementById('savings-multiplier-text');
            animate(avgIncomeText, avgIncome, value => formatCurrency(value));
            animate(avgExpenseText, avgExpense, value => formatCurrency(value));
            if (burnRateText) {
                burnRateText.className = `text-lg font-bold mt-1 block ${burnRate <= 80 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500 dark:text-rose-400'}`;
                animate(burnRateText, burnRate, value => `${value.toFixed(1)}%`);
            }
            if (savingsText) {
                savingsText.className = `text-lg font-bold mt-1 block ${savingsMargin >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500 dark:text-rose-400'}`;
                animate(savingsText, savingsMargin, value => `${value.toFixed(1)}%`);
            }

            // LedgerFlow Intelligent Audit Insights
            const insightsGrid = document.getElementById('insights-grid');
            if (insightsGrid) {
                insightsGrid.innerHTML = '';
                const expenses = data.filter(t => t.type !== 'Receive');
                const largestExpense = expenses.reduce((max, tx) => Number(tx.amount || 0) > Number(max?.amount || 0) ? tx : max, null);
                const categories = new Map();
                expenses.forEach(tx => { const key = reportCategory(tx); categories.set(key, (categories.get(key) || 0) + Number(tx.amount || 0)); });
                const topCategory = [...categories.entries()].sort((a, b) => b[1] - a[1])[0];
                const duplicateMap = new Map();
                data.forEach(tx => {
                    const key = `${String(tx.date || '')}|${String(tx.description || '').trim().toLowerCase()}|${Number(tx.amount || 0)}`;
                    duplicateMap.set(key, (duplicateMap.get(key) || 0) + 1);
                });
                const duplicateCount = [...duplicateMap.values()].reduce((sum, count) => sum + Math.max(0, count - 1), 0);
                const pendingAudit = state.transactions.filter(tx => !state.lastCheckedDate || tx.date > state.lastCheckedDate).length;
                const cards = [
                    {
                        label: 'Cash Flow Health',
                        value: data.length ? (savingsMargin >= 20 ? 'Strong' : savingsMargin >= 0 ? 'Watch' : 'At Risk') : 'No Data',
                        text: data.length ? `Savings margin is ${savingsMargin.toFixed(1)}%. ${savingsMargin >= 20 ? 'Income is comfortably ahead of payments.' : savingsMargin >= 0 ? 'Payments are consuming a significant share of income.' : 'Payments exceed recorded income in this period.'}` : 'Add transactions or change the report filters to generate an assessment.'
                    },
                    {
                        label: 'Spending Concentration',
                        value: topCategory ? `${topCategory[0]} · ${formatCurrency(topCategory[1])}` : 'No Expenses',
                        text: topCategory && totalPayments ? `${((topCategory[1] / totalPayments) * 100).toFixed(1)}% of payments are concentrated in this category.` : 'No payment categories are available for the selected period.'
                    },
                    {
                        label: 'Audit Alerts',
                        value: duplicateCount || pendingAudit ? `${duplicateCount} possible duplicates · ${pendingAudit} pending` : 'All Clear',
                        text: duplicateCount ? 'Review repeated date, description and amount combinations before reconciliation.' : pendingAudit ? 'Some ledger entries are newer than the last checked date and may need reconciliation.' : 'No duplicate-pattern or outstanding reconciliation alerts were detected.'
                    }
                ];
                cards.forEach(card => {
                    const el = document.createElement('div');
                    el.className = 'p-4 rounded-xl border border-slate-100 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/30';
                    el.innerHTML = `<div class="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">${escapeHTML(card.label)}</div><div class="text-lg font-bold text-slate-800 dark:text-slate-100 truncate" title="${escapeHTML(card.value)}">${escapeHTML(card.value)}</div><p class="text-[11px] text-slate-500 mt-2 leading-relaxed">${escapeHTML(card.text)}</p>`;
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
                    tx.date = dateValue; tx.type = typeValue; tx.description = descValue; tx.amount = amountValue; tx.timestamp = Date.now();
                }
                editingId = null;
                const formTitle = document.getElementById('form-title');
                const formSubmitBtn = document.getElementById('form-submit-btn');
                if (formTitle) formTitle.innerText = "Add Transaction";
                if (formSubmitBtn) {
                    formSubmitBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor" class="w-5 h-5"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg> Add Transaction`;
                }
            } else {
                const newTx = { id: crypto.randomUUID(), date: dateValue, description: descValue, type: typeValue, amount: amountValue, timestamp: Date.now() };
                state.transactions.push(newTx);
            }

            saveState();
            document.getElementById('tx-description').value = '';
            document.getElementById('tx-amount').value = '';

            if (state.autoSync && resolveSyncTarget()) { renderApp(); scheduleUpload(); } else { renderApp(); }
            showModal('success', 'Transaction Saved', 'Your transaction record has been successfully saved.');
        }

        // Move the transaction form's date field by ±1 day without opening
        // the calendar picker. Falls back to today if the field is empty, and
        // never advances past the current date (no future-dated transactions).
        function nudgeDate(offset) {
            const input = document.getElementById('tx-date');
            if (!input) return;
            const base = input.value ? new Date(input.value + 'T00:00:00') : new Date();
            if (isNaN(base)) return;
            base.setDate(base.getDate() + offset);
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            if (base.getTime() > today.getTime()) base = today;
            input.value = toDateStr(base);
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

        function pushUndo(label) {
            undoStack.push({ label, snap: snapshotForUndo() });
            if (undoStack.length > 12) undoStack.shift();
            showUndoToast(label);
        }

        function undoLast() {
            const entry = undoStack.pop();
            if (!entry) return false;
            state.transactions = entry.snap.transactions;
            state.selectedTx = entry.snap.selectedTx;
            saveState();
            renderApp();
            if (state.autoSync && resolveSyncTarget()) scheduleUpload();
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

        // ==========================================================
        // FEATURE 10: RECENTLY DELETED — 30-day recovery area
        // ==========================================================
        const RECENTLY_DELETED_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
        const RECENTLY_DELETED_KEY = 'lf_recently_deleted';

        function getRecentlyDeleted() {
            try {
                const raw = JSON.parse(localStorage.getItem(RECENTLY_DELETED_KEY) || '[]');
                const now = Date.now();
                // Prune expired entries on read
                const active = raw.filter(item => now - (item.deletedAt || 0) < RECENTLY_DELETED_TTL_MS);
                if (active.length !== raw.length) {
                    localStorage.setItem(RECENTLY_DELETED_KEY, JSON.stringify(active));
                }
                return active;
            } catch (_) { return []; }
        }

        function saveRecentlyDeleted(items) {
            try {
                localStorage.setItem(RECENTLY_DELETED_KEY, JSON.stringify(items));
            } catch (_) {}
        }

        function addToRecentlyDeleted(item) {
            const list = getRecentlyDeleted();
            const entry = {
                ...item,
                deletedAt: Date.now()
            };
            list.push(entry);
            // Keep only the 50 most recent entries
            if (list.length > 50) list.splice(0, list.length - 50);
            saveRecentlyDeleted(list);
            renderRecentlyDeletedSection();
        }

        function restoreRecentlyDeleted(id) {
            const list = getRecentlyDeleted();
            const index = list.findIndex(item => item.id === id);
            if (index < 0) return false;
            const item = list[index];
            list.splice(index, 1);
            saveRecentlyDeleted(list);

            if (item.type === 'transaction') {
                pushUndo('Restored deleted transaction');
                state.transactions.push({
                    id: item.id || crypto.randomUUID(),
                    date: item.date,
                    type: item.txType || 'Payment',
                    description: item.description,
                    amount: item.amount,
                    timestamp: Date.now()
                });
                saveState();
                if (state.autoSync && resolveSyncTarget()) { renderApp(); scheduleUpload(); } else { renderApp(); }
                showModal('success', 'Transaction Restored', 'The transaction has been restored to your current ledger.');
            } else if (item.type === 'profile') {
                const profiles = getProfiles();
                const existing = profiles.find(p => p.id === item.id || p.name.toLowerCase() === item.name.toLowerCase());
                const restoredId = existing ? crypto.randomUUID() : item.id;
                const profileObj = {
                    id: restoredId,
                    name: (item.name || 'Restored Profile').slice(0, 40),
                    color: typeof item.color === 'number' ? item.color : 0,
                    createdAt: Date.now()
                };
                saveProfileData(restoredId, {
                    transactions: Array.isArray(item.transactions) ? item.transactions : [],
                    reconcileDate: item.reconcileDate || '',
                    reconcileEnabled: normalizeBooleanSetting(item.reconcileEnabled, true),
                    sheetId: '',
                    sheetUrl: '',
                    tabName: '',
                    autoSync: true,
                    lastSyncTime: null,
                    lastSyncTimestamp: 0
                });
                profiles.push(profileObj);
                saveProfiles(profiles);
                clearDeletedProfile(profileObj.name);
                renderProfileManager();
                renderProfileSwitcher();
                showModal('success', 'Profile Restored', `"${profileObj.name}" was successfully restored from Recently Deleted.`);
            }

            renderRecentlyDeletedSection();
            return true;
        }

        function permanentlyDeleteRecentlyDeleted(id, label) {
            showModal('confirm', 'Permanently Delete', `Permanently delete "${label || 'item'}"? This cannot be undone.`, 'Delete Forever', () => {
                const list = getRecentlyDeleted();
                const index = list.findIndex(item => item.id === id);
                if (index < 0) return;
                list.splice(index, 1);
                saveRecentlyDeleted(list);
                renderRecentlyDeletedSection();
                showModal('success', 'Deleted Permanently', 'The item was permanently removed.');
            });
        }

        function clearExpiredRecentlyDeleted() {
            const list = getRecentlyDeleted();
            const now = Date.now();
            const active = list.filter(item => now - (item.deletedAt || 0) < RECENTLY_DELETED_TTL_MS);
            saveRecentlyDeleted(active);
            renderRecentlyDeletedSection();
        }

        function renderRecentlyDeletedSection() {
            const section = document.getElementById('recently-deleted-section');
            const list = document.getElementById('recently-deleted-list');
            if (!section || !list) return;

            const items = getRecentlyDeleted();
            if (!items.length) {
                section.classList.add('hidden');
                list.innerHTML = '';
                return;
            }

            section.classList.remove('hidden');

            const formatDate = (dateStr) => {
                if (!dateStr) return '—';
                const d = new Date(dateStr + 'T00:00:00');
                return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
            };

            const formatMoney = (amount) => {
                return '₹' + Number(amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            };

            const daysLeft = (deletedAt) => {
                const remaining = RECENTLY_DELETED_TTL_MS - (Date.now() - deletedAt);
                return Math.max(0, Math.ceil(remaining / (24 * 60 * 60 * 1000)));
            };

            list.innerHTML = items.map(item => {
                const isTx = item.type === 'transaction';
                const label = isTx
                    ? `${item.type === 'Receive' ? 'Income' : 'Expense'} · ${formatDate(item.date)} · ${formatMoney(item.amount)} · ${escapeHTML(item.description || '')}`
                    : `Profile · ${escapeHTML(item.name || '')}`;

                const meta = item.kind === 'profile'
                    ? `${(item.transactionCount || 0)} transaction(s)`
                    : `${item.transactionCount || 0} transaction(s)`;

                return `<div class="flex items-center justify-between gap-3 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-800">
                    <div class="min-w-0">
                        <div class="text-sm font-semibold text-slate-900 dark:text-white truncate">${label}</div>
                        <div class="text-xs text-slate-500 dark:text-slate-400">${meta} · ${daysLeft(item.deletedAt)} day(s) left</div>
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                        <button onclick="restoreRecentlyDeleted('${item.id}')" class="text-xs font-bold px-3 py-1.5 rounded-lg bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-200 dark:hover:bg-emerald-900/60 transition-colors">Restore</button>
                        <button onclick="permanentlyDeleteRecentlyDeleted('${item.id}', '${escapeHTML(item.description || item.name || '')}')" class="text-xs font-bold px-3 py-1.5 rounded-lg bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 hover:bg-rose-200 dark:hover:bg-rose-900/60 transition-colors">Delete</button>
                    </div>
                </div>`;
            }).join('');
        }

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
            const preservedScrollX = window.scrollX;
            const preservedScrollY = window.scrollY;
            renderApp();
            requestAnimationFrame(() => {
                window.scrollTo({ left: preservedScrollX, top: preservedScrollY, behavior: 'auto' });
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
            state.selectedTx = [];
            renderApp();
        }

        function deleteSelectedTx() {
            if (!state.selectedTx.length) return;
            const count = state.selectedTx.length;
            showModal('confirm', 'Delete Selected', 'Delete ' + count + ' selected transaction' + (count === 1 ? '' : 's') + '?', 'Yes, Delete', () => {
                pushUndo(count + ' transaction' + (count === 1 ? '' : 's') + ' deleted');
                const deletedTxs = state.transactions.filter(tx => state.selectedTx.includes(tx.id));
                state.transactions = state.transactions.filter(tx => !state.selectedTx.includes(tx.id));
                state.selectedTx = [];
                // Feature 10: Move to recently deleted for 30-day recovery
                deletedTxs.forEach(tx => addToRecentlyDeleted({
                    id: tx.id,
                    type: 'transaction',
                    kind: 'transaction',
                    date: tx.date,
                    txType: tx.type,
                    description: tx.description,
                    amount: tx.amount,
                    transactionCount: 1
                }));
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
                pushUndo('Transaction deleted');
                const deletedTx = state.transactions.find(tx => tx.id === id);
                state.transactions = state.transactions.filter(tx => tx.id !== id);
                // Feature 10: Move to recently deleted for 30-day recovery
                if (deletedTx) {
                    addToRecentlyDeleted({
                        id: deletedTx.id,
                        type: 'transaction',
                        kind: 'transaction',
                        date: deletedTx.date,
                        txType: deletedTx.type,
                        description: deletedTx.description,
                        amount: deletedTx.amount,
                        transactionCount: 1
                    });
                }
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
        
            state.reconcileEnabled = !currentValue;
        
            if (!state.reconcileEnabled) {
                state.showUncheckedOnly = false;
        
                if (currentSort.key === 'status') {
                    currentSort = {
                        key: 'date',
                        dir: 'desc'
                    };
                }
            }
        
            saveState();
            updateReconcileUI();
            renderApp();
        
            if (state.autoSync && resolveSyncTarget()) {
                scheduleUpload();
            }
        }

        // Update reconcile date
        function updateReconcileDate(dateStr) {
            state.lastCheckedDate = dateStr;
            saveState();

            // Force update the input immediately
            const reconcileInput = document.getElementById("reconcile-date");
            if (reconcileInput) {
                reconcileInput.value = dateStr;
                reconcileInput.setAttribute('value', dateStr);
            }

            if (state.autoSync && resolveSyncTarget()) { renderApp(); scheduleUpload(); } else { renderApp(); }
        }

        // Save sync settings
        function saveSyncSettings() {
            const masterUrlInput = document.getElementById('master-url-input');
            if (masterUrlInput) setMasterUrl(masterUrlInput.value.trim());
            saveState();
            showModal('success', 'Sync Settings Saved', 'Your connection settings have been saved.');
            startupSync();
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
            if (getMasterUrl() && oldUid && oldUid !== acc.uid) {
                try {
                    await fetch(`${getMasterUrl()}?action=claim&uid=${acc.uid}&from=${oldUid}${authQuery()}`);
                } catch (err) { console.warn('Account tab adoption failed:', err); }
            }
            populateAccountUI();
            showModal('success', 'Signed In', 'You are signed in as ' + acc.email + '. All your profiles now sync automatically across every device signed in to this account.');
            startupSync();
        }

        function logOut() {
            const acc = getAccount();
            if (acc && getMasterUrl()) {
                try { fetch(`${getMasterUrl()}?action=logout&email=${encodeURIComponent(acc.email)}&token=${encodeURIComponent(acc.token)}`); } catch (err) {}
            }
            saveAccount(null);
            // Fresh anonymous namespace so this shared device starts clean.
            localStorage.removeItem('lf_uid');
            populateAccountUI();
            showModal('success', 'Signed Out', 'This device is now using a private anonymous workspace. Sign in again to reconnect your profiles.');
            startupSync();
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
            if (!select) return;

            const profiles = typeof getProfiles === "function" ? getProfiles() : [];
            const active = profiles.filter(profile => profile && profile.archived !== true);
            const archived = profiles.filter(profile => profile && profile.archived === true);
            const previousValue = select.value;
            const preferredId = profiles.some(profile => profile.id === previousValue)
                ? previousValue
                : (profiles.some(profile => profile.id === state.activeProfileId)
                    ? state.activeProfileId
                    : (active[0]?.id || archived[0]?.id || ""));

            select.replaceChildren();
            const addGroup = (label, entries) => {
                if (!entries.length) return;
                const group = document.createElement("optgroup");
                group.label = `${label} (${entries.length})`;
                entries.forEach(profile => {
                    const option = document.createElement("option");
                    option.value = String(profile.id);
                    const name = String(profile.name || "Unnamed profile");
                    option.textContent = profile.id === state.activeProfileId && profile.archived !== true
                        ? `${name} · Current`
                        : (profile.archived === true ? `${name} · Archived` : name);
                    group.appendChild(option);
                });
                select.appendChild(group);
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
            } else {
                select.value = preferredId;
            }
        }

        function openExportModal() {
            const modal = document.getElementById("export-modal");
            if (!modal) return;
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

        // Native Android WebView export bridge. Browser downloads use the normal Blob path.
        function getLedgerFlowExportPlugin() {
            return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LedgerFlowExport
                ? window.Capacitor.Plugins.LedgerFlowExport
                : null;
        }

        function blobToBase64(blob) {
            return new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onerror = () => reject(reader.error || new Error('Unable to prepare export file.'));
                reader.onload = () => {
                    const value = String(reader.result || '');
                    resolve(value.substring(value.indexOf(',') + 1));
                };
                reader.readAsDataURL(blob);
            });
        }

        async function saveExportBlob(blob, filename, mimeType) {
            const nativeExport = getLedgerFlowExportPlugin();
            if (nativeExport) {
                const data = await blobToBase64(blob);
                return nativeExport.saveBase64({ filename, mimeType, data });
            }
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            return null;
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
                .catch(error => showModal("error", "Export Failed", error && error.message ? error.message : "Unable to save the CSV file."));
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
                pushUndo('CSV import (' + added.length + ' transaction' + (added.length === 1 ? '' : 's') + ')');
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
            <tr><th>Date</th><th>Type</th><th>Description</th><th style="text-align:right">Amount</th></tr>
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
        <div class="lf-mobile-detail-sheet"
             onclick="event.stopPropagation()">
            <div id="mobile-tx-details-content"></div>
        </div>
    </div>
</body>
</html>`;

            const nativeExport = getLedgerFlowExportPlugin();
            if (nativeExport) {
                nativeExport.printHtml({ html: reportHTML, title: "LedgerFlow Financial Report" })
                    .catch(error => showModal("error", "Export Failed", error && error.message ? error.message : "Unable to open the Android PDF export dialog."));
                return;
            }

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

        function renderProfileManager() {
            refreshSingleProfileBackupOptions();
            const list = document.getElementById('profile-manager-list');
            const empty = document.getElementById('profile-manager-empty');
            if (!list) return;
            list.innerHTML = '';
            const profiles = getProfiles();
            if (empty) empty.classList.toggle('hidden', profiles.length > 0);

            profiles.forEach(p => {
                const data = loadProfileData(p.id);
                const isActive = p.id === state.activeProfileId;
                const txCount = Array.isArray(data.transactions) ? data.transactions.length : 0;

                const row = document.createElement('div');
                row.className = "flex flex-col sm:flex-row sm:items-center gap-3 p-3 rounded-xl border transition-colors " +
                    (isActive
                        ? "border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/20"
                        : "border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/30");

                const left = document.createElement('div');
                left.className = "flex items-center gap-3 min-w-0 flex-1";

                const avatar = document.createElement('span');
                avatar.className = "w-9 h-9 rounded-xl text-white flex items-center justify-center text-sm font-bold flex-shrink-0";
                avatar.style.background = PROFILE_COLORS[p.color % PROFILE_COLORS.length];
                avatar.textContent = (p.name || '?').charAt(0).toUpperCase();

                const meta = document.createElement('div');
                meta.className = "min-w-0";
                const nameRow = document.createElement('div');
                nameRow.className = "flex items-center gap-2 flex-wrap";
                const nameSpan = document.createElement('span');
                nameSpan.className = "text-sm font-bold text-slate-800 dark:text-slate-100 truncate";
                nameSpan.textContent = p.name;
                nameRow.appendChild(nameSpan);
                if (isActive) {
                    const activeBadge = document.createElement('span');
                    activeBadge.className = "text-[10px] font-bold text-white bg-emerald-600 px-2 py-0.5 rounded-full";
                    activeBadge.textContent = "Active";
                    nameRow.appendChild(activeBadge);
                }
                const sub = document.createElement('div');
                sub.className = "text-[11px] text-slate-400 font-medium mt-0.5";
                const syncLabel = data.tabName ? 'Auto tab ready' : (data.sheetId ? 'Legacy sheet linked' : 'No cloud sync');
                sub.textContent = txCount + (txCount === 1 ? ' transaction' : ' transactions') + ' · ' + syncLabel;
                const syncStatus = document.createElement('div');
                syncStatus.className = "text-[11px] font-medium mt-0.5 " + (data.lastSyncTime ? "text-slate-500 dark:text-slate-400" : "text-amber-500 dark:text-amber-400");
                syncStatus.textContent = data.lastSyncTime ? 'Last synced ' + data.lastSyncTime : 'Never synced';
                meta.appendChild(nameRow);
                meta.appendChild(sub);
                meta.appendChild(syncStatus);
                if (data.sheetUrl) {
                    const sheetLink = document.createElement('a');
                    sheetLink.href = data.sheetUrl;
                    sheetLink.target = '_blank';
                    sheetLink.rel = 'noopener noreferrer';
                    sheetLink.className = "text-[11px] font-bold text-sky-600 dark:text-sky-400 hover:text-sky-500 inline-flex items-center gap-1 mt-0.5";
                    sheetLink.textContent = 'Open sheet ↗';
                    meta.appendChild(sheetLink);
                }

                left.appendChild(avatar);
                left.appendChild(meta);
                row.appendChild(left);

                const actions = document.createElement('div');
                actions.className = "flex items-center gap-1.5 flex-wrap";
                if (!isActive) {
                    actions.appendChild(makeProfileActionBtn('Switch', 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40', () => switchProfile(p.id)));
                }
                actions.appendChild(makeProfileActionBtn('Rename', 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700', () => renameProfile(p)));
                actions.appendChild(makeProfileActionBtn('Duplicate', 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700', () => duplicateProfile(p)));
                actions.appendChild(makeProfileActionBtn('Delete', 'text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40', () => deleteProfile(p)));
                row.appendChild(actions);

                list.appendChild(row);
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
                createdAt: Date.now()
            };
            saveProfileData(
                    newProfile.id,
                    {
                        transactions: [],
                        reconcileDate: '',
                        reconcileEnabled: true,
                        sheetId: '',
                        sheetUrl: '',
                        tabName: '',
                        autoSync: true,
                        lastSyncTime: null,
                        lastSyncTimestamp: 0
                    }
                );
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

        async function renameProfile(profile) {
            const newName = (window.prompt('Rename profile "' + profile.name + '":', profile.name) || '').trim();
            if (!newName || newName === profile.name) return;
            if (profileNameTaken(newName, profile.id)) {
                showModal('error', 'Duplicate Name', 'A profile named "' + newName + '" already exists. Each profile needs a unique name — it becomes its own tab in the master sheet.');
                return;
            }
            clearDeletedProfile(newName);
            const profiles = getProfiles();
            const target = profiles.find(p => p.id === profile.id);
            if (!target) return;
            target.name = newName.slice(0, 40);
            saveProfiles(profiles);
            // If the profile has a tab in the master sheet, rename it in the
            // cloud too. On failure the old tabName is kept so sync keeps
            // routing to the existing tab (only the tab's label lags).
            const blob = loadProfileData(profile.id);
            if (blob.tabName && getMasterUrl()) {
                try {
                    const result = window.ledgerFlowApiRequest
                        ? await window.ledgerFlowApiRequest('rename', { method: 'POST', body: { tab: blob.tabName, name: target.name } })
                        : null;
                    if (result && result.status === 'success' && result.tabName) {
                        blob.tabName = result.tabName;
                        blob.sheetUrl = result.url || blob.sheetUrl;
                        saveProfileData(profile.id, blob);
                        if (state.activeProfileId === profile.id) { state.tabName = blob.tabName; state.sheetUrl = blob.sheetUrl; saveState(); }
                    }
                } catch (err) { console.warn('Tab rename failed:', err); }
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
                createdAt: Date.now()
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
                    try {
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
                            throw new Error(
                                'The Google Sheets profile tab could not be identified.'
                            );
                        }
        
                        markProfileDeleted(
                            profile.name
                        );

                        // Feature 10: Move to recently deleted for 30-day recovery
                        const deletedTxCount = Array.isArray(blob.transactions) ? blob.transactions.length : 0;
                        addToRecentlyDeleted({
                            id: profile.id,
                            type: 'profile',
                            kind: 'profile',
                            name: profile.name,
                            color: profile.color,
                            transactionCount: deletedTxCount,
                            transactions: Array.isArray(blob.transactions) ? blob.transactions : [],
                            reconcileDate: blob.reconcileDate || '',
                            reconcileEnabled: blob.reconcileEnabled !== false,
                            sheetId: blob.sheetId || '',
                            sheetUrl: blob.sheetUrl || '',
                            tabName: blob.tabName || ''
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
                            `"${profile.name}" was moved to Recently Deleted. You can restore it from Settings within 30 days.`
                        );
                    } catch (error) {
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

        // Shared builder — captures all profiles and data for export.
        function buildBackupPayload() {
            const profiles = getProfiles().map(p => ({
                name: p.name,
                color: p.color,
                createdAt: p.createdAt,
                data: loadProfileData(p.id)
            }));
            return {
                app: 'LedgerFlow',
                version: 4,
                exportedAt: new Date().toISOString(),
                activeProfileId: state.activeProfileId,
                masterUrl: getMasterUrl(),
                uid: getUserId(),
                profiles: profiles
            };
        }

        
        function updateSingleProfileBackupButton() {
            const select = document.getElementById('single-profile-backup-select');
            const button = document.getElementById('export-single-profile-backup-btn');
            if (button) button.disabled = !(select && select.value && getProfiles().some(profile => profile.id === select.value));
        }

        function refreshSingleProfileBackupOptions() {
            const select = document.getElementById('single-profile-backup-select');
            if (!select) return;
            const previousValue = select.value;
            const profiles = getProfiles();
            select.innerHTML = '';
            const placeholder = document.createElement('option');
            placeholder.value = '';
            placeholder.textContent = profiles.length ? 'Select a profile' : 'No profiles available';
            select.appendChild(placeholder);
            profiles.forEach(profile => {
                const option = document.createElement('option');
                option.value = profile.id;
                const status = profile.archived === true ? 'Archived' : 'Active';
                const current = profile.id === state.activeProfileId ? ' · Current' : '';
                option.textContent = `${profile.name || 'Untitled Profile'} — ${status}${current}`;
                select.appendChild(option);
            });
            if (profiles.some(profile => profile.id === previousValue)) select.value = previousValue;
            else if (profiles.some(profile => profile.id === state.activeProfileId)) select.value = state.activeProfileId;
            updateSingleProfileBackupButton();
        }

        async function exportSingleProfileBackup() {
            const select = document.getElementById('single-profile-backup-select');
            const profileId = select && select.value;
            const profile = getProfiles().find(item => item.id === profileId);
            if (!profile) {
                showModal('error', 'Select a Profile', 'Choose an active or archived profile to export.');
                return;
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
                showModal('success', 'Profile Backup Exported', `Saved ${filename}. This backup contains only "${profile.name || 'Profile'}".`);
            } catch (error) {
                console.error('Single-profile backup export failed:', error);
                showModal('error', 'Profile Backup Failed', error?.message || 'Unable to save the profile backup.');
            }
        }

        function addRestoredProfile(profileBackup) {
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
            showModal('success', 'Profile Restored', `"${name}" was added without replacing any existing profiles or transactions${profile.archived ? ' and restored as archived' : ''}.`);
        }

        function exportBackup() {
            const backup = buildBackupPayload();
            const filename = 'LedgerFlow_Backup_' + new Date().toISOString().split('T')[0] + '.json';
            const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
            saveExportBlob(blob, filename, 'application/json')
                .then(() => showModal('success', 'Backup Exported', `Saved ${filename} to your Downloads folder.`))
                .catch(error => showModal('error', 'Backup Export Failed', error && error.message ? error.message : 'Unable to save the backup file.'));
        }

        // Added restore preview and automatic safety backups
        function showRestorePreviewModal(backup, callback) {
            const modal = document.getElementById('restore-preview-modal');
            const content = document.getElementById('restore-preview-content');
            const confirmBtn = document.getElementById('confirm-restore-btn');
            if (!modal || !content || !confirmBtn) return;

            const profileCount = backup.profiles.length;
            const totalTransactions = backup.profiles.reduce((sum, p) => sum + (Array.isArray(p.data?.transactions) ? p.data.transactions.length : 0), 0);

            const currentTxCount = state.transactions.length;
            const diff = totalTransactions - currentTxCount;

            content.innerHTML = `
                <p class="mb-4">This will replace your current data with the following backup:</p>
                <ul class="space-y-2 list-disc pl-4">
                    <li><strong>Profiles:</strong> ${profileCount}</li>
                    <li><strong>Transactions:</strong> ${totalTransactions} (${diff >= 0 ? '+' : ''}${diff} from current)</li>
                </ul>
                <p class="mt-4 text-rose-600 dark:text-rose-400 font-bold">This cannot be undone. An automatic safety backup will be created first.</p>
            `;

            confirmBtn.onclick = () => {
                closeRestorePreviewModal();
                callback();
            };
            modal.classList.remove('hidden');
        }

        function closeRestorePreviewModal() {
            document.getElementById('restore-preview-modal')?.classList.add('hidden');
        }

        // Updated importBackup to use the preview and safety backup
        function importBackup(event, type) {
            const file = event.target.files && event.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                let backup;
                try { backup = JSON.parse(reader.result); }
                catch (e) { showModal('error', 'Invalid Backup', 'The selected file is not valid JSON.'); resetImportInput(); return; }

                // ... (existing logic for validation)
                const isSingleProfileBackup = backup && backup.app === 'LedgerFlow' && backup.backupType === 'profile' && backup.profile && typeof backup.profile === 'object' && backup.profile.data && typeof backup.profile.data === 'object';
                const isFullBackup = backup && backup.app === 'LedgerFlow' && Array.isArray(backup.profiles) && backup.profiles.length > 0;

                if (isSingleProfileBackup) {
                    showModal('confirm', 'Restore Single Profile?', `This will add "${backup.profile.name || 'Profile'}" as a new profile. Continue?`, 'Add Profile', () => {
                        try { addRestoredProfile(backup.profile); } catch (error) { showModal('error', 'Profile Restore Failed', error?.message || 'Unable to restore.'); }
                    });
                    resetImportInput();
                    return;
                }

                if (!isFullBackup) {
                    showModal('error', 'Invalid Backup', 'Not a valid LedgerFlow full backup.');
                    resetImportInput();
                    return;
                }

                showRestorePreviewModal(backup, () => {
                    // Feature 10: Create automatic local backup
                    createLocalBackupsForAllProfiles('before-full-restore');

                    if (typeof backup.masterUrl === 'string') setMasterUrl(backup.masterUrl);
                    if (!isSignedIn() && typeof backup.uid === 'string' && /^[A-Za-z0-9]{8}$/.test(backup.uid)) {
                        localStorage.setItem('lf_uid', backup.uid.toUpperCase());
                    }
                    localStorage.removeItem('lf_deleted_profiles');
                    const newProfiles = backup.profiles.map(p => ({
                        id: crypto.randomUUID(),
                        name: (p.name || 'Profile').slice(0, 40),
                        color: typeof p.color === 'number' ? p.color : 0,
                        createdAt: p.createdAt || Date.now()
                    }));

                    getProfiles().forEach(p => localStorage.removeItem(profileStorageKey(p.id)));
                    newProfiles.forEach((p, i) => {
                        const src = backup.profiles[i].data || {};
                        saveProfileData(p.id, {
                            transactions: Array.isArray(src.transactions) ? src.transactions : [],
                            reconcileDate: src.reconcileDate || '',
                            reconcileEnabled: normalizeBooleanSetting(src.reconcileEnabled, true),
                            sheetId: src.sheetId || '',
                            sheetUrl: src.sheetUrl || '',
                            tabName: src.tabName || '',
                            autoSync: src.autoSync !== false,
                            lastSyncTime: src.lastSyncTime || null,
                            lastSyncTimestamp: src.lastSyncTimestamp || 0
                        });
                    });
                    saveProfiles(newProfiles);

                    state.activeProfileId = newProfiles[0].id;
                    localStorage.setItem('lf_active_profile', state.activeProfileId);
                    loadActiveProfileIntoState();
                    buildCalendarSelectors();
                    renderProfileManager();
                    renderApp();
                    switchTab('dashboard');
                    showModal('success', 'Backup Restored', 'All profiles and data were restored from the backup.');
                    resetImportInput();
                });
            };
            reader.readAsText(file);
        }

        function resetImportInput() {
            const input = document.getElementById('import-backup-input');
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

            if (type === 'success') {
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
                window.modalConfirmAction = () => { if (confirmCallback) confirmCallback(); closeModal(); };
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
                        <h3>Recent sync activity</h3>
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
                            <h3>Recent sync activity</h3>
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
        function animateValue(el, target, suffix) {
            if (!el) return;
            const id = el.id || Math.random().toString(36);
            const prev = _animPrev[id] ?? 0;
            _animPrev[id] = target;
            if (prev === target) {
                // Still ensure final text is correct
                el.textContent = (suffix === '%') ? target.toFixed(1) + '%' : formatCurrency(target);
                return;
            }
            const duration = Math.min(700, Math.max(300, Math.abs(target - prev) * 0.3));
            const start = performance.now();
            const isNeg = target < 0;
            const from = Math.abs(prev);
            const to = Math.abs(target);
            function tick(now) {
                const p = Math.min((now - start) / duration, 1);
                const eased = 1 - Math.pow(1 - p, 3); // ease-out cubic
                const current = from + (to - from) * eased;
                if (suffix === '%') {
                    el.textContent = current.toFixed(1) + '%';
                } else {
                    el.textContent = formatCurrency(isNeg ? -current : current);
                }
                if (p < 1) requestAnimationFrame(tick);
                else {
                    el.textContent = (suffix === '%') ? target.toFixed(1) + '%' : formatCurrency(target);
                    popStat(el);
                }
            }
            requestAnimationFrame(tick);
        }

        // 3D card tilt: cursor-following rotateX/rotateY with a glare that
        // tracks the pointer. Desktop-only (hover+fine pointer) and skipped
        // entirely for reduced-motion users. Uses inline style so it composes
        // with the card's Tailwind transitions instead of fighting them.
        function initCardTilt() {
            if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
            const maxTilt = 6;
            document.querySelectorAll('[data-tilt]').forEach(el => {
                let raf = null;
                el.addEventListener('mousemove', (e) => {
                    const r = el.getBoundingClientRect();
                    const px = (e.clientX - r.left) / r.width;
                    const py = (e.clientY - r.top) / r.height;
                    el.style.transition = 'none'; // track the cursor, don't lag
                    el.style.setProperty('--gx', (px * 100).toFixed(1) + '%');
                    el.style.setProperty('--gy', (py * 100).toFixed(1) + '%');
                    const rx = (0.5 - py) * maxTilt;
                    const ry = (px - 0.5) * maxTilt;
                    if (raf) cancelAnimationFrame(raf);
                    raf = requestAnimationFrame(() => {
                        el.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateY(-3px)`;
                    });
                });
                el.addEventListener('mouseleave', () => {
                    if (raf) { cancelAnimationFrame(raf); raf = null; }
                    el.style.transition = 'transform 0.4s var(--ease-spring)'; // spring back
                    el.style.transform = 'perspective(900px) rotateX(0deg) rotateY(0deg) translateY(0)';
                    el.style.removeProperty('--gx');
                    el.style.removeProperty('--gy');
                });
            });
        }

        window.addEventListener('load', () => {
                    const getLocalToday = () => {
                        const now = new Date();
        
                        const year = now.getFullYear();
                        const month = String(
                            now.getMonth() + 1
                        ).padStart(2, '0');
                        const day = String(
                            now.getDate()
                        ).padStart(2, '0');
        
                        return `${year}-${month}-${day}`;
                    };
        
                    const restrictFutureDate = (input) => {
                        if (!input || input.type !== 'date') {
                            return;
                        }
        
                        const applyRestriction = () => {
                            const today = getLocalToday();
        
                            input.max = today;
        
                            if (
                                input.value &&
                                input.value > today
                            ) {
                                input.value = today;
                            }
                        };
        
                        applyRestriction();
        
                        if (input.dataset.futureDateProtected === 'true') {
                            return;
                        }
        
                        input.dataset.futureDateProtected = 'true';
        
                        const validateDate = () => {
                            const previousValue = input.value;
        
                            applyRestriction();
        
                            if (
                                previousValue !== input.value
                            ) {
                                input.dispatchEvent(
                                    new Event('change', {
                                        bubbles: true
                                    })
                                );
                            }
                        };
        
                        input.addEventListener(
                            'input',
                            validateDate
                        );
        
                        input.addEventListener(
                            'change',
                            validateDate
                        );
        
                        input.addEventListener(
                            'blur',
                            validateDate
                        );
        
                        input.addEventListener(
                            'focus',
                            applyRestriction
                        );
        
                        input.addEventListener(
                            'click',
                            applyRestriction
                        );
                    };
        
                    const restrictAllFutureDates = () => {
                        document
                            .querySelectorAll(
                                'input[type="date"]'
                            )
                            .forEach(
                                restrictFutureDate
                            );
                    };
        
                    /*
                     * Immediately protect every date input.
                     *
                     * This includes:
                     * - Add Transaction
                     * - Bank Reconcile
                     * - Dashboard From/To
                     * - Reports From/To
                     * - Export From/To
                     * - Dynamically rendered mobile date inputs
                     */
                    restrictAllFutureDates();
        
                    /*
                     * Keep the maximum date updated before opening a mobile
                     * native date picker.
                     */
                    document.addEventListener(
                        'focusin',
                        (event) => {
                            const input = event.target;
        
                            if (
                                input &&
                                input.matches &&
                                input.matches(
                                    'input[type="date"]'
                                )
                            ) {
                                restrictFutureDate(
                                    input
                                );
        
                                input.max =
                                    getLocalToday();
                            }
                        }
                    );
        
                    /*
                     * Detect dynamically created date fields.
                     */
                    const dateObserver =
                        new MutationObserver(
                            (mutations) => {
                                mutations.forEach(
                                    (mutation) => {
                                        mutation.addedNodes.forEach(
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
                                                    restrictFutureDate(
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
                                                            restrictFutureDate
                                                        );
                                                }
                                            }
                                        );
                                    }
                                );
                            }
                        );
        
                    dateObserver.observe(
                        document.body,
                        {
                            childList: true,
                            subtree: true
                        }
                    );
        
                    /*
                     * Explicitly protect all known date inputs.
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
                            restrictFutureDate(
                                document.getElementById(id)
                            );
                        }
                    );
        
                    const txDateInput =
                        document.getElementById(
                            'tx-date'
                        );
        
                    if (txDateInput) {
                        const today =
                            getLocalToday();
        
                        txDateInput.max =
                            today;
        
                        /*
                         * Do not overwrite the date when editing an existing
                         * transaction.
                         */
                        if (!txDateInput.value) {
                            txDateInput.value =
                                today;
                        }
                    }
        
                    const reconcileDateInput =
                        document.getElementById(
                            'reconcile-date'
                        );
        
                    if (reconcileDateInput) {
                        reconcileDateInput.max =
                            getLocalToday();
                    }
        
                    // Dark mode stays a global (device-level) preference
            const savedDarkMode = localStorage.getItem('accounting_dark_mode');
            if (savedDarkMode === 'true' || (savedDarkMode === null && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
                document.documentElement.classList.add('dark');
            } else {
                document.documentElement.classList.remove('dark');
            }

            // Profile bootstrap: migrate any legacy single-ledger data into a
            // default 'Personal' profile, then restore the active profile.
            migrateLegacyData();
            state.activeProfileId = localStorage.getItem('lf_active_profile');
            const profiles = getProfiles();
            if (!state.activeProfileId || !profiles.some(p => p.id === state.activeProfileId)) {
                state.activeProfileId = profiles.length ? profiles[0].id : null;
                if (state.activeProfileId) localStorage.setItem('lf_active_profile', state.activeProfileId);
            }
            loadActiveProfileIntoState();

            const reconcileDateEl = document.getElementById('reconcile-date');
            if (reconcileDateEl) reconcileDateEl.value = state.lastCheckedDate;

            toggleTypeUI('Receive');
            renderProfileManager();
            applyDateValueOverlays();
            switchTab('dashboard');

            // The dashboard is the app's first screen. Paint the local snapshot
            // and dismiss the startup splash immediately; Google authentication
            // and cloud synchronization must never delay or visually interrupt
            // the dashboard. startupSync() renders cached data before its first
            // await and then continues authentication/sync in the background.
            const finishStartupSplash = () => {
                const splash = document.getElementById('startup-splash');
                if (splash) splash.classList.add('lf-hidden');
                document.body.classList.remove('lf-splashing');
            };

            try {
                startupSync();
            } catch (error) {
                console.warn('Background startup sync could not start:', error);
            }
            finishStartupSplash();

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
    


        if ('serviceWorker' in navigator) {
            window.addEventListener('load', async () => {
                if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
                    try { await navigator.serviceWorker.register('/sw.js', { scope: '/' }); } catch (err) { console.warn('SW registration failed:', err); }
                }
            });

            // When a freshly-deployed service worker takes control (network-first
            // for index.html in sw.js), reload once so mobile clients never keep
            // running stale code. Only armed for returning users who already had a
            // controller, so a first visit doesn't reload on initial claim.
            if (navigator.serviceWorker.controller) {
                let swUpdated = false;
                navigator.serviceWorker.addEventListener('controllerchange', () => {
                    if (!swUpdated) {
                        swUpdated = true;
                        window.location.reload();
                    }
                });
            }
        }
    



        // ==========================================================
        // TRANSACTION IMPORT CENTER
        // PDF statements, password-protected PDFs, pasted/shared SMS,
        // source detection, duplicate protection and batch importing.
        // ==========================================================
        let importDraft = [];
        let importPdfJsPromise = null;

        function openTransactionImport() {
            let modal = document.getElementById('transaction-import-modal');
            if (!modal) {
                modal = document.createElement('div');
                modal.id = 'transaction-import-modal';
                modal.className = 'fixed inset-0 z-[100] hidden bg-slate-950/60 backdrop-blur-sm p-3 sm:p-6 overflow-y-auto';
                modal.innerHTML = `
                    <div class="min-h-full flex items-center justify-center">
                    <div class="w-full max-w-3xl bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                      <div class="flex items-center justify-between p-5 border-b border-slate-200 dark:border-slate-700">
                        <div><h3 class="text-lg font-bold text-slate-900 dark:text-white">Import Transactions</h3><p class="text-xs text-slate-500 dark:text-slate-400 mt-1">Import a statement, payment message or shared transaction details.</p></div>
                        <button type="button" onclick="closeTransactionImport()" class="text-2xl text-slate-400 hover:text-slate-700 dark:hover:text-white">×</button>
                      </div>
                      <div class="p-5 space-y-5">
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <label class="cursor-pointer rounded-xl border-2 border-dashed border-emerald-300 dark:border-emerald-800 p-5 hover:bg-emerald-50/50 dark:hover:bg-emerald-950/20 transition-colors">
                            <input id="import-pdf-input" type="file" accept="application/pdf,.pdf" class="hidden" onchange="handleImportPdf(this.files[0])">
                            <div class="text-2xl mb-2">📄</div><div class="font-bold text-slate-900 dark:text-white">Import PDF Statement</div><div class="text-xs text-slate-500 mt-1">Paytm, GPay, PhonePe, Navi and bank statements</div>
                          </label>
                          <button type="button" onclick="showSmsImport()" class="text-left rounded-xl border border-slate-200 dark:border-slate-700 p-5 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">
                            <div class="text-2xl mb-2">💬</div><div class="font-bold text-slate-900 dark:text-white">Import from Message</div><div class="text-xs text-slate-500 mt-1">Paste or import a transaction SMS/message</div>
                          </button>
                        </div>
                        <div id="import-status" class="hidden text-sm rounded-xl p-3"></div>
                        <div id="import-sms-area" class="hidden space-y-3">
                          <textarea id="import-sms-text" rows="5" placeholder="Paste a bank, UPI or payment transaction message here..." class="w-full rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 p-3 text-sm outline-none focus:ring-2 focus:ring-emerald-500"></textarea>
                          <button type="button" onclick="parseImportSms()" class="lf-cta bg-emerald-600 text-white font-bold px-4 py-2.5 rounded-xl">Read Message</button>
                        </div>
                        <div id="import-preview" class="hidden"></div>
                      </div>
                    </div></div>`;
                document.body.appendChild(modal);
            }
            modal.classList.remove('hidden');
            importDraft = [];
            const preview = document.getElementById('import-preview'); if (preview) preview.classList.add('hidden');
            setImportStatus('', '');
        }
        function closeTransactionImport() { document.getElementById('transaction-import-modal')?.classList.add('hidden'); }
        function setImportStatus(message, kind='info') {
            const el=document.getElementById('import-status'); if(!el) return;
            if(!message){el.className='hidden';el.textContent='';return;}
            const cls=kind==='error'?'bg-rose-50 text-rose-700 dark:bg-rose-950/30 dark:text-rose-300':kind==='success'?'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300':'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200';
            el.className='text-sm rounded-xl p-3 '+cls; el.textContent=message;
        }
        function showSmsImport(){ document.getElementById('import-sms-area')?.classList.remove('hidden'); document.getElementById('import-sms-text')?.focus(); }

        async function loadPdfJs() {
            if (window.pdfjsLib) return window.pdfjsLib;
            if (importPdfJsPromise) return importPdfJsPromise;
            importPdfJsPromise = new Promise((resolve,reject)=>{
                const script=document.createElement('script');
                script.src='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.min.mjs';
                script.type='module';
                script.onload=()=>resolve(window.pdfjsLib);
                script.onerror=()=>reject(new Error('PDF reader could not be loaded. Check your internet connection.'));
                document.head.appendChild(script);
            });
            // PDF.js module does not expose a global in all builds; import directly as fallback.
            try { return await import('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.min.mjs'); }
            catch (e) { return importPdfJsPromise; }
        }

        async function handleImportPdf(file) {
            if (!file) return;
            setImportStatus('Reading '+file.name+'…');
            try {
                const pdfjs = await loadPdfJs();
                const data = new Uint8Array(await file.arrayBuffer());
                let password = '';
                let task = pdfjs.getDocument({data, password});
                try { await task.promise; }
                catch(err) {
                    if (err?.name === 'PasswordException' || /password/i.test(String(err?.message||''))) {
                        password = window.prompt('This PDF is password protected. Enter the PDF password:') || '';
                        if (!password) throw new Error('A password is required to read this statement.');
                        task = pdfjs.getDocument({data, password});
                        await task.promise;
                    } else throw err;
                }
                const pdf=await task.promise;
                let text='';
                for(let pageNo=1; pageNo<=pdf.numPages; pageNo++) {
                    const page=await pdf.getPage(pageNo); const content=await page.getTextContent();
                    text += '\n' + content.items.map(item=>item.str).join(' ');
                }
                if (!text.trim()) throw new Error('No selectable text was found. Scanned-PDF OCR is planned for a future update.');
                const source=detectImportSource(text+' '+file.name);
                const transactions=parseStatementText(text, source);
                if (!transactions.length) throw new Error('No transactions could be confidently detected. Try another statement format or import the transaction message instead.');
                importDraft=transactions;
                setImportStatus(`${transactions.length} transaction${transactions.length===1?'':'s'} detected from ${source}. Review them before importing.`, 'success');
                renderImportPreview();
            } catch(err) { console.error('PDF import failed',err); setImportStatus(err.message||'Unable to read this PDF.', 'error'); }
        }

        function detectImportSource(text) {
            const t=String(text).toLowerCase();
            if(t.includes('paytm')) return 'Paytm';
            if(t.includes('google pay')||t.includes('gpay')) return 'Google Pay';
            if(t.includes('phonepe')||t.includes('phone pe')) return 'PhonePe';
            if(t.includes('navi')) return 'Navi';
            if(t.includes('upi')) return 'UPI / Bank';
            return 'Bank Statement';
        }
        function normalizeDate(value) {
            if(!value) return null;
            let v=String(value).trim().replace(/\./g,'/').replace(/-/g,'/');
            const iso=/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(v);
            if(iso) return `${iso[1]}-${iso[2].padStart(2,'0')}-${iso[3].padStart(2,'0')}`;
            const dmy=/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(v);
            if(dmy){ let y=dmy[3]; if(y.length===2)y='20'+y; return `${y}-${dmy[2].padStart(2,'0')}-${dmy[1].padStart(2,'0')}`; }
            const d=new Date(value); if(!Number.isNaN(d.getTime())) return d.toISOString().slice(0,10);
            return null;
        }
        function amountFrom(value){ const n=Number(String(value||'').replace(/[^0-9.]/g,'')); return Number.isFinite(n)&&n>0?n:null; }
        function inferType(text, debit, credit) {
            if(credit && !debit) return 'Receive'; if(debit && !credit) return 'Payment';
            const t=String(text).toLowerCase();
            if(/credited|received|refund|salary|deposit|cashback/.test(t)) return 'Receive';
            return 'Payment';
        }
        function makeImportedTx({date,description,amount,type,source,referenceId=''}){
            return {id:crypto.randomUUID(),date:normalizeDate(date)||new Date().toISOString().slice(0,10),description:(description||'Imported transaction').trim().slice(0,300),amount:Number(amount),type:type==='Receive'?'Receive':'Payment',timestamp:Date.now(),source:source||'Imported',referenceId};
        }
        function parseStatementText(text, source) {
            const lines=String(text).split(/\n+/).map(x=>x.trim()).filter(Boolean);
            const found=[]; const dateRx=/(\d{4}[\/-]\d{1,2}[\/-]\d{1,2}|\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4})/;
            const moneyRx=/(?:₹|Rs\.?|INR)?\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.\d{1,2})?|[0-9]+(?:\.\d{1,2})?)/gi;
            // Line-oriented parser works across most exported statement layouts.
            for(let i=0;i<lines.length;i++){
                const line=lines[i]; const dm=line.match(dateRx); if(!dm) continue;
                const amounts=[...line.matchAll(moneyRx)].map(m=>amountFrom(m[0])).filter(Boolean);
                if(!amounts.length) {
                    for(let j=1;j<=2&&i+j<lines.length;j++) amounts.push(...[...lines[i+j].matchAll(moneyRx)].map(m=>amountFrom(m[0])).filter(Boolean));
                }
                const amount=amounts.find(a=>a>0); if(!amount) continue;
                const desc=line.replace(dateRx,'').replace(/(?:₹|Rs\.?|INR)?\s*[0-9][0-9,.]*/gi,'').replace(/\s+/g,' ').trim() || lines[i+1] || 'Imported transaction';
                const type=inferType(line+' '+lines.slice(i,i+3).join(' '), /debit|dr\b|paid|debited/i.test(line), /credit|cr\b|received|credited/i.test(line));
                found.push(makeImportedTx({date:dm[1],description:desc,amount,type,source}));
            }
            // Message-style fallback: one transaction from full text.
            if(!found.length){ const tx=parseMessageText(text,source); if(tx) found.push(tx); }
            const unique=new Map(); for(const tx of found){ const key=[tx.date,tx.amount,tx.description.toLowerCase()].join('|'); if(!unique.has(key))unique.set(key,tx); }
            return [...unique.values()].slice(0,1000);
        }
        function parseMessageText(text, source='Message') {
            const raw=String(text||'').trim(); if(!raw) return null;
            const amountMatch=raw.match(/(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.\d{1,2})?)/i) || raw.match(/(?:amount(?: of)?|for)\s*[:\-]?\s*([0-9][0-9,]*(?:\.\d{1,2})?)/i);
            const amount=amountFrom(amountMatch?.[1]); if(!amount) return null;
            const dateMatch=raw.match(/(\d{4}[\/-]\d{1,2}[\/-]\d{1,2}|\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4})/);
            const party=raw.match(/(?:to|from|paid to|received from|beneficiary)\s+([A-Za-z0-9 .&@_-]{2,80})/i)?.[1]?.replace(/[,.].*$/,'').trim();
            const type=inferType(raw,/debited|paid|sent|spent|withdrawn/i.test(raw),/credited|received|deposit/i.test(raw));
            return makeImportedTx({date:dateMatch?.[1],description:party ? `${type==='Receive'?'Received from':'Payment to'} ${party}` : raw.slice(0,160),amount,type,source});
        }
        function parseImportSms(){ const text=document.getElementById('import-sms-text')?.value||''; const tx=parseMessageText(text,'SMS / Shared Message'); if(!tx){setImportStatus('No transaction amount could be detected in that message.','error');return;} importDraft=[tx]; setImportStatus('Transaction detected. Review it before importing.','success'); renderImportPreview(); }

        function importFingerprint(tx){ return [tx.date,Number(tx.amount).toFixed(2),String(tx.type||''),String(tx.description||'').toLowerCase().replace(/[^a-z0-9]/g,'')].join('|'); }
        function isDuplicateImported(tx, existing){
            if(tx.referenceId && existing.some(e=>e.referenceId&&e.referenceId===tx.referenceId)) return true;
            const fp=importFingerprint(tx); if(existing.some(e=>importFingerprint(e)===fp)) return true;
            // Fuzzy safety check: same date, amount and type, with closely matching description.
            return existing.some(e=>e.date===tx.date&&Number(e.amount)===Number(tx.amount)&&e.type===tx.type&&String(e.description).toLowerCase()===String(tx.description).toLowerCase());
        }
        function escapeImport(value){ const d=document.createElement('div');d.textContent=value==null?'':String(value);return d.innerHTML; }
        function renderImportPreview(){
            const box=document.getElementById('import-preview'); if(!box)return;
            const profiles=getActiveProfiles();
            const activeBlob=state.transactions||[];
            const rows=importDraft.map((tx,i)=>`<tr class="border-t border-slate-100 dark:border-slate-800"><td class="p-2 text-center"><input type="checkbox" data-import-index="${i}" checked></td><td class="p-2 text-xs">${escapeImport(tx.date)}</td><td class="p-2 text-xs">${escapeImport(tx.description)}</td><td class="p-2 text-xs">${tx.type==='Receive'?'Receive':'Payment'}</td><td class="p-2 text-xs font-bold text-right">${formatCurrency(tx.amount)}</td></tr>`).join('');
            box.innerHTML=`<div class="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden"><div class="p-3 bg-slate-50 dark:bg-slate-800 flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between"><div><div class="font-bold text-sm text-slate-900 dark:text-white">Review ${importDraft.length} detected transaction${importDraft.length===1?'':'s'}</div><div class="text-xs text-slate-500 mt-1">Duplicates are checked against the selected profile when importing.</div></div><select id="import-profile-select" class="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm">${profiles.map(p=>`<option value="${p.id}" ${p.id===state.activeProfileId?'selected':''}>${escapeImport(p.name)}</option>`).join('')}</select></div><div class="max-h-72 overflow-auto"><table class="w-full"><thead class="sticky top-0 bg-white dark:bg-slate-900 text-xs text-slate-500"><tr><th class="p-2">✓</th><th class="p-2 text-left">Date</th><th class="p-2 text-left">Description</th><th class="p-2 text-left">Type</th><th class="p-2 text-right">Amount</th></tr></thead><tbody>${rows}</tbody></table></div><div class="p-3 border-t border-slate-200 dark:border-slate-700 flex justify-end"><button type="button" onclick="commitImportedTransactions()" class="lf-cta bg-emerald-600 text-white font-bold px-4 py-2.5 rounded-xl">Import Selected</button></div></div>`;
            box.classList.remove('hidden');
        }
        function commitImportedTransactions(){
            const profileId=document.getElementById('import-profile-select')?.value; if(!profileId){setImportStatus('Select a profile first.','error');return;}
            const selected=[...document.querySelectorAll('[data-import-index]:checked')].map(el=>importDraft[Number(el.dataset.importIndex)]).filter(Boolean); if(!selected.length){setImportStatus('Select at least one transaction.','error');return;}
            const targetBlob=profileId===state.activeProfileId?{transactions:state.transactions}:loadProfileData(profileId);
            const existing=Array.isArray(targetBlob.transactions)?targetBlob.transactions:[];
            const newTx=selected.filter(tx=>!isDuplicateImported(tx,existing));
            const duplicates=selected.length-newTx.length;
            if(!newTx.length){setImportStatus(`Nothing imported: all ${selected.length} selected transaction(s) already appear to exist in this profile.`,'error');return;}
            if(profileId===state.activeProfileId){ pushUndo(`${newTx.length} imported transaction${newTx.length===1?'':'s'}`); state.transactions.push(...newTx); saveState(); renderApp(); if(state.autoSync&&resolveSyncTarget())scheduleUpload(); }
            else { targetBlob.transactions=[...existing,...newTx]; saveProfileData(profileId,targetBlob); renderProfileSwitcher(); }
            setImportStatus(`${newTx.length} transaction${newTx.length===1?'':'s'} imported successfully${duplicates?`; ${duplicates} possible duplicate(s) skipped`:''}.`,'success');
            if(duplicates) setTimeout(()=>showModal('success','Import Completed',`${newTx.length} transaction(s) imported and ${duplicates} possible duplicate(s) skipped.`),100);
        }

        // Shared content can be delivered by Android/native integrations by
        // dispatching this event or writing the pending payload to localStorage.
        window.addEventListener('ledgerflow-share', event=>{
            const detail=event.detail||{}; openTransactionImport();
            if(detail.text){ showSmsImport(); const area=document.getElementById('import-sms-text'); if(area){area.value=detail.text; parseImportSms();} }
        });
        (function consumePendingSharedText(){
            try{ const text=localStorage.getItem('ledgerflow_pending_share_text'); if(text){localStorage.removeItem('ledgerflow_pending_share_text'); setTimeout(()=>window.dispatchEvent(new CustomEvent('ledgerflow-share',{detail:{text}})),600);} }catch(e){}
        })();
