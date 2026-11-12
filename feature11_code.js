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