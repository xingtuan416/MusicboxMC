const { chromium } = require('playwright-core');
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

    await page.goto(pathToFileURL(resolve('out/web/index.html')).href);
    await page.click('#demo');
    await waitReady(95);
    assert.match(await text('#subline'), /红石音乐/);
    await page.screenshot({ path: resolve(output, 'quick.png'), fullPage: true });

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
    console.log(
      'Offline web launch, sample, settings, 16-instrument pack, checked export, 1-tick editor, project reopen and 390px layout passed.',
    );
  } finally {
    await browser.close();
  }
}

verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
