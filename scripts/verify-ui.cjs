const { chromium } = require('playwright-core');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { Midi } = require('@tonejs/midi');
const { requireFreshService } = require('./fresh-dist.cjs');
const { serveRenderer } = require('./serve-renderer.cjs');

/**
 * End-to-end visual and behavioral verification for the current Studio UI.
 *
 * Refuses to run against stale dist/ via `requireFreshService()`, serves the real
 * renderer with production CSP and real Web Workers, walks landing -> quick play ->
 * mixer -> review -> editor -> sketch/wire -> export -> mobile layout, captures
 * screenshots into `out/ui-shots/`, and fails loudly on any overflow or console error.
 */
function buildWideFixture(directory) {
  const midi = new Midi();
  midi.header.setTempo(120);

  const piano = midi.addTrack();
  piano.name = 'Right Hand Piano';
  piano.instrument.number = 0;
  [60, 72, 84, 96, 108].forEach((pitch, i) => piano.addNote({ midi: pitch, time: i * 0.35, duration: 0.3 }));

  const left = midi.addTrack();
  left.name = 'Left Hand Piano';
  left.instrument.number = 0;
  [36, 42, 48, 54, 60].forEach((pitch, i) => left.addNote({ midi: pitch, time: i * 0.4, duration: 0.35 }));

  const path = join(directory, 'studio-ui-check.mid');
  writeFileSync(path, Buffer.from(midi.toArray()));
  return path;
}

