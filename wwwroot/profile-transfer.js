(function(root) {
  'use strict';
  const maxBytes = 20 * 1024 * 1024;
  const collections = { likes: 'Liked', bookmarks: 'Bookmarks', history: 'Recently opened', follows: 'Following',
    hiddenAuthors: 'Hidden authors', viewedIdentities: 'Viewed identities', favoriteTags: 'Favorite tags',
    excludedTags: 'Excluded tags', recommendationTags: 'Recommendation preferences' };
  const amounts = counts => Object.entries(counts || {}).filter(([, count]) => count > 0)
    .map(([key, count]) => ` ${collections[key] || 'Other records'}: ${count}.`).join('');
  // A smaller file must not look like a complete one.
  function leftOut(header) {
    if (!header) return '';
    const { unreadable, overLimit } = JSON.parse(header), values = amounts(unreadable), oldest = amounts(overLimit);
    return 'Profile exported.' + (values ? ' These records stay only on this PC, because the shared file format cannot hold them.' + values : '') +
      (oldest ? ' The oldest records above the file limit were left out.' + oldest : '');
  }
  function create({ fetch: send = root.fetch.bind(root), beforeTransfer = async () => true,
      afterImport = async () => {}, changed = () => {}, download = () => {} } = {}) {
    const state = { busy: '', pending: null, error: '', result: null, applySettings: false, consent: false };
    let generation = 0;
    const emit = () => changed(state);
    const failure = message => { state.error = message; };
    async function json(path, raw) {
      const response = await send(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });
      const reason = response.status === 400 && (await response.json().catch(() => null))?.detail;
      if (reason) throw new Error(reason);
      if (!response.ok) throw new Error(response.status === 413 ? 'Profile file exceeds 20 MB.' :
        response.status === 409 ? 'Could not save the profile. Existing data has been preserved.' :
          'The file is not a supported DART profile, or contains invalid values.');
      return response.json();
    }
    return {
      state,
      async choose(file) {
        if (!file || state.busy) return false;
        const current = ++generation;
        state.pending = null; state.result = null; state.error = ''; state.consent = false; state.busy = 'preview'; emit();
        try {
          if (file.size > maxBytes) throw new Error('Profile file exceeds 20 MB.');
          const raw = await file.text();
          if (new TextEncoder().encode(raw).length > maxBytes) throw new Error('Profile file exceeds 20 MB.');
          const counts = await json('/api/profile-transfer/preview', raw);
          if (current !== generation) return false;
          state.pending = { name: String(file.name || ''), raw, counts }; state.applySettings = false;
          return true;
        } catch (error) { if (current === generation) failure(error.message || 'Could not read the profile file.'); return false; }
        finally { if (current === generation) { state.busy = ''; emit(); } }
      },
      cancel() { if (state.busy && state.busy !== 'preview') return false; generation++; state.pending = null; state.error = ''; state.consent = false; state.busy = ''; emit(); return true; },
      applySettings(value) {
        if (state.busy) return false;
        const next = value === true;
        if (next !== state.applySettings) { state.applySettings = next; state.consent = false; emit(); }
        return true;
      },
      setConsent(value) { if (state.busy || !state.pending) return false; state.consent = value === true; emit(); return true; },
      resetConsent() { if (state.busy === 'import') return false; if (state.consent) { state.consent = false; emit(); } return true; },
      async import() {
        if (!state.pending || state.busy || !state.consent) return false;
        const pending = state.pending, applySettings = state.applySettings;
        state.busy = 'import'; state.error = ''; state.result = null; emit();
        try {
          if (await beforeTransfer() === false) throw new Error('Could not save current changes. Please try again.');
          const result = await json(`/api/profile-transfer/import?applySettings=${applySettings}`, pending.raw);
          state.result = result; state.pending = null; state.consent = false;
          const left = result?.limited?.favoriteTags;
          if (left) failure(`DART keeps up to 100 favorite tags. Remove some and import this file again to add the rest. Not imported: ${left}.`);
          try { await afterImport(result); }
          catch { failure([state.error, 'Profile merged. Some views could not refresh; reopen the affected tab.'].filter(Boolean).join(' ')); }
          return true;
        } catch (error) { failure(error.message || 'Could not import the profile. Existing data has been preserved.'); return false; }
        finally { state.busy = ''; emit(); }
      },
      async export() {
        if (state.busy) return false;
        state.busy = 'export'; state.error = ''; state.result = null; emit();
        try {
          if (await beforeTransfer() === false) throw new Error('Could not save current changes. Please try again.');
          const response = await send('/api/profile-transfer/export', { cache: 'no-store' });
          if (response.status === 413) throw new Error('This profile is larger than 20 MB, the most that DART on Windows and Android can transfer. No file was created and nothing was changed.');
          if (!response.ok) throw new Error((await response.json().catch(() => null))?.detail || 'Could not export the profile. Existing data has been preserved.');
          const skipped = leftOut(response.headers?.get('X-DART-Export-Skipped'));
          const blob = await response.blob();
          if (blob.size > maxBytes) throw new Error('Profile file exceeds 20 MB.');
          await download(blob, `DART-profile-${new Date().toISOString().slice(0, 10)}.json`);
          if (skipped) failure(skipped);
          return true;
        } catch (error) { failure(error.message || 'Could not export the profile.'); return false; }
        finally { state.busy = ''; emit(); }
      }
    };
  }
  const api = { create, maxBytes };
  root.DartProfileTransfer = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
