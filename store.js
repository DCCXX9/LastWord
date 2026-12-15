(() => {
  'use strict';
  if (globalThis.LastfmStore) return;

  const DEFAULT_SETTINGS = Object.freeze({ username: '', infiniteScroll: true, redirectProtection: true, artworkLookups: true });
  const channel = 'lastfm-store-v1';
  const transient = /receiving end does not exist|could not establish connection|message port closed/i;

  async function request(action, values = {}) {
    if (!chrome.runtime?.id) throw new Error('Extension was reloaded. Refresh this page.');
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await chrome.runtime.sendMessage({ channel, action, ...values });
        if (!response?.ok) throw new Error(response?.error || 'Preferences are unavailable. Reload the extension and refresh this page.');
        return response.value;
      } catch (error) {
        lastError = error;
        if (attempt < 2 && transient.test(error?.message || '')) {
          await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
          continue;
        }
        throw error;
      }
    }
    throw lastError;
  }

  // Initial display and reactive updates must not wait behind the worker's
  // serialized write/cache queue. Read only these committed keys; all mutations
  // still use the worker.
  async function readDisplay() {
    const data = await chrome.storage.local.get(['settings', 'rules', 'lfmArtworkLookups']);
    return { rules: LastfmRules.clean(data.rules), settings: {
      username: typeof data.settings?.username === 'string' ? data.settings.username.trim() : DEFAULT_SETTINGS.username,
      infiniteScroll: data.settings?.infiniteScroll !== false,
      redirectProtection: data.settings?.redirectProtection !== false,
      artworkLookups: typeof data.settings?.artworkLookups === 'boolean'
        ? data.settings.artworkLookups
        : data.lfmArtworkLookups !== false
    } };
  }

  function subscribe(callback) {
    let active = true;
    let generation = 0;
    const listener = (changes, area) => {
      if (area !== 'local' || (!changes.rules && !changes.settings && !changes.lfmArtworkLookups)) return;
      const current = ++generation;
      readDisplay().then(snapshot => {
        if (active && current === generation) callback(snapshot);
      }).catch(error => console.error('LastWord for Last.fm preferences:', error));
    };
    chrome.storage.onChanged.addListener(listener);
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(listener);
    };
  }

  globalThis.LastfmStore = Object.freeze({
    DEFAULT_SETTINGS,
    read: () => request('read'),
    readDisplay,
    readArtwork: () => request('artwork-read'),
    saveArtwork: (item, cover) => request('artwork-put', { item, cover }),
    refreshArtwork: (items, username) => request('artwork-refresh', { items, username }),
    subscribe,
    mutate: operations => request('mutate', { operations }),
    saveSettings: patch => request('settings', { patch }),
    replace: (backup, expectedSnapshot) => request('replace', { backup, expectedSnapshot }),
    backup: () => request('backup'),
    itunesStatus: () => request('itunes-status'),
    cacheLibrary: (op, values = {}) => request('library-cache', { op, ...values }),
    applyItunes: values => request('itunes-apply', values),
    revertItunes: values => request('itunes-revert', values)
  });
})();