(async () => {
  requireFreshService();
  const work = join(tmpdir(), `musicbox-studio-ui-${Date.now()}`);
  mkdirSync(work, { recursive: true });
  const fixturePath = buildWideFixture(work);

  mkdirSync(resolve('out/ui-shots'), { recursive: true });
  const browser = await chromium.launch({
    channel: process.env.MUSICBOXMC_BROWSER || 'msedge',
    headless: true,
  });
  const site = await serveRenderer();
  const problems = [];
  const check = (ok, msg) => {
    console.log((ok ? 'ok    ' : 'FAIL  ') + msg);
    if (!ok) problems.push(msg);
  };

  try {
    const page = await browser.newPage({
      viewport: { width: 1366, height: 768 },
      deviceScaleFactor: 1,
      acceptDownloads: true,
    });
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`console: ${message.text()}`);
    });
    page.on('response', (response) => {
      if (response.status() >= 400) problems.push(`HTTP ${response.status()} ${response.url()}`);
    });

    const shot = async (name) => {
      await page.waitForTimeout(220);
      await page.screenshot({ path: resolve(`out/ui-shots/${name}.png`) });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      check(!overflow, `${name}: no horizontal overflow`);
    };

    const checkDirectHit = async (selector, label) => {
      const res = await page.evaluate((sel) => {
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
          box: `${Math.round(r.left)},${Math.round(r.top)}..${Math.round(r.right)},${Math.round(r.bottom)}`,
          hit: hit ? `${hit.tagName}#${hit.id}` : 'none',
        };
      }, selector);
      check(res.ok, `${label} (${selector} box=${res.box || 'missing'} hit=${res.hit || 'none'})`);
      return res;
    };

    // 1. Landing empty state at 1366x768.
    await page.goto(site.url);
    await page.waitForSelector('#emptyPick:visible');
    const badge = (await page.textContent('.platformBadge')) || '';
    check(
      badge.includes('Minecraft Java 版') && badge.includes('Litematica'),
      'landing shows platform badge',
    );
    check((await page.locator('#openProject').count()) === 0, 'duplicate #openProject button removed');
    await shot('01-landing');

    // 2. Demo load + quick page layout (no extra vertical scroll at 1366x768), volume, pads, settings.
    await page.click('#demo');
    await page.waitForFunction(
      () =>
        (document.getElementById('stats')?.textContent || '').startsWith('95 音符盒') &&
        !document.getElementById('advanced')?.hasAttribute('disabled'),
      null,
      { timeout: 15000 },
    );
    const fits1366 = await page.evaluate(
      () => document.documentElement.scrollHeight <= window.innerHeight + 1,
    );
    check(fits1366, 'demo quick page fits 1366x768 without vertical scroll');
    await page.locator('#quickVolume').evaluate((el) => {
      el.value = '72';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    check((await page.inputValue('#volume')) === '72', 'quick volume syncs with editor volume');
    await shot('02-quick-demo');

    await page.click('#trySounds');
    await page.waitForSelector('#sounds[open]');
    check((await page.locator('#pads button').count()) === 16, 'sound pads render all 16 instruments');
    await page.click('#exitSounds');

    await page.click('#btnOpenSettings');
    await page.waitForSelector('#preferences[open]');
    const closeReachable = await page.evaluate(() => {
      const box = document.getElementById('closeSettings').getBoundingClientRect();
      return box.width >= 32 && box.height >= 32 && box.right <= window.innerWidth;
    });
    check(closeReachable, 'settings close button is reachable');
    await page.click('#closeSettings');

    // 3. Multi-track fixture -> Mixer smart sync, tucked low-frequency controls, TPS warning, Review jump.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.setInputFiles('#file', fixturePath);
    await page.waitForFunction(() => document.getElementById('songLabel')?.textContent === 'studio-ui-check');
    await page.click('#tracksBtn');
    await page.waitForSelector('#mixer[open]');
    await page.selectOption('#instrumentMode', 'auto');
    await page.waitForFunction(() => {
      const btn = document.getElementById('applyMix');
      return Boolean(btn && !btn.disabled && document.getElementById('sample')?.checked);
    });
    check(await page.isChecked('#sample'), 'auto mode syncs simulated piano pack ON when recommended');
    await shot('03-mixer-tracks');

    await page.click('#tabPrefs');
    check(
      !(await page.locator('#centerLead').isVisible()) && !(await page.locator('#annotateLanes').isVisible()),
      'low-frequency layout options are tucked inside advanced wiring details',
    );
    await page.click('#exportAdvanced summary');
    await page.fill('#baseTps', '40');
    await page.waitForSelector('#tpsWarning:visible');
    check(
      ((await page.textContent('#tpsWarning')) || '').includes('/tick rate 40'),
      'non-20 TPS shows explicit game command warning',
    );
    await page.fill('#baseTps', '20');
    await page.selectOption('#outOfRange', 'drop');
    await page.click('#tabTracks');
    await page.selectOption('#instrumentMode', 'native');
    await page.waitForFunction(() => {
      const btn = document.getElementById('applyMix');
      return Boolean(btn && !btn.disabled && !document.getElementById('sample')?.checked);
    });
    await page.click('#applyMix');
    await page.waitForFunction(() => !document.querySelector('#mixer[open]'));

    await page.click('#reportBtn');
    await page.waitForSelector('#review[open]');
    check(
      ((await page.textContent('#reviewTitle')) || '').includes('1 项提醒'),
      'review dialog shows unified reminder count',
    );
    await shot('04-review');
    await page.click('#reviewEdit');
    await page.waitForSelector('#mixer[open]');
    check(await page.isVisible('#prefPane'), 'review Edit jumps to generation settings tab');
    await page.waitForFunction(() => document.activeElement?.id === 'outOfRange');
    await page.click('#cancelMix');

    // 4. Enter Studio Editor -> canvas, wheel/trackpad, view modes, note edit, export & completion steps.
    await page.click('#advanced');
    await page.waitForSelector('#pulseInfo[data-verified="true"]', { timeout: 15000 });
    check(
      (await page.locator('#jumpStart').count()) === 0 && (await page.locator('#guide').count()) === 0,
      'redundant sidebar #jumpStart and #guide removed',
    );
    const canvasBox = await page.locator('#grid').boundingBox();
    if (!canvasBox) throw new Error('Editor canvas missing');
    await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
    const scaleBefore = await page.textContent('#scale');
    await page.mouse.wheel(60, 0);
    await page.waitForTimeout(80);
    check((await page.textContent('#scale')) === scaleBefore, 'horizontal trackpad swipe does not zoom');
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(80);
    check((await page.textContent('#scale')) !== scaleBefore, 'vertical mouse wheel zooms canvas');

    await page.click('#notes');
    await page.click('#base');
    await page.click('#all');
    await page.locator('#trackList .laneItem').first().click();
    await page.click('#up');
    await page.keyboard.press('Escape');
    check(((await page.textContent('#dirty')) || '').includes('已改 1 音'), 'note edit updates dirty badge');
    await shot('05-editor');

    await page.click('#export');
    await page.waitForSelector('#review[open]');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#reviewSave')]);
    const dlPath = await dl.path();
    check(Boolean(dlPath && readFileSync(dlPath).length > 0), 'exported .litematic is non-empty');
    await page.waitForSelector('#steps[open]');
    await shot('06-steps');
    await page.click('#stepsDone');

    // 5. Blank sketch + 1366x768, 390x844, 320x640, and 844x390 responsive geometry & hit-testing checks.
    await page.click('#return');
    await page.click('#newScore');
    await page.waitForSelector('#box[open]');
    await page.click('#ok');
    await page.waitForFunction(() => document.body.classList.contains('sketch'));
    const midX = canvasBox.x + canvasBox.width / 4;
    const midY = canvasBox.y + (canvasBox.height + 26) / 2;
    await page.mouse.move(midX, midY);
    await page.waitForSelector('#inkTip:not(.wait):visible');
    await page.mouse.click(midX, midY);
    await page.waitForFunction(() =>
      (document.getElementById('stats')?.textContent || '').startsWith('1 音符盒'),
    );
    await page.keyboard.press('Escape');
    await shot('07-sketch');

    // Load demo into editor so the sidebar has full track content for responsive viewport measurements.
    await page.click('#return');
    await page.click('#demo');
    await page.waitForSelector('#box[open]');
    await page.click('#ok');
    await page.waitForSelector('#pulseInfo[data-verified="true"]', { state: 'attached', timeout: 15000 });
    await page.click('#advanced');

    // Desktop 1366x768 editor geometry check.
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.waitForTimeout(150);
    const desk1366 = await page.evaluate(() => ({
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      area: document.getElementById('area').getBoundingClientRect().toJSON(),
      aside: document.querySelector('aside').getBoundingClientRect().toJSON(),
    }));
    check(
      desk1366.scrollH <= desk1366.innerH + 1 && desk1366.area.height >= 400 && desk1366.aside.width >= 280,
      `1366x768 editor geometry ok (area=${Math.round(desk1366.area.width)}x${Math.round(desk1366.area.height)}, scrollH=${desk1366.scrollH})`,
    );
    await shot('08-desktop-1366-editor');

    // Mobile portrait 390x844: expanded -> collapse -> expand without page scroll.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForSelector('#mobileAsideToggle:visible');
    const mob390Exp = await page.evaluate(() => ({
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      area: document.getElementById('area').getBoundingClientRect().toJSON(),
      headerOverflow:
        document.querySelector('header').scrollWidth > document.querySelector('header').clientWidth + 1,
    }));
    check(
      mob390Exp.scrollH <= mob390Exp.innerH + 1 && !mob390Exp.headerOverflow && mob390Exp.area.height >= 220,
      `390x844 expanded fits viewport (area=${Math.round(mob390Exp.area.width)}x${Math.round(mob390Exp.area.height)}, scrollH=${mob390Exp.scrollH})`,
    );
    await checkDirectHit('#mobileAsideToggle', '390x844 expanded toggle reachable');
    await checkDirectHit('#export', '390x844 expanded export reachable');
    await checkDirectHit('#btnOpenSettings', '390x844 expanded settings reachable');
    await shot('09-mobile-390-expanded');

    await page.click('#mobileAsideToggle');
    const mob390Col = await page.evaluate(() => ({
      collapsed: document.querySelector('aside')?.classList.contains('collapsed'),
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      area: document.getElementById('area').getBoundingClientRect().toJSON(),
    }));
    check(
      mob390Col.collapsed && mob390Col.scrollH <= mob390Col.innerH + 1 && mob390Col.area.height >= 420,
      `390x844 collapsed fits viewport (area=${Math.round(mob390Col.area.width)}x${Math.round(mob390Col.area.height)}, scrollH=${mob390Col.scrollH})`,
    );
    await checkDirectHit('#mobileAsideToggle', '390x844 collapsed toggle reachable without scroll');
    await shot('10-mobile-390-collapsed');
    await page.click('#mobileAsideToggle');
    check(
      !(await page.evaluate(() => document.querySelector('aside')?.classList.contains('collapsed'))),
      '390x844 re-expands cleanly',
    );

    // Narrow portrait 320x640: header controls fit within 320px without horizontal scroll.
    await page.setViewportSize({ width: 320, height: 640 });
    await page.waitForTimeout(150);
    const mob320 = await page.evaluate(() => ({
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      headerScrollW: document.querySelector('header').scrollWidth,
      headerClientW: document.querySelector('header').clientWidth,
      area: document.getElementById('area').getBoundingClientRect().toJSON(),
    }));
    check(
      mob320.scrollH <= mob320.innerH + 1 &&
        mob320.headerScrollW <= mob320.headerClientW + 1 &&
        mob320.area.height >= 160,
      `320x640 editor fits viewport (area=${Math.round(mob320.area.width)}x${Math.round(mob320.area.height)}, header=${mob320.headerScrollW}/${mob320.headerClientW})`,
    );
    await checkDirectHit('#export', '320x640 export inside 320px');
    await checkDirectHit('#btnOpenSettings', '320x640 settings inside 320px');
    await checkDirectHit('#mobileAsideToggle', '320x640 toggle inside 320px');
    await shot('11-mobile-320');

    // Landscape phone 844x390: roomy canvas (>=170px) and direct controls.
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(150);
    const land844 = await page.evaluate(() => ({
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      area: document.getElementById('area').getBoundingClientRect().toJSON(),
    }));
    check(
      land844.scrollH <= land844.innerH + 1 && land844.area.height >= 170,
      `844x390 landscape canvas roomy (area=${Math.round(land844.area.width)}x${Math.round(land844.area.height)}, scrollH=${land844.scrollH})`,
    );
    await checkDirectHit('#export', '844x390 export reachable');
    await checkDirectHit('#btnOpenSettings', '844x390 settings reachable');
    await checkDirectHit('#panelToggle', '844x390 panelToggle reachable');
    await shot('12-mobile-844x390');

    // Rotation A: 844x390 hide panel -> rotate to 390x844 -> #mobileAsideToggle directly hittable with no blank void.
    await page.click('#panelToggle');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(120);
    await checkDirectHit('#mobileAsideToggle', 'rotate 844x390->390x844 toggle reachable');
    await shot('13-rotate-844-to-390');
    await page.click('#mobileAsideToggle');

    // Rotation B: 390x844 collapse -> rotate to 667x375 -> #panelToggle restores populated sidebar.
    await page.click('#mobileAsideToggle');
    await page.setViewportSize({ width: 667, height: 375 });
    await page.waitForTimeout(120);
    await checkDirectHit('#panelToggle', 'rotate 390x844->667x375 panelToggle reachable');
    await shot('14-rotate-390-to-667');
    await page.click('#panelToggle');
    await page.waitForTimeout(80);
    await page.locator('#sideReport').scrollIntoViewIfNeeded();
    await checkDirectHit('#sideReport', '667x375 re-expanded sidebar populated');
    await shot('15-rotate-667-expanded');

    // Narrow landscape 568x320 & 640x360: #panelToggle, #export, #play directly hittable.
    await page.setViewportSize({ width: 568, height: 320 });
    await page.waitForTimeout(120);
    await checkDirectHit('#panelToggle', '568x320 panelToggle reachable');
    await checkDirectHit('#export', '568x320 export reachable');
    await checkDirectHit('#play', '568x320 play reachable');
    await shot('16-narrow-568x320');

    await page.setViewportSize({ width: 640, height: 360 });
    await page.waitForTimeout(120);
    await checkDirectHit('#panelToggle', '640x360 panelToggle reachable');
    await checkDirectHit('#export', '640x360 export reachable');
    await checkDirectHit('#play', '640x360 play reachable');

    // Short narrow window 540x360: #mobileAsideToggle, #export, #play, #scrub directly hittable with no overlap.
    await page.setViewportSize({ width: 540, height: 360 });
    await page.waitForTimeout(120);
    await checkDirectHit('#mobileAsideToggle', '540x360 mobileAsideToggle reachable');
    await checkDirectHit('#export', '540x360 export reachable');
    await checkDirectHit('#play', '540x360 play reachable');
    await checkDirectHit('#scrub', '540x360 timeline scrub reachable');
    await shot('17-short-540x360');

    await page.close();
  } finally {
    await browser.close();
    site.close();
    rmSync(work, { recursive: true, force: true });
  }

  console.log(
    problems.length
      ? `\n${problems.length} checks failed:\n- ` + problems.join('\n- ')
      : '\nall studio UI checks passed',
  );
  process.exitCode = problems.length ? 1 : 0;
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
