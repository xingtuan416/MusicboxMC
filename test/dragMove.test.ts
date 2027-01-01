import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moveNotes } from '../src/renderer/studio/edits.js';
import {
  buildVisualLanes,
  computeGroupDragTarget,
  formatDragTip,
  lockAxis,
  snapLaneTime,
} from '../src/renderer/studio/dragPlan.js';
import { stringifyProject } from '../src/renderer/studio/projectFile.js';
import { defaults } from '../src/renderer/studio/settings.js';

const { serveRenderer } = createRequire(resolve('test/dragMove.test.ts'))(
  '../scripts/serve-renderer.cjs',
) as {
  serveRenderer: () => Promise<{ url: string; close: () => void }>;
};
const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].some(
  (root) => root && existsSync(resolve(root, 'Microsoft/Edge/Application/msedge.exe')),
);

describe('note group drag planning', () => {
  const penRows = [
    {
      lane: 0,
      z: 0,
      groups: [
        {
          x: 1.5,
          end: 1.5,
          t: 2,
          root: 0,
          first: { uid: 0, line: 0, tick: 2, key: 'harp', n: 6 },
          notes: [],
        },
        {
          x: 3.5,
          end: 3.5,
          t: 10,
          root: 2,
          first: { uid: 1, line: 0, tick: 10, key: 'harp', n: 8 },
          notes: [],
        },
      ],
    },
    {
      lane: 1,
      z: -3,
      groups: [
        {
          x: 1.5,
          end: 1.5,
          t: 2,
          root: 0,
          first: { uid: 2, line: 1, tick: 2, key: 'bass', n: 4 },
          notes: [],
        },
      ],
    },
    {
      lane: 2,
      z: 3,
      groups: [
        {
          x: 3.5,
          end: 3.5,
          t: 10,
          root: 2,
          first: { uid: 3, line: 2, tick: 10, key: 'bell', n: 12 },
          notes: [],
        },
      ],
    },
  ];
  const allNotes = [
    { uid: 0, line: 0, tick: 2, key: 'harp', n: 6 },
    { uid: 1, line: 0, tick: 10, key: 'harp', n: 8 },
    { uid: 2, line: 1, tick: 2, key: 'bass', n: 4 },
    { uid: 3, line: 2, tick: 10, key: 'bell', n: 12 },
  ];
  const trails = [
    [
      { x: 0, t: 2 },
      { x: 1, t: 2, note: allNotes[0] },
      { x: 2, t: 10 },
      { x: 3, t: 10, note: allNotes[1] },
    ],
    [
      { x: 0, t: 2 },
      { x: 1, t: 2, note: allNotes[2] },
    ],
    [
      { x: 0, t: 0 },
      { x: 1, t: 2 },
      { x: 2, t: 10 },
      { x: 3, t: 10, note: allNotes[3] },
    ],
  ];

  it('orders visual lanes top-to-bottom by Z and locks axes with Shift', () => {
    const lanes = buildVisualLanes(penRows, 0);
    expect(lanes.map((l) => [l.visIdx, l.line, l.z])).toEqual([
      [0, 1, -3],
      [1, 0, 0],
      [2, 2, 3],
    ]);
    expect(lockAxis(30, 10, false)).toBeNull();
    expect(lockAxis(30, 10, true)).toBe('x');
    expect(lockAxis(10, 30, true)).toBe('z');
  });

  it('snaps along real lane wiring and extends smoothly past the tail', () => {
    const lanes = buildVisualLanes(penRows, 0);
    const lane0 = lanes[1]!;
    expect(snapLaneTime(1.5, lane0, trails[0], 0, [])).toBe(2);
    expect(snapLaneTime(2.5, lane0, trails[0], 0, [])).toBe(6);
    expect(snapLaneTime(3.5, lane0, trails[0], 0, [])).toBe(10);
    expect(snapLaneTime(4.5, lane0, trails[0], 0, [])).toBe(12);
    expect(snapLaneTime(5.5, lane0, trails[0], 0, [])).toBe(14);
    expect(snapLaneTime(-2, lane0, trails[0], 0, [])).toBeLessThan(2);
  });

  it('preserves relative time and lane deltas when moving or Alt-copying a multi-lane group', () => {
    const lanes = buildVisualLanes(penRows, 0);
    const selected = [allNotes[2]!, allNotes[0]!]; // visIdx 0 (line 1) & visIdx 1 (line 0)
    const anchor = { ...allNotes[2]!, x: 1, z: -3, t: 2, lane: 1 };

    // Drag anchor from visIdx 0 (z=-3, t=2) down to visIdx 1 (z=0, t=10): dVis=+1, dt=+8
    const moveRes = computeGroupDragTarget({
      allNotes,
      selected,
      anchor,
      lanes,
      trails,
      journey: [],
      modelDelay: 0,
      worldX: 3.5,
      worldZ: 0.5,
      dx: 90,
      dy: 120,
      shiftKey: false,
      altKey: false,
      nextUid: 10,
    });
    expect(moveRes.valid).toBe(true);
    expect(moveRes.dt).toBe(8);
    expect(moveRes.dVis).toBe(1);
    expect(
      moveRes.moved?.map((n: { uid: number; line: number; tick: number }) => [n.uid, n.line, n.tick]),
    ).toEqual([
      [2, 0, 10],
      [0, 2, 10],
    ]);

    // Alt-copy assigns fresh uids and preserves originals
    const copyRes = computeGroupDragTarget({
      allNotes,
      selected,
      anchor,
      lanes,
      trails,
      journey: [],
      modelDelay: 0,
      worldX: 4.5,
      worldZ: 0.5,
      dx: 130,
      dy: 120,
      shiftKey: false,
      altKey: true,
      nextUid: 10,
    });
    expect(copyRes.valid).toBe(true);
    expect(copyRes.copy).toBe(true);
    expect(
      copyRes.moved?.map((n: { uid: number; line: number; tick: number }) => [n.uid, n.line, n.tick]),
    ).toEqual([
      [10, 0, 12],
      [11, 2, 12],
    ]);
  });

  it('rejects out-of-range lanes, before-start ticks, and duplicate slots', () => {
    const lanes = buildVisualLanes(penRows, 0);
    const selected = [allNotes[2]!, allNotes[0]!]; // visIdx 0 and 1
    const anchor = { ...allNotes[2]!, x: 1, z: -3, t: 2, lane: 1 };

    // Moving visIdx 0 -> visIdx 2 pushes visIdx 1 -> visIdx 3 (out of bounds!)
    const oob = computeGroupDragTarget({
      allNotes,
      selected,
      anchor,
      lanes,
      trails,
      journey: [],
      modelDelay: 0,
      worldX: 1.5,
      worldZ: 3.5,
      dx: 0,
      dy: 200,
      shiftKey: true,
      altKey: false,
      nextUid: 10,
    });
    expect(oob.valid).toBe(false);
    expect(oob.bad).toMatch(/主线/);
    expect(formatDragTip(oob, null, null, 2)).toContain('冲突');

    // Alt-copy onto exact same spot collides with original
    const dup = computeGroupDragTarget({
      allNotes,
      selected: [allNotes[0]!],
      anchor: { ...allNotes[0]!, x: 1, z: 0, t: 2, lane: 0 },
      lanes,
      trails,
      journey: [],
      modelDelay: 0,
      worldX: 1.5,
      worldZ: 0.5,
      dx: 1,
      dy: 0,
      shiftKey: false,
      altKey: true,
      nextUid: 10,
    });
    expect(dup.valid).toBe(false);
    expect(dup.bad).toMatch(/相同音符/);

    // Direct moveNotes with lineMap rejects invalid lane or tick
    expect(() => moveNotes(allNotes, [allNotes[0]!], 0, undefined, new Map())).toThrow(/主线/);
  });
});

