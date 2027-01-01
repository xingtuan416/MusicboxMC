import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CustomWire } from '../src/core/editor/customWire';
import type { ScoreNote } from '../src/core/editor/score';
import { runSignals } from '../src/core/editor/signal';
import { parseLitematic } from '../src/core/litematic/build';
import { prepareEditor, type CircuitNote } from '../src/main/editor';
import { parseProject, stringifyProject } from '../src/renderer/studio/projectFile.js';
import { defaults } from '../src/renderer/studio/settings.js';
import {
  analyzePowerSources,
  appendOrthogonalCell,
  planCustomWire,
} from '../src/renderer/studio/wirePlan.js';

const { serveRenderer } = createRequire(resolve('test/wireTool.test.ts'))(
  '../scripts/serve-renderer.cjs',
) as {
  serveRenderer: () => Promise<{ url: string; close: () => void }>;
};
const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].some(
  (root) => root && existsSync(resolve(root, 'Microsoft/Edge/Application/msedge.exe')),
);

function starterEnv() {
  const cells = new Int32Array([-2, 1, 0, 0, -1, 1, 0, 1, -1, 0, 0, 2]);
  const palette: [string, Record<string, string>?][] = [
    ['stone_button', { facing: 'west' }],
    ['gold_block', {}],
    ['stone', {}],
  ];
  const base = analyzePowerSources(cells, palette, { x: -2, y: 1, z: 0 }, 1);
  return { ...base, existingLaneZs: new Set([0]), existingLines: new Set([0]) };
}

function verifyCircuit(editor: ReturnType<typeof prepareEditor>) {
  const { view } = editor;
  if (!('button' in view && view.button)) throw new Error('Missing start button');
  const hits = runSignals(
    {
      cells: view.cells,
      palette: view.palette,
      button: view.button,
      end: editor.result.stats.tickCount + 40,
    },
    () => {},
  );
  const notes = view.notes as CircuitNote[];
  expect(hits.sort()).toEqual(notes.map((n) => [n.t, n.x, n.y, n.z]).sort());
}

