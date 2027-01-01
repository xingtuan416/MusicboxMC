import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const { serveRenderer } = createRequire(resolve('test/dialogs.test.ts'))('../scripts/serve-renderer.cjs') as {
  serveRenderer: () => Promise<{ url: string; close: () => void }>;
};
const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].some(
  (root) => root && existsSync(resolve(root, 'Microsoft/Edge/Application/msedge.exe')),
);

// Exercise the actual shared renderer without requiring an Electron build or a display.
describe.skipIf(!edge && !existsSync(chromium.executablePath()))('renderer dialogs', () => {
  let page: Page;
  let server: Awaited<ReturnType<typeof serveRenderer>>;

  beforeAll(async () => {
    const { buildWorkers } = await import('../scripts/build-workers.mjs');
    const [generator, signal] = await buildWorkers();
    server = await serveRenderer();
    const browser = await chromium.launch(edge ? { channel: 'msedge' } : {});
    page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    await page.route('**/generator.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: generator }),
    );
    await page.route('**/signal.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: signal }),
    );
  }, 20000);

  afterAll(async () => {
    const browser = page?.context().browser();
    await page?.close();
    await browser?.close();
    server?.close();
  }, 30000);

  async function checkClose(selector: string, change: () => Promise<void>) {
    const button = page.locator(selector);
    const before = await button.boundingBox();
    if (!before) throw new Error('Missing close button ' + selector);
    await change();
    await page.locator('dialog[open]').evaluate((dialog) => {
      for (const panel of dialog.querySelectorAll('.mixscroll, #pads')) panel.scrollTop = panel.scrollHeight;
      dialog.scrollTop = dialog.scrollHeight;
    });
    expect(await button.boundingBox()).toEqual(before);
    // Locator.click() would scroll an off-screen button back into view, masking the bug.
    await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
    expect(await page.locator('dialog[open]').count()).toBe(0);
  }

  it('keeps the last instrument and the close button reachable on a small screen', async () => {
    await page.setViewportSize({ width: 390, height: 538 });
    await page.goto(server.url);
    await page.click('#trySounds');
    await checkClose('#exitSounds', async () => {
      await page.locator('#pads button').last().scrollIntoViewIfNeeded();
    });
  }, 15000);

  it('keeps the same target while switching tabs and expanding wiring and report details', async () => {
    await page.setViewportSize({ width: 900, height: 600 });
    await page.goto(server.url);
    await page.setInputFiles('#file', 'test/fixtures/redstone-overture.mid');
    await page.click('#tracksBtn');
    await checkClose('#dismiss', async () => {
      await page.click('#tabPrefs');
      await page.click('#prefPane summary');
      await page.click('#tabTracks');
    });
    await page.click('#prefsBtn');
    await checkClose('#dismiss', async () => {
      await page.locator('#prefPane .hintDot').first().click();
    });
    await page.click('#reportBtn');
    await checkClose('#reviewClose', async () => {
      await page.locator('#issues > details > summary').first().click();
      await page.locator('#issues details details > summary').first().click();
    });
  }, 15000);

  it('edits the marquee selection in place and closes the popup without losing the selection', async () => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(server.url);
    await page.setInputFiles('#file', 'test/fixtures/redstone-overture.mid');
    await page.click('#advanced');
    await page.click('#fit');
    await page.click('#marquee');
    const grid = await page.locator('#grid').boundingBox();
    if (!grid) throw new Error('Missing editor canvas');
    await page.mouse.move(grid.x + 42, grid.y + grid.height - 5);
    await page.mouse.down();
    await page.mouse.move(grid.x + grid.width - 5, grid.y + 30, { steps: 5 });
    await page.mouse.up();
    await page.waitForSelector('#batch:visible');
    const count = await page.textContent('#batchCount');
    expect(count).toContain('95');
    const open = async (x: number, y: number) => {
      await page.mouse.click(x, y, { button: 'right' });
      await page.waitForSelector('#groupPitch:visible');
      expect(await page.textContent('#popTitle')).toContain('95');
    };
    await open(grid.x + grid.width / 2, grid.y + grid.height / 2);
    await page.selectOption('#popInst', 'flute');
    expect(await page.inputValue('#batchInst')).toBe('flute');
    const levels = page.locator('#popKeys .here');
    const original = await levels.count();
    expect(original).toBeGreaterThan(1);
    const close = await page.locator('#closePop').boundingBox();
    await page.click('#levelMode');
    expect(await page.locator('#closePop').boundingBox()).toEqual(close);
    await page.locator('#popKeys button').last().click();
    expect(await levels.count()).toBe(1);
    expect(await page.inputValue('#popLevel')).toBe('24');
    await page.click('#shiftMode');
    expect(await page.isDisabled('#popMoves [data-move="1"]')).toBe(true);
    await page.click('#popMoves [data-move="-1"]');
    expect(await page.inputValue('#popLevel')).toBe('23');
    await page.keyboard.press('Control+z');
    expect(await page.inputValue('#popLevel')).toBe('24');
    await page.keyboard.press('Control+z');
    expect(await levels.count()).toBe(original);
    const anchor = await page.locator('#lift').boundingBox();
    if (!anchor) throw new Error('Missing selected note');
    await page.keyboard.press('Escape');
    expect(await page.isVisible('#balloon')).toBe(false);
    expect(await page.textContent('#batchCount')).toBe(count);
    await open(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2);
    await page.click('#closePop');
    expect(await page.isVisible('#batch')).toBe(true);
    expect(await page.isVisible('#balloon')).toBe(false);
    await page.keyboard.press('Escape');
    const x = anchor.x + anchor.width / 2;
    const y = anchor.y + anchor.height / 2;
    await page.mouse.click(x, y);
    expect(await page.isVisible('#inspect')).toBe(true);
    expect(await page.isVisible('#balloon')).toBe(false);
    await page.mouse.dblclick(x, y);
    await page.waitForSelector('#balloon #pitch:visible');
    expect(await page.isVisible('#groupPitch')).toBe(false);
    expect(await page.locator('#keys button').count()).toBe(25);
    await page.keyboard.press('Escape');
    expect(await page.isVisible('#balloon')).toBe(false);
    expect(await page.isVisible('#inspect')).toBe(true);
    await page.keyboard.press('Escape');
    expect(await page.isVisible('#inspect')).toBe(false);
  }, 15000);

  it('cancels a stroke, erases once per drag, and restores the circuit in one undo', async () => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(server.url);
    await page.click('#newScore');
    const grid = await page.locator('#grid').boundingBox();
    if (!grid) throw new Error('Missing editor canvas');
    const count = (n: number) =>
      page.waitForFunction(
        (expected) => document.getElementById('stats')?.textContent?.startsWith(expected + ' 音符盒'),
        n,
      );
    const points = [];
    let x = grid.x + grid.width / 4;
    let y = grid.y + grid.height / 2;
    for (let i = 1; i <= 3; i++) {
      await page.mouse.move(x, y);
      await page.waitForSelector('#inkTip:not(.wait):visible');
      await page.mouse.click(x, y);
      await count(i);
      const note = await page.locator('#lift').boundingBox();
      if (!note) throw new Error('Missing inserted note');
      points.push(note.x + note.width / 2);
      x = note.x + note.width * 2.5;
      y = note.y + note.height / 2;
      await page.keyboard.press('Escape');
    }
    const initial = await page.textContent('#total');
    const [a, b, c] = points as [number, number, number];
    await page.keyboard.press('v');
    await page.mouse.move(a - 32, y - 35);
    await page.mouse.down();
    await page.mouse.move(b + 26, y + 35);
    await page.mouse.up();
    expect(await page.textContent('#batchCount')).toContain('已选 2 个');
    await page.mouse.click(a, y, { button: 'right' });
    expect(await page.isVisible('#groupPitch')).toBe(true);
    await page.keyboard.press('Escape');
    await page.mouse.click(c, y, { button: 'right' });
    expect(await page.isVisible('#groupPitch')).toBe(false);
    expect(await page.isVisible('#popDeleteOne')).toBe(true);
    await page.keyboard.press('Escape');
    await page.mouse.click(a, y, { button: 'right' });
    expect(await page.isVisible('#popDeleteOne')).toBe(true);
    await page.click('#popCopyOne');
    expect(await page.locator('nav').evaluate((nav) => nav.scrollWidth <= nav.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await page.keyboard.press('e');
    const brush = async (to: number) => {
      await page.mouse.move(a, y);
      await page.mouse.down();
      await page.mouse.move(to, y);
    };
    await brush(c);
    expect(await page.textContent('#coords')).toContain('3 个');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await count(3);
    await brush(b);
    await page.mouse.move(a, y);
    await page.mouse.up();
    await count(1);
    expect(await page.getAttribute('#eraser', 'aria-pressed')).toBe('true');
    await page.keyboard.press('Control+z');
    await count(3);
    expect(await page.textContent('#total')).toBe(initial);
    await brush(c);
    await page.mouse.up();
    await count(0);
    expect(await page.isDisabled('#export')).toBe(true);
    await page.keyboard.press('Control+z');
    await count(3);
    expect(await page.textContent('#total')).toBe(initial);
    await page.waitForSelector('#pulseInfo[data-verified="true"]', { state: 'attached' });
    expect(await page.isEnabled('#export')).toBe(true);
  }, 20000);
});
