const { chromium } = require('playwright-core');
const { verifySamples } = require('./verify-samples.cjs');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const { mkdirSync, readFileSync } = require('node:fs');
const assert = require('node:assert/strict');

async function verify() {
  const output = resolve('out/web-check');
  mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.MUSICBOXMC_BROWSER || 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('request', (request) => {
      if (/^https?:/.test(request.url())) errors.push('Unexpected network request: ' + request.url());
    });
    await page.context().setOffline(true);
    const get = (selector) => page.locator(selector);
    const text = (selector) => get(selector).textContent();
    const waitReady = async (count) => {
      await page.waitForFunction(
        (n) => {
          const status = document.querySelector('#stats')?.textContent || '';
          return status.startsWith(n + ' 音符盒') && !document.querySelector('#advanced')?.disabled;
        },
        count,
        { timeout: 15000 },
      );
      assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false);
    };
    const download = async (trigger, filename) => {
      const [item] = await Promise.all([page.waitForEvent('download'), trigger()]);
      const path = resolve(output, filename);
      await item.saveAs(path);
      return { item, path, bytes: readFileSync(path) };
    };
    const verifyLitematic = (path) => {
      const report = execFileSync('java', ['test/fixtures/VerifyLitematic.java', path], {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
      });
      assert.match(report, /Version=6\b/);
      assert.match(report, /MinecraftDataVersion=3700\b/);
      return report;
    };

    const url = pathToFileURL(resolve('out/web/index.html')).href;
    // Verify Item 23: no eager Blob URL creation during cold startup.
    await page.addInitScript(() => {
      const origCreate = URL.createObjectURL.bind(URL);
      window.__blobUrlCreates = 0;
      URL.createObjectURL = (...args) => {
        window.__blobUrlCreates++;
        return origCreate(...args);
      };
    });
    await verifySamples(page, () => page.goto(url));
    assert.equal(await page.evaluate(() => window.__blobUrlCreates), 0);
    assert.match(await text('.platformBadge'), /Minecraft Java 版.*Litematica/);

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.click('#demo');
    await waitReady(95);
    assert.match(await text('#subline'), /红石音乐/);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1),
      true,
    );
    await page.screenshot({ path: resolve(output, 'quick.png'), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 900 });

    await page.click('#btnOpenSettings');
    await get('#preferences[open]').waitFor();
    assert.equal(await get('#closeSettings').isVisible(), true);
    assert.match(await text('#aboutVersion'), /^0\.5\.\d+$/);
    await download(() => get('#score').click(), 'demo.mid').then(({ bytes }) =>
      assert.deepEqual(bytes, readFileSync('test/fixtures/redstone-overture.mid')),
    );
    await download(() => get('#settingsPack').click(), 'pack.zip').then(({ bytes }) =>
      assert.deepEqual(bytes, readFileSync('assets/musicboxmc-piano-pack-1.20.4.zip')),
    );
    await download(() => get('#downloadSource').click(), 'source.tar.gz').then(({ bytes }) =>
      assert.equal(bytes.length > 1000 && bytes[0] === 0x1f && bytes[1] === 0x8b, true),
    );
    await page.click('#closeSettings');
    await get('#preferences[open]').waitFor({ state: 'hidden' });

    await page.click('#quickExport');
    await get('#review[open]').waitFor();
    const projected = await download(() => get('#reviewSave').click(), 'demo.litematic');
    assert.match(projected.item.suggestedFilename(), /\.litematic$/);
    const demoReport = verifyLitematic(projected.path);
    assert.match(demoReport, /minecraft:note_block/);
    await get('#steps[open]').waitFor();
    await page.click('#stepsDone');

    await page.click('#newScore');
    await page.waitForFunction(() => document.body.classList.contains('sketch'));
    assert.equal(await get('#penSteps [data-step="1"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await text('#stepDuration'), '0.1 秒');
    await page.click('#pencil');
    const canvas = await get('#grid').boundingBox();
    if (!canvas) throw new Error('Editor canvas is missing');
    const x = canvas.x + canvas.width / 4;
    const y = canvas.y + (canvas.height + 26) / 2;
    await page.mouse.move(x, y);
    await get('#inkTip:not(.wait):visible').waitFor();
    await page.mouse.click(x, y);
    await waitReady(1);
    await page.waitForFunction(() => document.getElementById('pulseInfo')?.dataset.verified === 'true');
    const project = await download(() => get('#saveProject').click(), 'blank.musicbox');
    const document = JSON.parse(project.bytes.toString('utf8'));
    assert.equal(document.spacing, 1);
    assert.equal(document.notes.length, 1);
    await get('#file').setInputFiles(project.path);
    await waitReady(1);
    await page.waitForFunction(() => document.getElementById('pulseInfo')?.dataset.verified === 'true');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false);
    await page.screenshot({ path: resolve(output, 'mobile.png'), fullPage: true });
    assert.deepEqual(errors, []);

    // Verify touch-device full flow across 390x844, 320x640, and 844x390 (hasTouch: true):
    // direct hit-testing before tapping, collapse/expand, note edit, export + Java verify, pack & source download.
    const assertDirectlyTappable = async (targetPage, selector, contextLabel) => {
      const info = await targetPage.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return { ok: false, reason: 'missing' };
        const r = el.getBoundingClientRect();
        const inViewport =
          r.width >= 20 &&
          r.height >= 20 &&
          r.left >= -0.5 &&
          r.top >= -0.5 &&
          r.right <= window.innerWidth + 0.5 &&
          r.bottom <= window.innerHeight + 0.5;
        const hit = inViewport ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
        const unoccluded = Boolean(hit && (hit === el || el.contains(hit)));
        return {
          ok: inViewport && unoccluded,
          inViewport,
          unoccluded,
          box: {
            left: Math.round(r.left),
            top: Math.round(r.top),
            right: Math.round(r.right),
            bottom: Math.round(r.bottom),
            width: Math.round(r.width),
            height: Math.round(r.height),
          },
          hit: hit ? `${hit.tagName}#${hit.id}` : null,
        };
      }, selector);
      assert.equal(
        info.ok,
        true,
        `${contextLabel} ${selector} not directly tappable: ${JSON.stringify(info)}`,
      );
      return info.box;
    };

    const touchCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      acceptDownloads: true,
    });
    await touchCtx.setOffline(true);
    const touchPage = await touchCtx.newPage();
    const touchErrors = [];
    touchPage.on('pageerror', (error) => touchErrors.push(error.message));
    touchPage.on('console', (message) => {
      if (message.type() === 'error') touchErrors.push(message.text());
    });
    const touchDownload = async (trigger, filename) => {
      const [item] = await Promise.all([touchPage.waitForEvent('download'), trigger()]);
      const path = resolve(output, filename);
      await item.saveAs(path);
      return { item, path, bytes: readFileSync(path) };
    };
    await touchPage.goto(url);
    await assertDirectlyTappable(touchPage, '#demo', '390x844 quick');
    await touchPage.locator('#demo').tap();
    await touchPage.waitForFunction(
      () =>
        (document.querySelector('#stats')?.textContent || '').startsWith('95 音符盒') &&
        !document.querySelector('#advanced')?.disabled &&
        document.getElementById('pulseInfo')?.dataset.verified === 'true',
      null,
      { timeout: 15000 },
    );
    assert.equal(await touchPage.evaluate(() => document.body.scrollWidth > innerWidth), false);
    await touchPage.locator('#quickMute').tap();
    assert.equal(await touchPage.locator('#quickVolume').inputValue(), '0');
    await touchPage.locator('#quickMute').tap();
    await touchPage.locator('#prefsBtn').tap();
    await touchPage.locator('#mixer[open]').waitFor();
    await touchPage.locator('#resetPrefs').scrollIntoViewIfNeeded();
    assert.equal(await touchPage.locator('#resetPrefs').isVisible(), true);
    await touchPage.locator('#dismiss').tap();
    await touchPage.locator('#advanced').tap();
    await touchPage.locator('#mobileAsideToggle').waitFor({ state: 'visible' });

    const m390Exp = await touchPage.evaluate(() => ({
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      headerOverflow:
        document.querySelector('header').scrollWidth > document.querySelector('header').clientWidth + 1,
      area: document.getElementById('area').getBoundingClientRect().toJSON(),
    }));
    assert.equal(m390Exp.scrollH <= m390Exp.innerH + 1, true);
    assert.equal(m390Exp.headerOverflow, false);
    assert.equal(m390Exp.area.height >= 220, true);
    const expToggleBox = await assertDirectlyTappable(touchPage, '#mobileAsideToggle', '390x844 expanded');
    const expExportBox = await assertDirectlyTappable(touchPage, '#export', '390x844 expanded');
    await assertDirectlyTappable(touchPage, '#btnOpenSettings', '390x844 expanded');
    await touchPage.screenshot({ path: resolve(output, 'touch-390-expanded.png') });

    // Collapse & expand via real touch taps without scrolling.
    await touchPage.locator('#mobileAsideToggle').tap();
    const m390Col = await touchPage.evaluate(() => ({
      collapsed: document.querySelector('aside')?.classList.contains('collapsed'),
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      area: document.getElementById('area').getBoundingClientRect().toJSON(),
    }));
    assert.equal(m390Col.collapsed, true);
    assert.equal(m390Col.scrollH <= m390Col.innerH + 1, true);
    assert.equal(m390Col.area.height >= 420, true);
    const colToggleBox = await assertDirectlyTappable(touchPage, '#mobileAsideToggle', '390x844 collapsed');
    await touchPage.screenshot({ path: resolve(output, 'touch-390-collapsed.png') });
    await touchPage.locator('#mobileAsideToggle').tap();
    assert.equal(
      await touchPage.evaluate(() => document.querySelector('aside')?.classList.contains('collapsed')),
      false,
    );

    // Real touch edit, export (.litematic + Java check), resource pack & source tarball downloads!
    await touchPage.locator('#trackList .laneItem').first().tap();
    await touchPage.locator('#up').waitFor({ state: 'visible' });
    await touchPage.locator('#up').tap();
    await touchPage.locator('#back').tap();
    await touchPage.waitForFunction(() => document.getElementById('pulseInfo')?.dataset.verified === 'true');
    await assertDirectlyTappable(touchPage, '#export', '390x844 before export');
    await touchPage.locator('#export').tap();
    const touchLit = await touchDownload(async () => {
      if (await touchPage.locator('#review[open]').isVisible()) await touchPage.locator('#reviewSave').tap();
    }, 'touch-demo.litematic');
    verifyLitematic(touchLit.path);
    await touchPage.locator('#steps[open]').waitFor();
    await touchPage.locator('#stepsDone').tap();

    await assertDirectlyTappable(touchPage, '#btnOpenSettings', '390x844 settings');
    await touchPage.locator('#btnOpenSettings').tap();
    await touchPage.locator('#preferences[open]').waitFor();
    await touchDownload(() => touchPage.locator('#settingsPack').tap(), 'touch-pack.zip').then(({ bytes }) =>
      assert.deepEqual(bytes, readFileSync('assets/musicboxmc-piano-pack-1.20.4.zip')),
    );
    await touchPage.locator('#downloadSource').scrollIntoViewIfNeeded();
    await touchDownload(() => touchPage.locator('#downloadSource').tap(), 'touch-source.tar.gz').then(
      ({ bytes }) => assert.equal(bytes.length > 1000 && bytes[0] === 0x1f && bytes[1] === 0x8b, true),
    );
    await touchPage.locator('#closeSettings').tap();

    // 320x640 narrow touch viewport check.
    await touchPage.setViewportSize({ width: 320, height: 640 });
    await touchPage.waitForTimeout(150);
    const m320 = await touchPage.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      scrollH: document.documentElement.scrollHeight,
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      headerScrollW: document.querySelector('header').scrollWidth,
      headerClientW: document.querySelector('header').clientWidth,
      area: document.getElementById('area').getBoundingClientRect().toJSON(),
    }));
    assert.equal(m320.scrollW <= m320.innerW + 1 && m320.scrollH <= m320.innerH + 1, true);
    assert.equal(m320.headerScrollW <= m320.headerClientW + 1, true);
    assert.equal(m320.area.height >= 160, true);
    const m320ExportBox = await assertDirectlyTappable(touchPage, '#export', '320x640');
    await assertDirectlyTappable(touchPage, '#btnOpenSettings', '320x640');
    await assertDirectlyTappable(touchPage, '#mobileAsideToggle', '320x640');
    await touchPage.screenshot({ path: resolve(output, 'touch-320.png') });

    // 844x390 landscape touch viewport check.
    await touchPage.setViewportSize({ width: 844, height: 390 });
    await touchPage.waitForTimeout(150);
    const m844 = await touchPage.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      scrollH: document.documentElement.scrollHeight,
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      area: document.getElementById('area').getBoundingClientRect().toJSON(),
    }));
    assert.equal(m844.scrollW <= m844.innerW + 1 && m844.scrollH <= m844.innerH + 1, true);
    assert.equal(m844.area.height >= 170, true);
    await assertDirectlyTappable(touchPage, '#export', '844x390');
    await assertDirectlyTappable(touchPage, '#btnOpenSettings', '844x390');
    await assertDirectlyTappable(touchPage, '#panelToggle', '844x390');
    await touchPage.screenshot({ path: resolve(output, 'touch-844x390.png') });

    // Rotation A: hide panel at 844x390 -> rotate to 390x844 -> bottom-sheet toggle directly tappable.
    await touchPage.locator('#panelToggle').tap();
    await touchPage.setViewportSize({ width: 390, height: 844 });
    await touchPage.waitForTimeout(120);
    await assertDirectlyTappable(touchPage, '#mobileAsideToggle', 'rotate 844x390->390x844');
    await touchPage.screenshot({ path: resolve(output, 'touch-rotate-390.png') });
    await touchPage.locator('#mobileAsideToggle').tap();

    // Rotation B: collapse at 390x844 -> rotate to 667x375 -> #panelToggle restores populated sidebar.
    await touchPage.locator('#mobileAsideToggle').tap();
    await touchPage.setViewportSize({ width: 667, height: 375 });
    await touchPage.waitForTimeout(120);
    await assertDirectlyTappable(touchPage, '#panelToggle', 'rotate 390x844->667x375');
    await touchPage.screenshot({ path: resolve(output, 'touch-rotate-667.png') });
    await touchPage.locator('#panelToggle').tap();
    await touchPage.waitForTimeout(80);
    await touchPage.locator('#sideReport').scrollIntoViewIfNeeded();
    await assertDirectlyTappable(touchPage, '#sideReport', '667x375 expanded sidebar');

    // Narrow landscape 568x320, 640x360 and short narrow window 540x360.
    for (const vp of [
      { width: 568, height: 320 },
      { width: 640, height: 360 },
    ]) {
      await touchPage.setViewportSize(vp);
      await touchPage.waitForTimeout(120);
      await assertDirectlyTappable(touchPage, '#panelToggle', `${vp.width}x${vp.height}`);
      await assertDirectlyTappable(touchPage, '#export', `${vp.width}x${vp.height}`);
      await assertDirectlyTappable(touchPage, '#play', `${vp.width}x${vp.height}`);
    }
    await touchPage.setViewportSize({ width: 568, height: 320 });
    await touchPage.waitForTimeout(80);
    await touchPage.screenshot({ path: resolve(output, 'touch-568x320.png') });

    await touchPage.setViewportSize({ width: 540, height: 360 });
    await touchPage.waitForTimeout(120);
    await assertDirectlyTappable(touchPage, '#mobileAsideToggle', '540x360');
    await assertDirectlyTappable(touchPage, '#export', '540x360');
    await assertDirectlyTappable(touchPage, '#play', '540x360');
    await assertDirectlyTappable(touchPage, '#scrub', '540x360');
    await touchPage.screenshot({ path: resolve(output, 'touch-540x360.png') });

    console.log(
      `Touch metrics: 390x844 exp(area=${Math.round(m390Exp.area.width)}x${Math.round(m390Exp.area.height)}, scrollH=${m390Exp.scrollH}, toggleY=${expToggleBox.top}..${expToggleBox.bottom}, exportX=${expExportBox.left}..${expExportBox.right}), ` +
        `390x844 col(area=${Math.round(m390Col.area.width)}x${Math.round(m390Col.area.height)}, scrollH=${m390Col.scrollH}, toggleY=${colToggleBox.top}..${colToggleBox.bottom}), ` +
        `320x640(area=${Math.round(m320.area.width)}x${Math.round(m320.area.height)}, exportX=${m320ExportBox.left}..${m320ExportBox.right}), ` +
        `844x390(area=${Math.round(m844.area.width)}x${Math.round(m844.area.height)}, scrollH=${m844.scrollH})`,
    );
    await touchPage.close();
    await touchCtx.close();
    assert.deepEqual(touchErrors, []);
    await page.close();
    console.log(
      'Offline web launch, lazy assets, sample, settings, 16-instrument pack, checked export, 1-tick editor, project reopen, 1366x768, 390x844, 320x640, and 844x390 touch flow passed.',
    );
  } finally {
    await browser.close();
  }
}

verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