describe('custom redstone wire planning & core simulation', () => {
  it('builds orthogonal paths with turns and supports backtracking', () => {
    let path = appendOrthogonalCell([], { x: -1, z: 0 });
    path = appendOrthogonalCell(path, { x: -1, z: 2 });
    expect(path).toEqual([
      { x: -1, z: 0 },
      { x: -1, z: 1 },
      { x: -1, z: 2 },
    ]);
    path = appendOrthogonalCell(path, { x: 2, z: 2 });
    expect(path).toEqual([
      { x: -1, z: 0 },
      { x: -1, z: 1 },
      { x: -1, z: 2 },
      { x: 0, z: 2 },
      { x: 1, z: 2 },
      { x: 2, z: 2 },
    ]);
    // Backtracking pops the previous cell
    path = appendOrthogonalCell(path, { x: 1, z: 2 });
    expect(path.at(-1)).toEqual({ x: 1, z: 2 });
  });

  it('plans a turned wire from the gold block, auto-inserts repeaters beyond 15 cells, and opens a playable lane', () => {
    const env = starterEnv();
    // Long L-shaped wire: south 3 cells, then east 18 cells (total 21 cells > 15 -> needs auto-repeater!)
    let path = [{ x: -1, z: 0 }];
    path = appendOrthogonalCell(path, { x: -1, z: 3 });
    path = appendOrthogonalCell(path, { x: 17, z: 3 });
    const plan = planCustomWire(path, env, { wireId: 1 });
    expect(plan.valid).toBe(true);
    expect(plan.powered).toBe(true);
    expect(plan.repeatersAdded).toBeGreaterThanOrEqual(1);
    expect(plan.wire?.lane).toMatchObject({
      line: 1,
      z: 3,
      startX: 18,
      baseDelayRt: plan.repeatersAdded,
    });
    expect(plan.wire!.lane!.tailStrength).toBeGreaterThanOrEqual(2);

    // Place notes on BOTH base lane 0 and the newly branched custom lane 1, simulate & export!
    const score: ScoreNote[] = [
      { uid: 0, line: 0, tick: 2, key: 'harp', n: 6 },
      { uid: 1, line: 1, tick: 2, key: 'bell', n: 12 },
      { uid: 2, line: 1, tick: 6, key: 'bell', n: 15 },
    ];
    const editor = prepareEditor({ score, customWires: [plan.wire as CustomWire] }, 'custom-branch.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });
    verifyCircuit(editor);

    // Verify the custom lane notes trigger at tick + wire repeater delay * 2!
    const byUid = new Map((editor.view.notes as CircuitNote[]).map((n) => [n.uid!, n.t]));
    const addedReps = plan.repeatersAdded ?? 0;
    expect(byUid.get(0)).toBe(2);
    expect(byUid.get(1)).toBe(2 + addedReps * 2);
    expect(byUid.get(2)).toBe(6 + addedReps * 2);

    // Verify exported .litematic contains real stone bases, cornered redstone dust with connections, and no overlapping regions!
    const parsed = parseLitematic(gzipSync(editor.encode()));
    expect(parsed.regions.length).toBeGreaterThan(0);
    // Check non-overlapping bounding boxes across all exported regions
    for (let i = 0; i < parsed.regions.length; i++) {
      const a = parsed.regions[i]!;
      const ax0 = a.position.x,
        ax1 = a.position.x + Math.abs(a.size.x) - 1;
      const az0 = a.position.z,
        az1 = a.position.z + Math.abs(a.size.z) - 1;
      for (let j = i + 1; j < parsed.regions.length; j++) {
        const b = parsed.regions[j]!;
        const bx0 = b.position.x,
          bx1 = b.position.x + Math.abs(b.size.x) - 1;
        const bz0 = b.position.z,
          bz1 = b.position.z + Math.abs(b.size.z) - 1;
        const overlap = ax0 <= bx1 && ax1 >= bx0 && az0 <= bz1 && az1 >= bz0;
        expect(overlap).toBe(false);
      }
    }
    const paletteNames = parsed.regions.flatMap((r) => r.palette.map((p) => p.name));
    expect(paletteNames).toContain('minecraft:redstone_wire');
    expect(paletteNames).toContain('minecraft:repeater');
    expect(paletteNames).toContain('minecraft:stone');
    expect(paletteNames).toContain('minecraft:note_block');

    // Verify corner cell (-1, 1, 3) has BOTH north='side' and east='side'!
    let cornerProps: Record<string, string> | undefined;
    for (const r of parsed.regions) {
      const sx = Math.abs(r.size.x);
      const sz = Math.abs(r.size.z);
      for (let idx = 0; idx < r.indices.length; idx++) {
        const bx = idx % sx;
        const bz = Math.floor(idx / sx) % sz;
        const by = Math.floor(idx / (sx * sz));
        if (r.position.x + bx === -1 && r.position.y + by === 1 && r.position.z + bz === 3) {
          cornerProps = r.palette[r.indices[idx]!]?.properties;
        }
      }
    }
    expect(cornerProps?.north).toBe('side');
    expect(cornerProps?.east).toBe('side');
  });

  it('rejects duplicate occupancy, 0-gap U-turn self-crosstalk, and adjacent-track crosstalk', () => {
    const env = starterEnv();
    // 1. Duplicate occupancy: dragging back onto the gold block or button
    const dup = planCustomWire(
      [
        { x: -1, z: 0 },
        { x: -2, z: 0 },
      ],
      env,
    );
    expect(dup.valid).toBe(false);
    expect(dup.bad).toMatch(/已有方块|重复占位/);

    // 2. Self-crosstalk: tight U-turn with 0 gap
    const uturn = planCustomWire(
      [
        { x: -1, z: 0 },
        { x: -1, z: 1 },
        { x: -1, z: 2 },
        { x: 0, z: 2 },
        { x: 0, z: 1 },
      ],
      env,
    );
    expect(uturn.valid).toBe(false);
    expect(uturn.bad).toMatch(/串电/);

    // 3. Adjacent track crosstalk: drawing at z=1 right beside lane 0 at z=0
    const baseEd = prepareEditor({ score: [{ uid: 0, line: 0, tick: 2, key: 'harp', n: 6 }] }, 'one.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });
    const btn = 'button' in baseEd.view ? baseEd.view.button : undefined;
    const envWithLane0 = {
      ...analyzePowerSources(baseEd.view.cells, baseEd.view.palette, btn!, 1),
      existingLaneZs: new Set([0]),
      existingLines: new Set([0]),
    };
    const crosstalk = planCustomWire(
      [
        { x: -1, z: 0 },
        { x: -1, z: 1 },
        { x: 0, z: 1 },
      ],
      envWithLane0,
    );
    expect(crosstalk.valid).toBe(false);
    expect(crosstalk.bad).toMatch(/串电/);
  });

  it('works from a blank sketch (0 base notes) and round-trips custom wires in .musicbox projects', () => {
    const env = starterEnv();
    const path = appendOrthogonalCell(appendOrthogonalCell([{ x: -1, z: 0 }], { x: -1, z: 2 }), {
      x: 1,
      z: 2,
    });
    const plan = planCustomWire(path, env, { wireId: 1 });
    expect(plan.valid).toBe(true);
    const wire = plan.wire as CustomWire;

    // 0 base notes + 2 notes placed directly on the custom-wired track
    const score: ScoreNote[] = [
      { uid: 0, line: wire.lane!.line, tick: 2, key: 'flute', n: 10 },
      { uid: 1, line: wire.lane!.line, tick: 4, key: 'flute', n: 14 },
    ];
    const ed = prepareEditor({ score, customWires: [wire] }, 'blank-wire.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });
    verifyCircuit(ed);
    expect(ed.view.notes.length).toBe(2);

    const project = {
      name: '自绘测试.mid',
      midi: null,
      cfg: defaults(),
      bpm: 120,
      spacing: 1,
      lanes: ['主线 1', wire.lane!.name],
      score,
      wires: [wire],
    };
    expect(parseProject(stringifyProject(project))).toEqual(project);
  });
});

describe.skipIf(!edge && !existsSync(chromium.executablePath()))('redstone wire tool E2E', () => {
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

  it('draws a turned wire from the start gold block, adds notes on the new track, verifies simulation, and supports undo/redo', async () => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(server.url);
    await page.click('#newScore');

    const grid = await page.locator('#grid').boundingBox();
    if (!grid) throw new Error('Missing canvas');

    // Locate the gold block by inspecting the canvas geometry:
    // On blank sketch home(), scale = 46, ox = 38 - (-2.65)*46 = 159.9, oy = (H + 26)/2 - 23.
    // Let's find the exact screen coordinate of (-1, 0) via single-clicking the button/gold area or hovering.
    await page.keyboard.press('v');
    const findCell = async (targetX: number, targetZ: number) => {
      // Hover across canvas to locate gold_block at (-1, 1, 0) and derive exact ox, oy, scale.
      let goldPx: { x: number; y: number } | null = null;
      for (let px = grid.x + 80; px < grid.x + 280; px += 12) {
        const py = grid.y + grid.height / 2 + 12;
        await page.mouse.move(px, py);
        const text = await page.textContent('#tip');
        if (text && text.includes('金块') && text.includes('-1, 1, 0')) {
          goldPx = { x: px, y: py };
          break;
        }
      }
      if (!goldPx) throw new Error('Could not locate gold block on blank sketch');
      const scaleText = (await page.textContent('#scale')) || '100%';
      const scale = (parseFloat(scaleText) / 100) * 46;
      return {
        x: goldPx.x + (targetX - -1) * scale,
        y: goldPx.y + (targetZ - 0) * scale,
        scale,
      };
    };

    const gold = await findCell(-1, 0);
    const cellPt = (tx: number, tz: number) => ({
      x: gold.x + (tx - -1) * gold.scale,
      y: gold.y + (tz - 0) * gold.scale,
    });

    // Switch to Redstone Wire tool (W)
    await page.keyboard.press('w');
    expect(await page.getAttribute('#wire', 'aria-pressed')).toBe('true');

    // 1. Test duplicate occupancy conflict: drag onto button (-2, 0) -> shows red conflict and does NOT commit
    const btnPt = cellPt(-2, 0);
    await page.mouse.move(gold.x, gold.y);
    await page.mouse.down();
    await page.mouse.move(btnPt.x, btnPt.y, { steps: 4 });
    await page.waitForSelector('#inkTip.bad:visible');
    expect(await page.textContent('#inkTip')).toMatch(/重复占位|已有方块/);
    await page.mouse.up();
    expect(await page.textContent('#dirty')).toBe('');

    // 2. Draw a real turned wire from gold block (-1,0) -> (-1,2) -> (1,2) to branch a new track at z=2!
    const corner = cellPt(-1, 2);
    const tail = cellPt(1, 2);
    await page.mouse.move(gold.x, gold.y);
    await page.mouse.down();
    await page.mouse.move(corner.x, corner.y, { steps: 6 });
    await page.mouse.move(tail.x, tail.y, { steps: 6 });
    await page.waitForSelector('#inkTip:not(.bad):not(.wait):visible');
    expect(await page.textContent('#inkTip')).toContain('扩出新主线');
    await page.mouse.up();

    await page.waitForFunction(() => document.getElementById('dirty')?.textContent?.includes('1 条红石线'));
    expect(await page.textContent('#stats')).toContain('2 条主线');
    expect(await page.isEnabled('#export')).toBe(true);

    // 3. Switch to Pencil (B) and add a note on the newly branched track at (3, 2)!
    await page.keyboard.press('b');
    const noteSpot = cellPt(3, 2);
    await page.mouse.move(noteSpot.x, noteSpot.y);
    await page.waitForSelector('#inkTip:not(.wait):not(.bad):visible');
    await page.mouse.click(noteSpot.x, noteSpot.y);
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('1 音符盒'));
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    expect(await page.isEnabled('#play')).toBe(true);

    // 4. Undo removes the note, second undo removes the wire, redo brings both back!
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('0 音符盒'));
    expect(await page.textContent('#dirty')).toContain('1 条红石线');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => (document.getElementById('dirty')?.textContent || '') === '');
    await page.keyboard.press('Control+y');
    await page.waitForFunction(() => document.getElementById('dirty')?.textContent?.includes('1 条红石线'));
    await page.keyboard.press('Control+y');
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('1 音符盒'));
    await page.waitForSelector('#pulseInfo[data-verified="true"]');

    // 5. Reopen a .musicbox project containing a custom wire + notes on its new track and verify simulation
    const env = starterEnv();
    const savedWire = planCustomWire(
      appendOrthogonalCell(appendOrthogonalCell([{ x: -1, z: 0 }], { x: -1, z: 2 }), { x: 1, z: 2 }),
      env,
      { wireId: 1 },
    ).wire!;
    const projectJson = stringifyProject({
      name: '自绘工程重开.mid',
      midi: null,
      cfg: defaults(),
      bpm: 120,
      spacing: 1,
      lanes: ['主线 1', savedWire.lane!.name],
      score: [
        { uid: 0, line: savedWire.lane!.line, tick: 2, key: 'harp', n: 6 },
        { uid: 1, line: savedWire.lane!.line, tick: 4, key: 'harp', n: 10 },
      ],
      wires: [savedWire],
    });
    await page.setInputFiles('#file', {
      name: 'wire-reopen.musicbox',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(projectJson, 'utf8'),
    });
    await page.click('#ok');
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('2 音符盒'));
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    expect(await page.textContent('#dirty')).toContain('1 条红石线');
  }, 30000);
});