describe.skipIf(!edge && !existsSync(chromium.executablePath()))('note group drag E2E', () => {
  let page: Page;
  let server: Awaited<ReturnType<typeof serveRenderer>>;

  beforeAll(async () => {
    const { buildWorkers } = await import('../scripts/build-workers.mjs');
    const [generator, signal] = await buildWorkers();
    server = await serveRenderer();
    const browser = await chromium.launch(edge ? { channel: 'msedge' } : {});
    page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(7000);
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

  it('drags a selected group to move, Alt-copies, Shift-locks, cancels with Esc, and undoes in one step', async () => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(server.url);
    await page.setInputFiles('#file', 'test/fixtures/redstone-overture.mid');
    await page.click('#advanced');

    // Zoom to comfortable view and click the first note on screen via trackList
    await page.locator('#trackList .laneItem').first().click();
    await page.waitForSelector('#inspect:visible');
    const firstBox = await page.locator('#lift').boundingBox();
    if (!firstBox) throw new Error('Missing selected note lift');
    const startX = firstBox.x + firstBox.width / 2;
    const startY = firstBox.y + firstBox.height / 2;
    const initialStats = await page.textContent('#stats');
    const initialLoc = await page.textContent('#loc2');

    // Close the tuning popover while keeping the single note selected
    await page.keyboard.press('Escape');
    expect(await page.isVisible('#balloon')).toBe(false);
    expect(await page.isVisible('#inspect')).toBe(true);

    // 1. Drag right and cancel with Esc: nothing commits
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + firstBox.width * 3, startY, { steps: 5 });
    await page.waitForSelector('#inkTip:visible');
    expect(await page.textContent('#inkTip')).toContain('移动 1 音');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await page.isVisible('#inkTip')).toBe(false);
    expect(await page.textContent('#loc2')).toBe(initialLoc);
    expect(await page.textContent('#stats')).toBe(initialStats);

    // 2. Shift+drag left past start -> red conflict, release does NOT commit
    await page.keyboard.down('Shift');
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - firstBox.width * 6, startY + firstBox.height * 2, { steps: 5 });
    await page.waitForSelector('#inkTip.bad:visible');
    expect(await page.textContent('#inkTip')).toContain('冲突');
    await page.mouse.up();
    await page.keyboard.up('Shift');
    expect(await page.textContent('#loc2')).toBe(initialLoc);

    // 3. Alt+drag right to copy the selected note -> note count increases by 1, one undo restores
    await page.keyboard.down('Alt');
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + firstBox.width * 2.4, startY, { steps: 6 });
    await page.waitForSelector('#inkTip:not(.wait):not(.bad):visible');
    const copyTip = await page.textContent('#inkTip');
    expect(copyTip).toContain('复制 1 音');
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('96 音符盒'));
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('95 音符盒'));
    await page.keyboard.press('Control+y');
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('96 音符盒'));
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('95 音符盒'));

    // 4. Single click selects without opening balloon; double click opens tuning balloon
    await page.mouse.click(startX, startY);
    expect(await page.isVisible('#inspect')).toBe(true);
    expect(await page.isVisible('#balloon')).toBe(false);
    await page.mouse.dblclick(startX, startY);
    await page.waitForSelector('#balloon #pitch:visible');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // 5. Load a genuine 3-lane project, box-select 2 notes on Lane 0, and Shift+drag vertically onto Lane 2
    const multiLaneDoc = stringifyProject({
      name: '三轨拖动.mid',
      midi: null,
      cfg: { ...defaults(), laneSharing: false, laneRide: false },
      bpm: 120,
      spacing: 1,
      lanes: ['主线 1', '主线 2', '主线 3'],
      score: [
        { uid: 0, line: 0, tick: 2, key: 'harp', n: 6 },
        { uid: 1, line: 0, tick: 4, key: 'harp', n: 8 },
        { uid: 2, line: 0, tick: 12, key: 'harp', n: 10 },
        { uid: 3, line: 1, tick: 2, key: 'bass', n: 4 },
        { uid: 4, line: 2, tick: 12, key: 'flute', n: 12 },
      ],
    });
    await page.setInputFiles('#file', {
      name: 'three-lanes.musicbox',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(multiLaneDoc, 'utf8'),
    });
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('5 音符盒'));
    await page.waitForSelector('#pulseInfo[data-verified="true"]');

    // Focus Lane 0's first note (z=0) to get exact block pixel coordinates
    await page.locator('#trackList .laneItem').first().click();
    const n0Box = await page.locator('#lift').boundingBox();
    if (!n0Box) throw new Error('Missing lane 0 first note');
    const nx = n0Box.x + n0Box.width / 2;
    const ny = n0Box.y + n0Box.height / 2;
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Box-select the first 2 notes on Lane 0 (x=1 and x=3, z=0)
    await page.mouse.move(nx - n0Box.width * 0.6, ny - n0Box.height * 0.6);
    await page.mouse.down();
    await page.mouse.move(nx + n0Box.width * 2.8, ny + n0Box.height * 0.6, { steps: 5 });
    await page.mouse.up();
    await page.waitForSelector('#batch:visible');
    expect(await page.textContent('#batchCount')).toContain('已选 2 个');

    // Shift+drag vertically down onto Lane 2 (z=+2, 2 blocks below z=0)
    await page.keyboard.down('Shift');
    await page.mouse.move(nx, ny);
    await page.mouse.down();
    await page.mouse.move(nx, ny + n0Box.height * 2, { steps: 6 });
    await page.waitForSelector('#inkTip:not(.wait):not(.bad):visible');
    const laneSwitchTip = (await page.textContent('#inkTip')) || '';
    expect(laneSwitchTip).toContain('移动 2 音');
    expect(laneSwitchTip).toContain('主线 +1');
    expect(laneSwitchTip).toContain('锁纵向');
    await page.mouse.up();
    await page.keyboard.up('Shift');

    // Simulation verifies after multi-note vertical lane switch, and one Ctrl+Z restores cleanly
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    expect(await page.textContent('#stats')).toContain('5 音符盒');
    await page.keyboard.press('Control+z');
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
  }, 30000);
});
