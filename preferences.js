(() => {
  'use strict';
  const R = globalThis.LastfmRules, S = globalThis.LastfmStore;
  const $ = id => document.getElementById(id);
  const groups = ['artists', 'albums', 'tracks'];
  const labels = { artists: 'Artist', albums: 'Album', tracks: 'Song', albumArtists: 'Album artist' };
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const groupFor = type => type === 'albumArtists' ? 'artists' : type;
  const same = (a, b) => a === b || !!a && !!b &&
    a.from === b.from && a.to === b.to && a.artist === b.artist && a.exact === b.exact;
  const tie = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const PAGE_SIZE = 100;
  let snapshot = { rules: R.empty(), settings: S.DEFAULT_SETTINGS };
  let editing = null, deleted = null, saving = false;
  let indexedRules = null, indexedByGroup = { artists: [], albums: [], tracks: [] };
  const groupPages = { artists: 1, albums: 1, tracks: 1 };

  function buildIndex() {
    if (indexedRules === snapshot.rules) return;
    indexedRules = snapshot.rules;
    const byGroup = { artists: [], albums: [], tracks: [] };
    for (const type of R.TYPES) {
      const group = groupFor(type);
      const typeTerms = R.normalize(labels[type]) + (type === 'tracks' ? '\n' + 'track' : '');
      for (const [id, rule] of Object.entries(snapshot.rules[type])) {
        const haystack = typeTerms + '\n' + R.normalize(rule.from) + '\n' +
          R.normalize(rule.to) + '\n' + R.normalize(rule.artist || '');
        byGroup[group].push({ type, id, rule, haystack });
      }
    }
    for (const group of groups) byGroup[group].sort(sortRows);
    indexedByGroup = byGroup;
  }

  function message(text, error = false) {
    $('message').textContent = text;
    $('message').dataset.tone = error ? 'error' : 'success';
  }
  function button(text, action, className = '') {
    const node = document.createElement('button');
    node.type = 'button'; node.textContent = text; node.className = className;
    node.disabled = saving;
    node.addEventListener('click', action); return node;
  }
  function cell(row, value) { const node = row.insertCell(); node.textContent = value; return node; }
  function focusRule(type, id, action = 'Edit') {
    const row = [...document.querySelectorAll('#rules tbody tr')].find(node => node.dataset.type === type && node.dataset.id === id);
    const control = row && [...row.querySelectorAll('button')].find(node => node.textContent === action && !node.disabled);
    (control || $('search')).focus();
  }
  function sortRows(a, b) {
    const aGroup = groupFor(a.type), bGroup = groupFor(b.type);
    return groups.indexOf(aGroup) - groups.indexOf(bGroup) ||
      (aGroup === 'artists' ? 0 : collator.compare(a.rule.artist || '', b.rule.artist || '')) ||
      collator.compare(a.rule.to, b.rule.to) || tie(a.rule.from, b.rule.from) ||
      tie(a.rule.artist || '', b.rule.artist || '') || tie(a.type, b.type) || tie(a.id, b.id);
  }
  function editCell(preferred, actions, type, id) {
    preferred.replaceChildren();
    const input = document.createElement('input');
    input.id = 'preferred-edit'; input.type = 'text'; input.maxLength = 500;
    input.disabled = saving;
    input.value = editing.value; input.setAttribute('aria-label', 'Preferred name for ' + editing.original.from);
    input.addEventListener('input', () => { editing.value = input.value; });
    const conflict = !same(snapshot.rules[type][id], editing.original);
    const save = button('Save', saveEdit, 'primary'); save.disabled = conflict || saving;
    const cancel = button('Cancel', () => { editing = null; redraw(); focusRule(type, id); message('Edit cancelled.'); });
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); save.click(); }
      if (event.key === 'Escape') cancel.click();
    });
    preferred.append(input); actions.append(save, cancel);
    if (conflict) {
      const note = document.createElement('p'); note.className = 'conflict';
      note.textContent = 'Changed in another tab. Your draft is kept; cancel to load the latest preference.';
      preferred.append(note);
    }
  }
  function redraw(focusEdit = false) {
    buildIndex();
    const hadFocus = document.activeElement?.id === 'preferred-edit';
    const selection = hadFocus ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    const focusedRow = document.activeElement?.closest('#rules tr');
    const action = focusedRow && document.activeElement.tagName === 'BUTTON'
      ? { ...focusedRow.dataset, name: document.activeElement.textContent } : null;
    const query = R.normalize($('search').value), filter = $('type-filter').value;
    const totals = { artists: 0, albums: 0, tracks: 0 }, shown = { ...totals };
    for (const group of groups) {
      const tbody = $('rules-' + group);
      tbody.replaceChildren();
      let list = indexedByGroup[group];
      totals[group] = list.length;
      // Keep a dirty edit visible if another tab removed its preference.
      if (editing && groupFor(editing.type) === group && !snapshot.rules[editing.type][editing.id]) {
        list = [...list, { type: editing.type, id: editing.id, rule: editing.original, haystack: '' }];
        list.sort(sortRows);
      }
      const matched = [];
      let editIndex = -1;
      for (const entry of list) {
        const active = editing?.id === entry.id && editing?.type === entry.type;
        if (!active && ((filter && group !== filter) || (query && !entry.haystack.includes(query)))) continue;
        if (active) editIndex = matched.length;
        matched.push(entry);
      }
      shown[group] = matched.length;
      const totalPages = Math.max(1, Math.ceil(matched.length / PAGE_SIZE));
      if (editIndex >= 0) groupPages[group] = Math.floor(editIndex / PAGE_SIZE) + 1;
      groupPages[group] = Math.min(Math.max(1, groupPages[group]), totalPages);
      const start = (groupPages[group] - 1) * PAGE_SIZE;
      const fragment = document.createDocumentFragment();
      for (const { type, id, rule } of matched.slice(start, start + PAGE_SIZE)) {
        const active = editing?.id === id && editing?.type === type;
        const row = document.createElement('tr'); row.dataset.type = type; row.dataset.id = id;
        cell(row, labels[type]); cell(row, rule.from);
        const preferred = cell(row, rule.to);
        cell(row, rule.artist || '—');
        const actions = cell(row, ''); actions.className = 'row-actions';
        if (active) { row.className = 'editing'; editCell(preferred, actions, type, id); }
        else actions.append(button('Edit', () => {
          editing = { type, id, original: structuredClone(rule), value: rule.to }; redraw(true);
        }), button('Delete', () => removeRule(type, id, rule), 'danger'));
        fragment.append(row);
      }
      tbody.append(fragment);
      const nav = $('pages-' + group);
      if (nav) {
        nav.hidden = totalPages <= 1;
        const label = $('page-label-' + group);
        if (label) label.textContent = `Page ${groupPages[group].toLocaleString()} of ${totalPages.toLocaleString()}`;
        const prev = nav.querySelector('[data-page-prev]');
        const next = nav.querySelector('[data-page-next]');
        if (prev) prev.disabled = saving || groupPages[group] <= 1;
        if (next) next.disabled = saving || groupPages[group] >= totalPages;
      }
      $('group-' + group).hidden = shown[group] === 0;
      $('count-' + group).textContent = shown[group].toLocaleString() + ' shown · ' + totals[group].toLocaleString() + ' total';
    }
    const total = Object.values(totals).reduce((sum, n) => sum + n, 0);
    const visible = Object.values(shown).reduce((sum, n) => sum + n, 0);
    $('count').textContent = total.toLocaleString() + (total === 1 ? ' preference' : ' preferences') + ' · ' + visible.toLocaleString() + ' shown';
    $('empty').hidden = visible > 0;
    $('empty').textContent = total ? 'No preferences match your search.' : 'No preferences yet. Edit a display name in your Last.fm library to add one.';
    $('undo').disabled = saving || !deleted;
    if (focusEdit || hadFocus) {
      const input = $('preferred-edit'); input?.focus();
      if (selection) input?.setSelectionRange(...selection); else if (focusEdit) input?.select();
    } else if (action && !saving) focusRule(action.type, action.id, action.name);
  }
  function accept(next) {
    snapshot = next; $('profile-status').textContent = 'Profile: ' + next.settings.username; redraw();
  }
  async function saveEdit() {
    if (!editing || saving) return;
    const { type, id, original, value } = editing;
    const returnFocus = !!document.activeElement?.closest('#rules tr');
    saving = true; redraw();
    try {
      const next = await S.mutate([{ op: 'put', type, from: original.from, to: value,
        artist: original.artist || '', expected: original }]);
      editing = null; accept(next); message('Display preference saved.');
    } catch (error) { message(error.message, true); }
    finally {
      saving = false; redraw();
      if (returnFocus && document.activeElement === document.body) {
        if (editing) $('preferred-edit')?.focus(); else focusRule(type, id);
      }
    }
  }
  async function removeRule(type, id, rule) {
    if (saving) return;
    const returnFocus = !!document.activeElement?.closest('#rules tr');
    let removed = false;
    saving = true; redraw();
    try {
      const next = await S.mutate([{ op: 'delete', type, id, expected: rule }]);
      deleted = { type, id, rule }; removed = true; accept(next);
      $('undo-label').textContent = 'Deleted “' + rule.to + '”.'; $('undo-area').hidden = false;
      message('Preference deleted. You can undo the last deletion.');
    } catch (error) { message(error.message, true); }
    finally {
      saving = false; redraw();
      if (returnFocus && document.activeElement === document.body) {
        if (removed) $('undo').focus(); else focusRule(type, id, 'Delete');
      }
    }
  }
  $('undo').addEventListener('click', async () => {
    if (!deleted || saving) return;
    const target = deleted, returnFocus = document.activeElement === $('undo');
    saving = true; redraw();
    try {
      const next = await S.mutate([{ op: 'restore', ...target, expected: null }]);
      deleted = null; $('undo-area').hidden = true; accept(next); message('Preference restored.');
    } catch (error) { message(error.message, true); }
    finally {
      saving = false; redraw();
      if (returnFocus && document.activeElement === document.body) focusRule(target.type, target.id);
    }
  });
  const resetPages = () => { for (const group of groups) groupPages[group] = 1; };
  for (const group of groups) {
    $('pages-' + group)?.querySelector('[data-page-prev]')?.addEventListener('click', () => { groupPages[group]--; redraw(); });
    $('pages-' + group)?.querySelector('[data-page-next]')?.addEventListener('click', () => { groupPages[group]++; redraw(); });
  }
  $('search').addEventListener('input', () => { resetPages(); redraw(); });
  $('type-filter').addEventListener('change', () => { resetPages(); redraw(); });
  S.subscribe(accept);
  S.readDisplay().then(accept).catch(error => message(error.message, true));
})();
