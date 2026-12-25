const { chromium } = require('playwright-core');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const { mkdirSync, readFileSync } = require('node:fs');
const assert = require('node:assert/strict');

async function verify() {
  const dir = resolve('out/web-check');
  mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.MUSICBOXMC_BROWSER || 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 950 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('request', (request) => {
      if (/^https?:/.test(request.url())) errors.push(request.url());
    });
    await page.context().setOffline(true);
    const get = (selector) => page.locator(selector);
    const text = (selector) => get(selector).textContent();
    const ready = async () => {
      await get('#save[href]')
        .waitFor({ timeout: 65000 })
        .catch(async (error) => {
          throw new Error(await text('#status'), { cause: error });
        });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      console.log(await text('#source'), await text('#tempo'), await text('#dimensions'));
    };
    async function download(selector, name) {
      const [item] = await Promise.all([page.waitForEvent('download'), get(selector).click()]);
      const path = resolve(dir, name);
      await item.saveAs(path);
      if (selector === '#save') {
        assert.match(item.suggestedFilename(), /\.litematic$/);
        const output = execFileSync('java', ['test/fixtures/VerifyLitematic.java', path], {
          encoding: 'utf8',
          maxBuffer: 8 * 1024 * 1024,
        });
        assert.match(output, /Version=6\b/);
        assert.match(output, /MinecraftDataVersion=3700\b/);
      }
      return readFileSync(path);
    }
    await page.goto(pathToFileURL(resolve('out/web/index.html')).href);
    await ready();
    assert.match(await text('#tempo'), /95 音/);
    assert.equal(await get('#autoWire').isChecked(), true);
    assert.match(await text('#dimensions'), /101 × 3 × 3.*371.*1 个按钮/);
    assert.match(await text('#start'), /金块.*按钮/);
    await page.screenshot({ path: resolve(dir, 'desktop.png'), fullPage: true });
    assert.deepEqual(
      await download('#score', 'demo.mid'),
      readFileSync('test/fixtures/redstone-overture.mid'),
    );
    assert.deepEqual(
      await download('#pack', 'pack.zip'),
      readFileSync('assets/musicboxmc-piano-pack-1.20.4.zip'),
    );
    await download('#save', 'demo.litematic');
    await get('#autoWire').uncheck();
    await ready();
    assert.match(await text('#dimensions'), /99 × 3 × 3.*368.*1 个供电点/);
    assert.match(await text('#start'), /接上红石线/);
    await get('#btnAudition').click();
    await page.waitForFunction(() => Number(document.getElementById('auditionSeek').value) > 0.05);
    await get('#shift').fill('49');
    assert.equal(await get('#save').getAttribute('href'), null);
    assert.equal(await get('#auditionPlayer').isHidden(), true);
    assert.match(await text('#status'), /48/);
    await get('#reset').click();
    await ready();
    assert.equal(await get('#autoWire').isChecked(), true);
    await get('#advanced summary').click();
    await get('#merge').selectOption('force');
    await ready();
    assert.match(await text('#dimensions'), /102 × 3 × 3.*373/);
    await get('#layout').selectOption('lateral');
    await ready();
    assert.match(await text('#dimensions'), /102 × 2 × 4.*493/);
    await get('#mode').selectOption('native');
    await get('#backend').selectOption('command');
    await get('#shift').fill('-2');
    await ready();
    assert.match(await text('#readyTitle'), /命令/);
    assert.equal(await get('#layoutField').isHidden(), true);
    assert.equal(await get('#autoWireField').isHidden(), true);
    await download('#save', 'command.litematic');
    await page.setViewportSize({ width: 390, height: 844 });
    await get('#file').setInputFiles('test/fixtures/happy-birthday-16.mid');
    await ready();
    assert.equal(await get('#trackList input').count(), 16);
    assert.equal(await get('#backend').inputValue(), 'redstone');
    await get('#trackList input').first().uncheck();
    await ready();
    assert.match(await text('#selection'), /15 \/ 16/);
    await get('#demo').click();
    await ready();
    await page.screenshot({ path: resolve(dir, 'mobile.png'), fullPage: true });
    for (const input of await get('#trackList input').all()) await input.uncheck();
    assert.match(await text('#status'), /至少/);
    assert.equal(await get('#save').getAttribute('href'), null);
    await get('#all').click();
    await ready();
    await get('#file').setInputFiles({
      name: 'invalid.mid',
      mimeType: 'audio/midi',
      buffer: Buffer.from('no'),
    });
    await page.waitForFunction(() => !document.getElementById('status').textContent.includes('正在处理'));
    console.log('Invalid file:', await text('#status'));
    assert.equal(await get('#save').getAttribute('href'), null);
    await get('#demo').click();
    await ready();
    await get('#help').click();
    await get('#instructions button').click();
    await get('#credits').click();
    assert.match(await text('#notices'), /MIT License/);
    assert.deepEqual(
      await download('#downloadSource', 'source.tar.gz'),
      readFileSync('out/MusicboxMC-web-source.tar.gz'),
    );
    await get('#licenses button').click();
    assert.deepEqual(errors, []);
    console.log('Offline web workflow and independent Java checks passed.');
  } finally {
    await browser.close();
  }
}

verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
