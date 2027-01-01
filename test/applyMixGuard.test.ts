import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { manualEditNotice } from '../src/renderer/studio/edits.js';

const { serveRenderer } = createRequire(resolve('test/applyMixGuard.test.ts'))(
  '../scripts/serve-renderer.cjs',
) as {
  serveRenderer: () => Promise<{ url: string; close: () => void }>;
};
const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].some(
  (root) => root && existsSync(resolve(root, 'Microsoft/Edge/Application/msedge.exe')),
);

describe('applyMix manual edit protection message', () => {
  it('returns empty string when nothing was manually edited and names every edited category otherwise', () => {
    expect(manualEditNotice(0, 0, 0)).toBe('');
    expect(manualEditNotice(2, 0, 0)).toContain('2 处音符修改');
    expect(manualEditNotice(0, 1, 0)).toContain('1 处中继器修改');
    expect(manualEditNotice(0, 0, 1)).toContain('1 条自绘红石线');
    const combined = manualEditNotice(3, 2, 1);
    expect(combined).toContain('3 处音符修改');
    expect(combined).toContain('2 处中继器修改');
    expect(combined).toContain('1 条自绘红石线');
  });
});

describe.skipIf(!edge && !existsSync(chromium.executablePath()))('applyMix protection E2E', () => {
  let page: Page;
  let server: Awaited<ReturnType<typeof serveRenderer>>;

  beforeAll(async () => {
    const { buildWorkers } = await import('../scripts/build-workers.mjs');
    const [generator, signal] = await buildWorkers();
    server = await serveRenderer();
    const browser = await chromium.launch(edge ? { channel: 'msedge' } : {});
    page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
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

  async function openOverture() {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(server.url);
    await page.setInputFiles('#file', 'test/fixtures/redstone-overture.mid');
    await page.click('#advanced');
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
  }

  async function locateGoldBlock() {
    await page.click('#start');
    const grid = await page.locator('#grid').boundingBox();
    if (!grid) throw new Error('Missing canvas');
    const scaleText = (await page.textContent('#scale')) || '100%';
    const scale = (parseFloat(scaleText) / 100) * 46;
    // Locate gold_block (-1, 1, 0) by scanning around the centered start button
    for (let px = grid.x + 60; px < grid.x + grid.width - 40; px += Math.max(8, scale * 0.4)) {
      const py = grid.y + grid.height * 0.52;
      await page.mouse.move(px, py);
      const tip = (await page.textContent('#tip')) || '';
      if (tip.includes('金块') && tip.includes('-1, 1, 0')) {
        return { x: px, y: py, scale };
      }
    }
    throw new Error('Could not locate start gold block');
  }

  async function triggerApplyMix(nextLayout: 'lateral' | 'conveyor', accept: boolean) {
    await page.click('#mixTop');
    await page.waitForSelector('#mixer[open]');
    await page.click('#tabPrefs');
    await page.selectOption('#redstoneLayout', nextLayout);
    await page.waitForFunction(() => {
      const btn = document.getElementById('applyMix') as HTMLButtonElement | null;
      const msg = document.getElementById('measureMix')?.textContent || '';
      return Boolean(btn && !btn.disabled && msg.includes('方块'));
    });

    let dialogMessage: string | null = null;
    const onDialog = async (dialog: import('playwright-core').Dialog) => {
      dialogMessage = dialog.message();
      if (accept) await dialog.accept();
      else await dialog.dismiss();
    };
    page.once('dialog', onDialog);
    await page.click('#applyMix');
    // Small tick to ensure dialog handler finishes when no dialog or dismissed
    await page.waitForTimeout(100);
    page.off('dialog', onDialog);
    return dialogMessage;
  }

  it('guards repeater-only edits when applying settings: cancel keeps circuit, confirm regenerates', async () => {
    await openOverture();
    const gold = await locateGoldBlock();
    // First repeater of lane 0 sits at x=0, z=0 (1 block east of gold block at x=-1, z=0)
    const repX = gold.x + gold.scale;
    const repY = gold.y;
    const note0X = gold.x + gold.scale * 2;

    await page.mouse.click(note0X, repY);
    const beforeWhen = await page.textContent('#when');
    await page.mouse.click(repX, repY, { button: 'right' });
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    expect(await page.textContent('#dirty')).toBe('1 处中继器');

    await page.mouse.click(note0X, repY);
    const editedWhen = await page.textContent('#when');
    expect(editedWhen).not.toBe(beforeWhen);
    const editedTotal = await page.textContent('#total');

    // 1. Cancel confirm -> original circuit and repeater edit remain completely intact
    const cancelMsg = await triggerApplyMix('lateral', false);
    expect(cancelMsg).toContain('1 处中继器修改');
    expect(await page.isVisible('#mixer[open]')).toBe(true);
    await page.click('#cancelMix');
    expect(await page.inputValue('#layout')).toBe('conveyor');
    expect(await page.textContent('#dirty')).toBe('1 处中继器');
    expect(await page.textContent('#total')).toBe(editedTotal);
    await page.mouse.click(note0X, repY);
    expect(await page.textContent('#when')).toBe(editedWhen);

    // 2. Confirm -> regenerates with the new layout and clears manual edit markers
    const okMsg = await triggerApplyMix('lateral', true);
    expect(okMsg).toContain('1 处中继器修改');
    await page.waitForFunction(() => !document.querySelector('#mixer[open]'));
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    expect(await page.inputValue('#layout')).toBe('lateral');
    expect(await page.textContent('#dirty')).toBe('');
    expect(await page.textContent('#total')).not.toBe(editedTotal);
  }, 25000);

  it('reflows an edited MIDI repeater without flattening its downstream notes into score edits', async () => {
    await openOverture();
    const gold = await locateGoldBlock();
    let changed = false;
    for (let step = 1; step <= 24 && !changed; step++) {
      const x = gold.x + step * gold.scale;
      await page.mouse.move(x, gold.y);
      if (!(await page.textContent('#tip'))?.includes('中继器')) continue;
      await page.mouse.click(x, gold.y, { button: 'right' });
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      changed = (await page.textContent('#dirty'))?.includes('处中继器') ?? false;
    }
    expect(changed).toBe(true);
    expect(await page.textContent('#dirty')).toBe('1 处中继器');

    await page.keyboard.press('Escape');
    await page.waitForSelector('#layout:visible');
    await page.selectOption('#layout', 'lateral');
    await page.waitForFunction(() => document.getElementById('notice')?.textContent.includes('已切换布线'));
    expect(await page.textContent('#dirty')).toBe('1 处中继器');

    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#saveProject')]);
    const projectPath = await download.path();
    if (!projectPath) throw new Error('Missing layout project download');
    const project = JSON.parse(readFileSync(projectPath, 'utf8')) as {
      settings: { redstoneLayout: string };
      notes: unknown[] | null;
      repeaters: { x: number; y: number; z: number; delay: number }[];
    };
    expect(project.settings.redstoneLayout).toBe('lateral');
    expect(project.notes).toBeNull();
    expect(project.repeaters).toHaveLength(1);

    await page.goto(server.url);
    await page.setInputFiles('#file', {
      name: 'reflow-repeater.musicbox',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(JSON.stringify(project)),
    });
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    expect(await page.inputValue('#layout')).toBe('lateral');
    expect(await page.textContent('#dirty')).toBe('1 处中继器');
  }, 25000);

  it('guards custom-wire-only edits and combined edits when applying settings', async () => {
    await openOverture();
    const gold = await locateGoldBlock();
    const cellPt = (tx: number, tz: number) => ({
      x: gold.x + (tx - -1) * gold.scale,
      y: gold.y + tz * gold.scale,
    });

    // Draw a turned custom redstone wire from gold block (-1,0) -> (-1,3) -> (1,3) without touching any note
    await page.keyboard.press('w');
    await page.mouse.move(gold.x, gold.y);
    await page.mouse.down();
    const corner = cellPt(-1, 3);
    const tail = cellPt(1, 3);
    await page.mouse.move(corner.x, corner.y, { steps: 6 });
    await page.mouse.move(tail.x, tail.y, { steps: 6 });
    await page.waitForSelector('#inkTip:not(.bad):not(.wait):visible');
    await page.mouse.up();
    await page.waitForFunction(() => document.getElementById('dirty')?.textContent === '1 条红石线');
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    const wiredTotal = await page.textContent('#total');

    // 1. Cancel confirm on wire-only edit -> original circuit & wire remain intact
    const wireCancelMsg = await triggerApplyMix('lateral', false);
    expect(wireCancelMsg).toContain('1 条自绘红石线');
    await page.click('#cancelMix');
    expect(await page.inputValue('#layout')).toBe('conveyor');
    expect(await page.textContent('#dirty')).toBe('1 条红石线');
    expect(await page.textContent('#total')).toBe(wiredTotal);

    // 2. Also edit 1 note voice and 1 repeater so all three edit types are present simultaneously
    await page.keyboard.press('v');
    const repPt = cellPt(0, 0);
    const note0Pt = cellPt(1, 0);
    await page.mouse.click(repPt.x, repPt.y, { button: 'right' });
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    await page.mouse.dblclick(note0Pt.x, note0Pt.y);
    await page.waitForSelector('#balloon #up:visible');
    await page.click('#up');
    await page.keyboard.press('Escape');

    // Cancel confirms all three categories are reported and preserves original circuit
    const allCancelMsg = await triggerApplyMix('lateral', false);
    expect(allCancelMsg).toContain('1 处音符修改');
    expect(allCancelMsg).toContain('1 处中继器修改');
    expect(allCancelMsg).toContain('1 条自绘红石线');
    await page.click('#cancelMix');
    expect(await page.inputValue('#layout')).toBe('conveyor');
    expect(await page.textContent('#dirty')).toContain('1 音');
    expect(await page.textContent('#dirty')).toContain('1 处中继器');
    expect(await page.textContent('#dirty')).toContain('1 条红石线');

    // Confirm applies regenerated lateral layout and clears dirty edits
    const allOkMsg = await triggerApplyMix('lateral', true);
    expect(allOkMsg).toContain('1 处音符修改');
    expect(allOkMsg).toContain('1 处中继器修改');
    expect(allOkMsg).toContain('1 条自绘红石线');
    await page.waitForFunction(() => !document.querySelector('#mixer[open]'));
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    expect(await page.inputValue('#layout')).toBe('lateral');
    expect(await page.textContent('#dirty')).toBe('');
  }, 30000);
});
