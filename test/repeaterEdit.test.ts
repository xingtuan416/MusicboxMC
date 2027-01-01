import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runSignals } from '../src/core/editor/signal';
import { repeaterKey } from '../src/core/editor/repeaters';
import type { ScoreNote } from '../src/core/editor/score';
import { parseLitematic } from '../src/core/litematic/build';
import { parseMidi } from '../src/core/midi/parse';
import { prepareEditor, type CircuitNote } from '../src/main/editor';
import { parseProject, stringifyProject } from '../src/renderer/studio/projectFile.js';
import { defaults } from '../src/renderer/studio/settings.js';

const { serveRenderer } = createRequire(resolve('test/repeaterEdit.test.ts'))(
  '../scripts/serve-renderer.cjs',
) as {
  serveRenderer: () => Promise<{ url: string; close: () => void }>;
};
const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].some(
  (root) => root && existsSync(resolve(root, 'Microsoft/Edge/Application/msedge.exe')),
);

function verifyWithSim(editor: ReturnType<typeof prepareEditor>) {
  const { view } = editor;
  if (!('button' in view && view.button)) throw new Error('Missing button');
  const hits = runSignals(
    {
      cells: view.cells,
      palette: view.palette,
      button: view.button,
      end: editor.result.stats.tickCount + 30,
    },
    () => {},
  );
  const notes = view.notes as CircuitNote[];
  expect(hits.sort()).toEqual(notes.map((n) => [n.t, n.x, n.y, n.z]).sort());
}

