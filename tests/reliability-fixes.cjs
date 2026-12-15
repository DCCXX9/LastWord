const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { mockExtension, loadScripts } = require('./harness.cjs');
const root = path.resolve(__dirname, '..');

(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: ['--no-sandbox']
  });
  try {
    // 1. SPA pushState sync for Redirect Protection + double-escaped '+' and '/' casing + no pop on in-scope nav.
    {
      const page = await browser.newPage();
      await page.route('https://www.last.fm/**', r => r.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><header><a id="shared-artist" href="/music/AC%252FDC">AC/DC</a></header>
          <main class="col-main">
            <a id="plus-artist" href="/music/Florence+%252B+the+Machine">Florence + the Machine</a>
            <a id="slash-track" href="/music/AC%252FDC/_/Back+%252F+Black">Back / Black</a>
            <a id="plus-track" href="/music/Florence+%252B+the+Machine/_/Dog+%252B+Days">Dog + Days</a>
          </main>`
      }));
      // Start on /home (outside redirect protection & casing scope).
      await page.goto('https://www.last.fm/home');
      const rules = {
        artists: {
          '["ac/dc"]': { from: 'AC/DC', to: 'ac/dc' },
          '["florence + the machine"]': { from: 'Florence + the Machine', to: 'FLORENCE + THE MACHINE' }
        },
        albums: {},
        tracks: {
          '["ac/dc","back / black"]': { from: 'Back / Black', to: 'BACK / BLACK', artist: 'AC/DC' },
          '["florence + the machine","dog + days"]': { from: 'Dog + Days', to: 'dog + days', artist: 'Florence + the Machine' }
        },
        albumArtists: {}
      };
      await mockExtension(page, { settings: { username: 'DCCXX', infiniteScroll: false, redirectProtection: true }, rules }, { artworkLookups: false });
      await loadScripts(page, ['rules.js', 'store.js', 'adapter.js', 'redirects.js', 'content.js']);
      await page.waitForTimeout(80);
      assert.equal(await page.locator('#shared-artist').getAttribute('href'), '/music/AC%252FDC', 'out of scope on /home');
      assert.equal(await page.locator('#shared-artist').textContent(), 'AC/DC', 'native casing on /home');

      // SPA pushState into own profile (no full reload).
      await page.evaluate(() => {
        history.pushState({}, '', '/user/DCCXX/library');
        document.querySelector('main').append(document.createElement('span'));
      });
      await page.waitForFunction(() =>
        document.querySelector('#shared-artist').textContent === 'ac/dc' &&
        document.querySelector('#shared-artist').getAttribute('href').includes('/+noredirect/'));
      assert.equal(await page.locator('#plus-artist').textContent(), 'FLORENCE + THE MACHINE', 'double-escaped + artist recased');
      assert.equal(await page.locator('#slash-track').textContent(), 'BACK / BLACK', 'double-escaped / artist & track recased');
      assert.equal(await page.locator('#plus-track').textContent(), 'dog + days', 'double-escaped + artist & track recased');

      // Navigating within own profile must not temporarily revert shared header casing.
      await page.evaluate(() => {
        window.sawNative = false;
        const target = document.querySelector('#shared-artist');
        new MutationObserver(() => { if (target.textContent === 'AC/DC') window.sawNative = true; })
          .observe(target, { childList: true, characterData: true, subtree: true });
        history.pushState({}, '', '/user/DCCXX/library/artists');
        document.querySelector('main').append(document.createElement('span'));
      });
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => window.sawNative), false, 'in-scope SPA nav must not flash native casing');
      assert.equal(await page.locator('#shared-artist').textContent(), 'ac/dc');
      await page.close();
    }

    // 2. Resilient infinite scroll: extra placeholder table on page 1 omitted on page 2 + date_preset=ALL mismatch.
    {
      const page = await browser.newPage();
      const page1 = `<main class="col-main">
        <table class="chartlist chartlist__placeholder"><tbody><tr class="chartlist-row"><td>Loading</td></tr></tbody></table>
        <table class="chartlist"><tbody><tr class="chartlist-row"><td style="height:32px">Track 1</td></tr></tbody></table>
        <nav class="pagination"><a class="pagination-next" href="?date_preset=ALL&page=2">Next</a></nav></main>`;
      const page2 = `<main class="col-main">
        <table class="chartlist"><tbody><tr class="chartlist-row"><td style="height:32px">Track 2</td></tr></tbody></table></main>`;
      await page.route('https://www.last.fm/**', r => {
        const u = new URL(r.request().url());
        return r.fulfill({ contentType: 'text/html', body: u.searchParams.get('page') === '2' ? page2 : page1 });
      });
      await page.goto('https://www.last.fm/user/DCCXX/library/tracks');
      await mockExtension(page, { settings: { username: 'DCCXX', infiniteScroll: true } }, { artworkLookups: false });
      await loadScripts(page, ['rules.js', 'store.js', 'adapter.js', 'pages.js', 'content.js']);
      await page.waitForFunction(() => document.querySelectorAll('table.chartlist:not(.chartlist__placeholder) tr.chartlist-row').length === 2);
      assert.equal(await page.locator('.lfm-scroll-status').count(), 0, 'completed resilient scroll removes notice');
      await page.close();
    }

    // 3. Compilation album artist rule key + no false error toast on unrecognized normal Last.fm form.
    {
      const page = await browser.newPage();
      await page.route('https://www.last.fm/**', r => r.fulfill({
        contentType: 'text/html',
        body: `<!doctype html>
          <div class="popup_content">
            <form id="track-form" method="post" action="/user/DCCXX/library/edit-track" data-modal-form>
              <input name="artist_name_original" value="Track Artist"><input name="artist_name" value="Track Artist">
              <input name="track_name_original" value="Song"><input name="track_name" value="Song">
              <input name="album_name_original" value="COMPILATION"><input name="album_name" value="Compilation">
              <input name="album_artist_name_original" value="Various Artists"><input name="album_artist_name" value="Various Artists">
              <button type="submit">Save edit</button>
            </form>
            <form id="unknown-form" method="post" action="/user/DCCXX/library/edit-track" data-modal-form>
              <input name="weird_field" value="abc">
              <button type="submit">Save edit</button>
            </form>
          </div>`
      }));
      await page.goto('https://www.last.fm/user/DCCXX/library');
      const worker = await mockExtension(page, { settings: { username: 'DCCXX', infiniteScroll: false } }, { artworkLookups: false });
      await page.evaluate(() => document.addEventListener('submit', e => { e.preventDefault(); window.nativeSubmits = (window.nativeSubmits || 0) + 1; }));
      await loadScripts(page, ['rules.js', 'store.js', 'adapter.js', 'native-edit.js']);
      await page.locator('#track-form [data-lfm-save-casing]').click();
      await page.waitForFunction(() => document.querySelector('[data-lfm-local-toast][data-kind="success"]'));
      assert.equal(worker.data.rules.albums['["various artists","compilation"]']?.to, 'Compilation',
        'album casing rule in track edit uses album_artist_name when present');
      assert.equal(worker.data.rules.albums['["track artist","compilation"]'], undefined);

      // Submitting an unrecognized Last.fm form passes through silently with no false error toast.
      await page.evaluate(() => document.querySelector('[data-lfm-local-toast]')?.remove());
      await page.locator('#unknown-form').evaluate(f => f.requestSubmit());
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => window.nativeSubmits), 1);
      assert.equal(await page.locator('[data-lfm-local-toast]').count(), 0, 'unrecognized normal form shows no false error toast');
      await page.close();
    }

    // 4. Manage Preferences pagination (250 artists -> 100/page, 3 pages, fast search).
    {
      const page = await browser.newPage();
      await page.goto('about:blank');
      await page.setContent(fs.readFileSync(path.join(root, 'preferences.html'), 'utf8').replace(/<script[^>]*><\/script>/g, ''));
      const artists = {};
      for (let i = 1; i <= 250; i++) {
        const name = `Artist ${String(i).padStart(3, '0')}`;
        artists[JSON.stringify([name.toLowerCase()])] = { from: name, to: name.toUpperCase() };
      }
      await mockExtension(page, { settings: { username: 'DCCXX', infiniteScroll: true }, rules: { artists, albums: {}, tracks: {}, albumArtists: {} } });
      await loadScripts(page, ['rules.js', 'store.js', 'preferences.js']);
      await page.waitForFunction(() => document.querySelectorAll('#rules-artists tr').length === 100);
      assert.equal(await page.locator('#pages-artists').isHidden(), false);
      assert.equal(await page.locator('#page-label-artists').textContent(), 'Page 1 of 3');
      await page.locator('#pages-artists [data-page-next]').click();
      await page.waitForFunction(() => document.querySelector('#page-label-artists').textContent === 'Page 2 of 3');
      assert.equal(await page.locator('#rules-artists tr').count(), 100);
      await page.locator('#pages-artists [data-page-next]').click();
      await page.waitForFunction(() => document.querySelector('#page-label-artists').textContent === 'Page 3 of 3');
      assert.equal(await page.locator('#rules-artists tr').count(), 50);
      await page.locator('#search').fill('Artist 249');
      assert.equal(await page.locator('#rules-artists tr').count(), 1);
      assert.equal(await page.locator('#pages-artists').isHidden(), true);
      await page.close();
    }

    // 5. Options: artworkLookups checkbox defaults checked, saves toggle, and backup import accepts >10 MB file.
    {
      const page = await browser.newPage();
      await page.goto('about:blank');
      await page.setContent(fs.readFileSync(path.join(root, 'options.html'), 'utf8').replace(/<script[^>]*><\/script>/g, ''));
      const worker = await mockExtension(page, { settings: { username: 'DCCXX', infiniteScroll: true }, rules: { artists: {}, albums: {}, tracks: {}, albumArtists: {} } });
      await loadScripts(page, ['rules.js', 'store.js', 'options.js']);
      await page.waitForFunction(() => document.querySelector('#username').value === 'DCCXX');
      assert.equal(await page.locator('#artwork-lookups').isChecked(), true, 'artwork lookups checkbox defaults to ON');
      await page.locator('#artwork-lookups').uncheck();
      await page.locator('#save-settings').click();
      await page.waitForFunction(() => window.saved.settings.artworkLookups === false);
      assert.equal(worker.data.settings.artworkLookups, false);

      // Build an >11 MB valid backup JSON (with padding in extraStorage) to prove the old 10 MB cap is lifted.
      const largeBackup = {
        version: 1,
        settings: { username: 'DCCXX', infiniteScroll: true, redirectProtection: true, artworkLookups: true },
        rules: { artists: { '["bladee"]': { from: 'Bladee', to: 'BLADEE' } }, albums: {}, tracks: {}, albumArtists: {} },
        extraStorage: { largePad: 'x'.repeat(11 * 1024 * 1024) }
      };
      const buf = Buffer.from(JSON.stringify(largeBackup));
      assert.ok(buf.length > 10 * 1024 * 1024);
      await page.locator('#import-file').setInputFiles({ name: 'big-backup.json', mimeType: 'application/json', buffer: buf });
      await page.locator('#import-preview').waitFor({ state: 'visible' });
      assert.match(await page.locator('#import-summary').textContent(), /1 display preferences for DCCXX/);
      await page.close();
    }

    console.log('PASS: SPA nav sync, + and / casing, resilient scroll, compilation album artist, Preferences pagination, artwork toggle and >10 MB backup import');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