describe('vanilla-style repeater editing core', () => {
  it('shifts only downstream notes on the edited lane, leaves other lanes intact, and exports exact delay', () => {
    const score: ScoreNote[] = [
      { uid: 0, line: 0, tick: 2, key: 'harp', n: 6 },
      { uid: 1, line: 0, tick: 4, key: 'harp', n: 8 },
      { uid: 2, line: 0, tick: 6, key: 'harp', n: 10 },
      { uid: 3, line: 1, tick: 2, key: 'bass', n: 4 },
      { uid: 4, line: 1, tick: 4, key: 'bass', n: 6 },
      { uid: 5, line: 1, tick: 6, key: 'bass', n: 8 },
    ];
    const base = prepareEditor({ score }, 'two-lanes.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });
    verifyWithSim(base);
    const delay = base.view.delay;

    // Pick the 2nd repeater on lane 0 (driving uid 1 & downstream uid 2, after uid 0).
    const note1 = (base.view.notes as CircuitNote[]).find((n) => n.uid === 1)!;
    const targetKey = repeaterKey(note1.root, note1.y, note1.z);
    const meta = base.view.repeaters[targetKey]!;
    expect(meta).toBeDefined();
    expect(meta.protectedReason).toBeUndefined();
    expect(meta.defaultDelay).toBe(1);

    // Edit that repeater from 1 -> 4 (+6 game ticks downstream on lane 0 ONLY).
    const edit = { x: meta.x, y: meta.y, z: meta.z, delay: 4 };
    const edited = prepareEditor({ score, repeaters: [edit] }, 'two-lanes.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });
    verifyWithSim(edited);

    const byUid = new Map((edited.view.notes as CircuitNote[]).map((n) => [n.uid!, n.t - delay]));
    expect(byUid.get(0)).toBe(2); // upstream untouched
    expect(byUid.get(1)).toBe(10); // +6 game ticks
    expect(byUid.get(2)).toBe(12); // +6 game ticks (no compensation!)
    expect(byUid.get(3)).toBe(2); // lane 1 completely untouched
    expect(byUid.get(4)).toBe(4);
    expect(byUid.get(5)).toBe(6);

    // Encode with repeater override -> exported .litematic block has delay='4'; re-encoding with [] restores '1'.
    const findDelay = (bytes: Uint8Array) => {
      const lit = parseLitematic(gzipSync(bytes));
      for (const r of lit.regions) {
        for (let i = 0; i < r.indices.length; i++) {
          const state = r.palette[r.indices[i]!]!;
          if (state.name !== 'minecraft:repeater') continue;
          const sx = Math.abs(r.size.x);
          const sz = Math.abs(r.size.z);
          const bx = i % sx;
          const bz = Math.floor(i / sx) % sz;
          const by = Math.floor(i / (sx * sz));
          const wx = r.position.x + bx;
          const wy = r.position.y + by;
          const wz = r.position.z + bz;
          if (wx === edit.x && wy === edit.y && wz === edit.z) return state.properties?.delay;
        }
      }
      return undefined;
    };
    expect(findDelay(base.encode([], undefined, [edit]))).toBe('4');
    expect(findDelay(base.encode([], undefined, []))).toBe('1');
  });

  it('protects auto-wiring start sync repeaters, lateral 4+ chord banks, and lane-ride structures', () => {
    // 10 lanes with late starts force multi-column start wiring sync repeaters (x < 0)
    const wideScore: ScoreNote[] = Array.from({ length: 10 }, (_, i) => ({
      uid: i,
      line: i,
      tick: i % 2 === 0 ? 2 : 20,
      key: 'harp' as const,
      n: i % 25,
    }));
    const multi = prepareEditor({ score: wideScore }, 'wide.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
      laneRide: false,
    });
    const startProtected = Object.values(multi.view.repeaters).filter(
      (r) => r.protectedReason === 'start_wiring',
    );
    expect(startProtected.length).toBeGreaterThan(0);
    // Refusing edits to protected start-wiring repeaters throws without mutating
    const firstStart = startProtected[0]!;
    expect(() =>
      multi.encode([], undefined, [{ x: firstStart.x, y: firstStart.y, z: firstStart.z, delay: 3 }]),
    ).toThrow(/自动接线同步区/);

    // Lane-ride circuit (happy-birthday-16.mid): corridor & host upstream repeaters are protected!
    const rideSong = parseMidi(readFileSync('test/fixtures/happy-birthday-16.mid'));
    const ridden = prepareEditor({ song: rideSong }, 'happy-birthday-16.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
      laneRide: true,
    });
    expect(ridden.view.lanes.some((l) => l[2] !== undefined)).toBe(true);
    const corridorProtected = Object.values(ridden.view.repeaters).filter(
      (r) => r.protectedReason === 'lane_ride_corridor',
    );
    const hostProtected = Object.values(ridden.view.repeaters).filter(
      (r) => r.protectedReason === 'lane_ride_host',
    );
    expect(corridorProtected.length).toBeGreaterThan(0);
    expect(hostProtected.length).toBeGreaterThan(0);

    // Imported MIDI preserves its original timing even though new-score default spacing is 1 tick.
    const song = parseMidi(readFileSync('test/fixtures/redstone-overture.mid'));
    const midiEd = prepareEditor({ song }, 'overture.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });
    expect(midiEd.view.notes.length).toBe(95);
    verifyWithSim(midiEd);

    // Lateral 4+ chord protects its parallel chord branch repeaters; conveyor 4+ allows editing its single driver.
    const chord4: ScoreNote[] = [0, 1, 2, 3].map((uid) => ({
      uid,
      line: 0,
      tick: 4,
      key: 'harp',
      n: uid * 2,
    }));
    const lat = prepareEditor({ score: chord4 }, 'lat.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'lateral',
    });
    const latProtected = Object.values(lat.view.repeaters).filter(
      (r) => r.protectedReason === 'lateral_chord',
    );
    expect(latProtected).toHaveLength(4);

    const conv = prepareEditor({ score: chord4 }, 'conv.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });
    const convEditable = Object.values(conv.view.repeaters).filter((r) => !r.protectedReason);
    expect(convEditable).toHaveLength(1);
    const convEdited = prepareEditor(
      {
        score: chord4,
        repeaters: [{ x: convEditable[0]!.x, y: convEditable[0]!.y, z: convEditable[0]!.z, delay: 4 }],
      },
      'conv.mid',
      { autoWire: true, annotateLanes: false, redstoneLayout: 'conveyor' },
    );
    verifyWithSim(convEdited);
    expect(convEdited.view.notes.every((n) => n.t === 8)).toBe(true);
  });

  it('round-trips repeater edits cleanly in .musicbox project files and rejects invalid entries', () => {
    const doc = {
      name: '测试.mid',
      midi: null,
      cfg: defaults(),
      bpm: 120,
      spacing: 1,
      lanes: ['主线 1'],
      score: [
        { uid: 0, line: 0, tick: 2, key: 'harp', n: 6 },
        { uid: 1, line: 0, tick: 4, key: 'harp', n: 8 },
      ],
      repeaters: [{ x: 2, y: 1, z: 0, delay: 3 }],
    };
    const serialized = stringifyProject(doc);
    expect(parseProject(serialized)).toEqual(doc);
    expect(() => stringifyProject({ ...doc, repeaters: [{ x: 2, y: 1, z: 0, delay: 5 }] })).toThrow();
    expect(() =>
      stringifyProject({
        ...doc,
        repeaters: [
          { x: 2, y: 1, z: 0, delay: 2 },
          { x: 2, y: 1, z: 0, delay: 3 },
        ],
      }),
    ).toThrow();
  });
});

describe.skipIf(!edge && !existsSync(chromium.executablePath()))(
  'repeater editing and 1-tick default E2E',
  () => {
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

    it('defaults new scores to 1-tick spacing, cycles repeaters on right-click, opens 1-4 popover on double-click, and verifies simulation', async () => {
      await page.setViewportSize({ width: 1280, height: 860 });
      await page.goto(server.url);
      await page.click('#newScore');

      // Verify 1-tick default spacing
      expect(await page.getAttribute('#penSteps [data-step="1"]', 'aria-pressed')).toBe('true');
      expect(await page.textContent('#stepDuration')).toBe('0.1 秒');

      const grid = await page.locator('#grid').boundingBox();
      if (!grid) throw new Error('Missing canvas');
      const waitNotes = (n: number) =>
        page.waitForFunction(
          (expected) => document.getElementById('stats')?.textContent?.startsWith(expected + ' 音符盒'),
          n,
        );

      // Place 3 notes at 1-tick spacing: x=1 (t=2), x=3 (t=4), x=5 (t=6)
      const noteBoxes = [];
      let x = grid.x + grid.width / 4;
      let y = grid.y + grid.height / 2;
      for (let i = 1; i <= 3; i++) {
        await page.mouse.move(x, y);
        await page.waitForSelector('#inkTip:not(.wait):visible');
        await page.mouse.click(x, y);
        await waitNotes(i);
        const box = await page.locator('#lift').boundingBox();
        if (!box) throw new Error('Missing placed note');
        noteBoxes.push(box);
        x = box.x + box.width * 2.5;
        y = box.y + box.height / 2;
        await page.keyboard.press('Escape');
      }
      await page.keyboard.press('v');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');

      // Repeater between note 1 (x=1) and note 2 (x=3) sits at x=2 (halfway between noteBoxes[0] and noteBoxes[1])
      const repX =
        (noteBoxes[0]!.x + noteBoxes[0]!.width / 2 + noteBoxes[1]!.x + noteBoxes[1]!.width / 2) / 2;
      const repY = noteBoxes[0]!.y + noteBoxes[0]!.height / 2;
      const note1X = noteBoxes[0]!.x + noteBoxes[0]!.width / 2;
      const note2X = noteBoxes[1]!.x + noteBoxes[1]!.width / 2;
      const note3X = noteBoxes[2]!.x + noteBoxes[2]!.width / 2;

      // Initial note timings: 2 ticks (0.10 s), 4 ticks (0.20 s), 6 ticks (0.30 s)
      await page.mouse.click(note3X, repY);
      expect(await page.textContent('#when')).toContain('6 刻');

      // Right-click repeater at x=2: cycles 1 -> 2 -> 3 -> 4 -> 1
      await page.mouse.click(repX, repY, { button: 'right' });
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      await page.mouse.click(note1X, repY);
      expect(await page.textContent('#when')).toContain('2 刻'); // upstream untouched
      await page.mouse.click(note2X, repY);
      expect(await page.textContent('#when')).toContain('6 刻'); // shifted +2 ticks
      await page.mouse.click(note3X, repY);
      expect(await page.textContent('#when')).toContain('8 刻'); // shifted +2 ticks (no compensation)

      // Cycle 3 more times: 2 -> 3 -> 4 -> 1
      for (let k = 0; k < 3; k++) {
        await page.mouse.click(repX, repY, { button: 'right' });
      }
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      await page.mouse.click(note3X, repY);
      expect(await page.textContent('#when')).toContain('6 刻'); // back to 1-tick delay!

      // Double-click repeater -> opens small 1-4 panel (without any keep-timing toggle)
      await page.mouse.dblclick(repX, repY);
      await page.waitForSelector('#repeaterPop:visible');
      expect(await page.locator('#repSteps button').count()).toBe(4);
      await page.click('#repSteps [data-delay="4"]');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      expect(await page.textContent('#repInfo')).toContain('4 档');
      await page.keyboard.press('Escape');
      expect(await page.isVisible('#balloon')).toBe(false);
      await page.mouse.click(note2X, repY);
      expect(await page.textContent('#when')).toContain('10 刻');
      await page.mouse.click(note3X, repY);
      expect(await page.textContent('#when')).toContain('12 刻');

      // Single-step undo/redo restores 6 ticks and redoes to 12 ticks
      await page.keyboard.press('Control+z');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      await page.mouse.click(note3X, repY);
      expect(await page.textContent('#when')).toContain('6 刻');
      await page.keyboard.press('Control+y');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      await page.mouse.click(note3X, repY);
      expect(await page.textContent('#when')).toContain('12 刻');

      await page.keyboard.press('Escape');
      await page.waitForSelector('#layout:visible');

      // Reflow must preserve the repeater override and its base score, rather than marking every downstream note edited.
      const dirtyBeforeLayout = await page.textContent('#dirty');
      expect(dirtyBeforeLayout).toContain('1 处中继器');
      await page.selectOption('#layout', 'lateral');
      await page.waitForFunction(() => document.getElementById('notice')?.textContent.includes('已切换布线'));
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      await page.mouse.click(note3X, repY);
      expect(await page.textContent('#when')).toContain('12 刻');
      expect(await page.textContent('#dirty')).toBe(dirtyBeforeLayout);
      const [layoutDownload] = await Promise.all([page.waitForEvent('download'), page.click('#saveProject')]);
      const layoutPath = await layoutDownload.path();
      if (!layoutPath) throw new Error('Missing layout project download');
      const layoutProject = JSON.parse(readFileSync(layoutPath, 'utf8')) as {
        settings: { redstoneLayout: string };
        notes: { tick: number }[] | null;
        repeaters: { x: number; y: number; z: number; delay: number }[];
      };
      expect(layoutProject.settings.redstoneLayout).toBe('lateral');
      expect(layoutProject.notes?.map((note) => note.tick)).toEqual([2, 4, 6]);
      expect(layoutProject.repeaters).toEqual([{ x: 2, y: 1, z: 0, delay: 4 }]);
      await page.keyboard.press('Control+z');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      await page.mouse.click(note3X, repY);
      expect(await page.textContent('#when')).toContain('12 刻');
      expect(await page.textContent('#dirty')).toBe(dirtyBeforeLayout);

      // Reopen a .musicbox project containing a repeater override + protected start-wiring refusal in UI
      const projectJson = stringifyProject({
        name: '两轨测试.mid',
        midi: null,
        cfg: { ...defaults(), laneRide: false },
        bpm: 120,
        spacing: 1,
        lanes: ['主线 1', '主线 2'],
        score: [
          { uid: 0, line: 0, tick: 2, key: 'harp', n: 6 },
          { uid: 1, line: 0, tick: 4, key: 'harp', n: 8 },
          { uid: 2, line: 1, tick: 20, key: 'bass', n: 4 },
        ],
        repeaters: [{ x: 2, y: 1, z: 0, delay: 4 }],
      });
      await page.setInputFiles('#file', {
        name: 'reopen.musicbox',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(projectJson, 'utf8'),
      });
      // Dismiss unsaved confirmation dialog
      await page.click('#ok');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      expect(await page.textContent('#dirty')).toContain('1 处中继器');

      // Verify protected start-wiring repeater refuses edit with a clear notice
      // Start-wiring output repeater for lane 0 is at x=-1, z=0 (two blocks left of note 0 at x=1, z=0)
      await page.locator('#trackList .laneItem').first().click();
      const n0Box = await page.locator('#lift').boundingBox();
      if (!n0Box) throw new Error('Missing lane 0 note');
      await page.keyboard.press('Escape');
      // x=-1 is 2 blocks left of note 0 (x=1)
      const startRepX = n0Box.x + n0Box.width / 2 - n0Box.width * 2;
      const startRepY = n0Box.y + n0Box.height / 2;
      await page.mouse.click(startRepX, startRepY, { button: 'right' });
      await page.waitForSelector('#notice:visible');
      expect(await page.textContent('#notice')).toContain('自动接线同步区');
      expect(await page.textContent('#props')).toContain('自动接线同步区');
    }, 25000);
  },
);
