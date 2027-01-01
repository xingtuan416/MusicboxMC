import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Midi } from '@tonejs/midi';
import { chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CustomWire } from '../src/core/editor/customWire';
import type { ScoreNote } from '../src/core/editor/score';
import { runSignals } from '../src/core/editor/signal';
import { hearingSpot } from '../src/core/layout/hearing';
import type { TrackSkeleton } from '../src/core/layout/types';
import { parseLitematic } from '../src/core/litematic/build';
import { instrumentFromName } from '../src/core/palette/instrumentMap';
import { prepareEditor, type CircuitNote } from '../src/main/editor';
import { INSTRUMENT_NAMES, instrumentName } from '../src/renderer/instruments.js';
import { INSTRUMENT_KEYS } from '../src/renderer/studio/samples.js';
import {
  classifyUnsupportedFile,
  hasLayoutSettingChanges,
  resolveSyncedSample,
  reviewCounts,
  reviewEditTarget,
  useLocalPreview,
  wheelAction,
} from '../src/renderer/studio/studioLogic.js';
import { defaults } from '../src/renderer/studio/settings.js';
import { textureSeed } from '../src/renderer/studio/textures.js';
import {
  analyzePowerSources,
  analyzeWireDeletion,
  appendOrthogonalCell,
  customWireAt,
  isCustomWirePowered,
  planCustomWire,
} from '../src/renderer/studio/wirePlan.js';

const { serveRenderer } = createRequire(resolve('test/firstBatchFixes.test.ts'))(
  '../scripts/serve-renderer.cjs',
) as {
  serveRenderer: () => Promise<{ url: string; close: () => void }>;
};
const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].some(
  (root) => root && existsSync(resolve(root, 'Microsoft/Edge/Application/msedge.exe')),
);

function makeWidePianoMidiBuffer(): Buffer {
  const midi = new Midi();
  const track = midi.addTrack();
  track.name = 'Wide Piano';
  track.instrument.number = 0;
  // Span from C2 (36) to C7 (96) so smart/auto mode selects extended piano and native mode has overflow.
  const pitches = [36, 48, 60, 72, 84, 96];
  pitches.forEach((p, i) => {
    track.addNote({ midi: p, time: i * 0.25, duration: 0.2, velocity: 0.9 });
  });
  return Buffer.from(midi.toArray());
}

describe('first batch fixes: pure unit regressions', () => {
  it('syncs sample toggle with smart pack recommendation while preserving manual overrides (01)', () => {
    expect(resolveSyncedSample(false, true, true)).toBe(true);
    expect(resolveSyncedSample(true, false, true)).toBe(false);
    expect(resolveSyncedSample(true, false, false)).toBe(true);
    expect(resolveSyncedSample(false, true, false)).toBe(false);
  });

  it('classifies author and sample as non-layout light settings (06)', () => {
    const base = defaults();
    expect(hasLayoutSettingChanges(base, { ...base, author: 'Alice', sample: true })).toBe(false);
    expect(hasLayoutSettingChanges(base, { ...base, redstoneLayout: 'lateral' })).toBe(true);
    expect(hasLayoutSettingChanges(base, { ...base, transposeSemitones: 2 })).toBe(true);
    expect(hasLayoutSettingChanges(base, { ...base, excludeTracks: [0] })).toBe(true);
    expect(hasLayoutSettingChanges(base, { ...base, custom: { 0: 'flute' } })).toBe(true);
  });

  it('updates exported litematic author metadata without rebuilding layout (06)', () => {
    const score: ScoreNote[] = [{ uid: 0, line: 0, tick: 2, key: 'harp', n: 12 }];
    const ed = prepareEditor({ score }, 'author-test.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
      author: 'OriginalAuthor',
    });
    const parsed1 = parseLitematic(gzipSync(ed.encode()));
    expect(parsed1.metadata.author).toBe('OriginalAuthor');
    const parsed2 = parseLitematic(gzipSync(ed.encode([], undefined, [], 'UpdatedPlayer')));
    expect(parsed2.metadata.author).toBe('UpdatedPlayer');
  });

  it('deduplicates range warnings, separates technical details, and targets outOfRange when dropped (02)', () => {
    const model = {
      outside: 4,
      dropped: 4,
      pack: false,
      cfg: { outOfRange: 'drop', autoWire: true, commandPlayback: false },
      reports: [
        { code: 'OUT_OF_RANGE', title: '音符超出乐器音域', risk: true, count: 4, details: ['a'] },
        {
          code: 'INSTRUMENT_RANGE_OVERFLOW',
          title: '音域跨度超出两个八度',
          risk: true,
          count: 1,
          details: ['b'],
        },
        { code: 'STARTUP_LEAD_IN', title: '全曲统一延后', risk: false, count: 1, details: ['c'] },
      ],
    };
    const counts = reviewCounts(model, '');
    expect(counts.attentionCount).toBe(1);
    expect(counts.extraRisks).toHaveLength(0);
    expect(counts.technicalCount).toBe(3);
    expect(reviewEditTarget(model)).toEqual({ isPrefs: true, focusId: 'outOfRange' });
  });

  it('prevents trackpad horizontal swipe from zooming and smooths continuous wheel zoom (03)', () => {
    expect(wheelAction({ deltaX: 30, deltaY: 0, deltaMode: 0, ctrlKey: false }, 46)).toEqual({
      kind: 'pan',
      dx: 30,
    });
    expect(wheelAction({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false }, 46)).toEqual({
      kind: 'none',
    });
    expect(wheelAction({ deltaX: 40, deltaY: 2, deltaMode: 0, ctrlKey: false }, 46)).toEqual({
      kind: 'pan',
      dx: 40,
    });
    const notchOut = wheelAction({ deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false }, 46);
    expect(notchOut.kind).toBe('zoom');
    if (notchOut.kind === 'zoom') expect(notchOut.nextScale).toBeCloseTo(46 * Math.exp(-0.2), 4);
    const gentle = wheelAction({ deltaX: 0, deltaY: 4, deltaMode: 0, ctrlKey: false }, 46);
    expect(gentle.kind).toBe('zoom');
    if (gentle.kind === 'zoom') {
      expect(gentle.nextScale).toBeLessThan(46);
      expect(gentle.nextScale).toBeGreaterThan(45);
    }
  });

  it('analyzes custom wire lookup, power status, and cascading deletion impact (08)', () => {
    const parent: CustomWire = {
      id: 1,
      source: { x: -1, z: 0 },
      cells: [
        { x: -1, z: 1, kind: 'wire' },
        { x: -1, z: 2, kind: 'wire' },
      ],
      lane: { line: 1, z: 2, startX: 0, baseDelayRt: 0, tailStrength: 14, name: '支线 1' },
    };
    const child: CustomWire = {
      id: 2,
      source: { x: -1, z: 2 },
      cells: [
        { x: -1, z: 3, kind: 'wire' },
        { x: -1, z: 4, kind: 'wire' },
      ],
      lane: { line: 2, z: 4, startX: 0, baseDelayRt: 0, tailStrength: 12, name: '支线 2' },
    };
    const unpowered: CustomWire = {
      id: 3,
      cells: [{ x: 10, z: 10, kind: 'wire' }],
    };
    const wires = [parent, child, unpowered];
    expect(customWireAt(-1, 2, wires)?.id).toBe(1);
    expect(customWireAt(5, 0, wires)).toBeNull();
    const { view } = prepareEditor({ score: [], customWires: wires }, 'wire.mid', { autoWire: true });
    if (!('button' in view && view.button)) throw Error('No input');
    const { powered } = analyzePowerSources(view.cells, view.palette, view.button);
    expect(isCustomWirePowered(parent, powered)).toBe(true);
    expect(isCustomWirePowered(child, powered)).toBe(true);
    expect(isCustomWirePowered(unpowered, powered)).toBe(false);
    expect(isCustomWirePowered(child, new Map())).toBe(false);

    const events = [
      { uid: 0, line: 0, tick: 2, key: 'harp', n: 6 },
      { uid: 1, line: 1, tick: 2, key: 'harp', n: 8 },
      { uid: 2, line: 2, tick: 4, key: 'flute', n: 10 },
    ];
    const impact = analyzeWireDeletion(1, wires, events);
    expect(impact?.removedWires.map((w) => w.id)).toEqual([1, 2]);
    expect(impact?.dependentWires.map((w) => w.id)).toEqual([2]);
    expect(impact?.removedNotes.map((n) => n.uid)).toEqual([1, 2]);
  });

  it('unifies local preview condition across pencil and drag when custom wires exist (10)', () => {
    const fakeWire = { id: 1, cells: [{ x: 0, z: 3, kind: 'wire' }] };
    expect(useLocalPreview(1800, [])).toBe(false);
    expect(useLocalPreview(1801, [])).toBe(true);
    expect(useLocalPreview(1801, [fakeWire])).toBe(false);
    expect(useLocalPreview(5000, [fakeWire])).toBe(false);
  });

  it('classifies unsupported audio, NBS, LITEMATIC, and other files with clear guidance (14)', () => {
    for (const ext of ['mp3', 'flac', 'wav', 'm4a', 'ogg', 'ncm']) {
      const info = classifyUnsupportedFile(`demo.${ext}`);
      expect(info.kind).toBe('audio');
      expect(info.showTerms).toBe(true);
      expect(info.reason).toContain('.mid');
      expect(info.reason).toContain('.musicbox');
      expect(info.reason).toContain('.litematic');
    }
    const nbs = classifyUnsupportedFile('song.nbs');
    expect(nbs.kind).toBe('nbs');
    expect(nbs.reason).toContain('Note Block Studio');

    const lit = classifyUnsupportedFile('castle.litematic');
    expect(lit.kind).toBe('litematic');
    expect(lit.showTerms).toBe(false);
    expect(lit.reason).toContain('schematics');
    expect(lit.reason).toContain('.musicbox');

    const other = classifyUnsupportedFile('readme.txt');
    expect(other.kind).toBe('other');
    expect(other.reason).toContain('.musicbox');
    expect(other.reason).toContain('.litematic');
  });

  it('preserves custom wire repeater delay in core reflow and simulation (09)', () => {
    const cells = new Int32Array([-2, 1, 0, 0, -1, 1, 0, 1, -1, 0, 0, 2]);
    const palette: [string, Record<string, string>?][] = [
      ['stone_button', { facing: 'west' }],
      ['gold_block', {}],
      ['stone', {}],
    ];
    const env = {
      ...analyzePowerSources(cells, palette, { x: -2, y: 1, z: 0 }, 1),
      existingLaneZs: new Set([0]),
      existingLines: new Set([0]),
    };
    const path = appendOrthogonalCell(appendOrthogonalCell([{ x: -1, z: 0 }], { x: -1, z: 3 }), {
      x: 17,
      z: 3,
    });
    const plan = planCustomWire(path, env, { wireId: 1 });
    expect(plan.valid).toBe(true);
    const wire = structuredClone(plan.wire as CustomWire);
    const repCell = wire.cells.find((c) => c.kind === 'repeater')!;
    expect(repCell).toBeDefined();
    // Simulate editing the branch repeater from 1 -> 2 and adding a 2nd note on lane 0.
    repCell.delay = 2;
    wire.lane!.baseDelayRt += 1;

    const score: ScoreNote[] = [
      { uid: 0, line: 0, tick: 2, key: 'harp', n: 6 },
      { uid: 1, line: 0, tick: 4, key: 'harp', n: 8 },
      { uid: 2, line: wire.lane!.line, tick: 2, key: 'bell', n: 12 },
    ];
    const ed = prepareEditor({ score, customWires: [wire] }, 'rep-persist.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });
    const repMeta = ed.view.repeaters[`${repCell.x},1,${repCell.z}`];
    expect(repMeta?.delay).toBe(2);
    expect(repMeta?.defaultDelay).toBe(1);
    expect(ed.view.repeaterEdits).toEqual([{ x: repCell.x, y: 1, z: repCell.z, delay: 2 }]);
    if (!('button' in ed.view && ed.view.button)) throw new Error('Missing button');
    const hits = runSignals(
      {
        cells: ed.view.cells,
        palette: ed.view.palette,
        button: ed.view.button,
        end: ed.result.stats.tickCount + 30,
      },
      () => {},
    );
    const notes = ed.view.notes as CircuitNote[];
    expect(hits.sort()).toEqual(notes.map((n) => [n.t, n.x, n.y, n.z]).sort());
    expect(notes.find((n) => n.uid === 2)?.t).toBe(2 + wire.lane!.baseDelayRt * 2);
  });

  it('keeps lightweight optimizations exact: hearingSpot, textureSeed, precompiled aliases (24)', () => {
    const fakeTracks = [
      {
        placements: [
          { pos: { x: 0, y: 1, z: -6 }, block: 'minecraft:note_block' },
          { pos: { x: 1, y: 1, z: 14 }, block: 'minecraft:note_block' },
          { pos: { x: 2, y: 1, z: 99 }, block: 'minecraft:redstone_wire' },
        ],
      },
    ] as unknown as TrackSkeleton[];
    expect(hearingSpot(fakeTracks, 0)).toEqual({ playerZ: 0, hearingRadius: 14 });
    expect(hearingSpot(fakeTracks, null)).toEqual({ playerZ: 4, hearingRadius: 10 });

    expect(textureSeed('stone')).not.toBe(textureSeed('smooth_stone'));
    expect(textureSeed('sand')).not.toBe(textureSeed('soul_sand'));
    expect(instrumentFromName('Iron Xylophone 2')).toBe('iron_xylophone');
    expect(instrumentFromName('ContrAbass')).toBe('didgeridoo');
    expect(instrumentFromName('电钢琴')).toBe('pling');
  });

  it('keeps unified instrument display names consistent across all 16 instruments', () => {
    expect(Object.keys(INSTRUMENT_NAMES).sort()).toEqual([...INSTRUMENT_KEYS].sort());
    expect(instrumentName('piano')).toBe('扩展钢琴');
    expect(instrumentName('drums')).toBe('打击乐');
    expect(instrumentName('snare')).toBe('小军鼓');
    expect(instrumentName('chime')).toBe('风铃');
    expect(instrumentName('bit')).toBe('方波');
    expect(instrumentName('banjo')).toBe('班卓琴');
    expect(instrumentName('pling')).toBe('电子琴');
  });

  it('handles 3-level nested custom branches, edited repeaters, cascading deletion, and host unprotection (Phase 2 #15)', () => {
    const baseCells = new Int32Array([-2, 1, 0, 0, -1, 1, 0, 1, -1, 0, 0, 2]);
    const basePalette: [string, Record<string, string>?][] = [
      ['stone_button', { facing: 'west' }],
      ['gold_block', {}],
      ['stone', {}],
    ];

    // Level 1: wire1 taps gold block (-1,0) -> (-1,3) -> (16,3), auto-gets repeater R1; edit R1 -> 2 ticks.
    const env1 = {
      ...analyzePowerSources(baseCells, basePalette, { x: -2, y: 1, z: 0 }, 1),
      existingLaneZs: new Set([0]),
      existingLines: new Set([0]),
    };
    const path1 = appendOrthogonalCell(appendOrthogonalCell([{ x: -1, z: 0 }], { x: -1, z: 3 }), {
      x: 16,
      z: 3,
    });
    const plan1 = planCustomWire(path1, env1, { wireId: 1 });
    expect(plan1.valid).toBe(true);
    const wire1 = structuredClone(plan1.wire as CustomWire);
    const r1 = wire1.cells.find((c) => c.kind === 'repeater')!;
    expect(r1).toBeDefined();
    r1.delay = 2;
    wire1.lane!.baseDelayRt += 1;

    const ed1 = prepareEditor({ score: [], customWires: [wire1] }, 'nested.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });

    // Level 2: wire2 taps wire1 tail (16,3) -> (16,6) -> (33,6), auto-gets repeater R2; edit R2 -> 3 ticks.
    const env2 = {
      ...analyzePowerSources(ed1.view.cells, ed1.view.palette, { x: -2, y: 1, z: 0 }, 1),
      existingLaneZs: new Set([0, 3]),
      existingLines: new Set([0, wire1.lane!.line]),
    };
    const path2 = appendOrthogonalCell(appendOrthogonalCell([{ x: 16, z: 3 }], { x: 16, z: 6 }), {
      x: 33,
      z: 6,
    });
    const plan2 = planCustomWire(path2, env2, { wireId: 2 });
    expect(plan2.valid).toBe(true);
    const wire2 = structuredClone(plan2.wire as CustomWire);
    const r2 = wire2.cells.find((c) => c.kind === 'repeater')!;
    expect(r2).toBeDefined();
    r2.delay = 3;
    wire2.lane!.baseDelayRt += 2;

    const ed2 = prepareEditor({ score: [], customWires: [wire1, wire2] }, 'nested.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });

    // Level 3: wire3 taps wire2 tail (33,6) -> (33,9) -> (50,9), auto-gets repeater R3; edit R3 -> 4 ticks.
    const env3 = {
      ...analyzePowerSources(ed2.view.cells, ed2.view.palette, { x: -2, y: 1, z: 0 }, 1),
      existingLaneZs: new Set([0, 3, 6]),
      existingLines: new Set([0, wire1.lane!.line, wire2.lane!.line]),
    };
    const path3 = appendOrthogonalCell(appendOrthogonalCell([{ x: 33, z: 6 }], { x: 33, z: 9 }), {
      x: 50,
      z: 9,
    });
    const plan3 = planCustomWire(path3, env3, { wireId: 3 });
    expect(plan3.valid).toBe(true);
    const wire3 = structuredClone(plan3.wire as CustomWire);
    const r3 = wire3.cells.find((c) => c.kind === 'repeater')!;
    expect(r3).toBeDefined();
    r3.delay = 4;
    wire3.lane!.baseDelayRt += 3;

    const score: ScoreNote[] = [
      { uid: 1, line: wire1.lane!.line, tick: 2, key: 'harp', n: 6 },
      { uid: 2, line: wire2.lane!.line, tick: 2, key: 'flute', n: 10 },
      { uid: 3, line: wire3.lane!.line, tick: 2, key: 'bell', n: 14 },
    ];
    const ed3 = prepareEditor({ score, customWires: [wire1, wire2, wire3] }, 'nested.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });

    // Host repeaters R1 and R2 stay protected and keep their delays; leaf R3 stays editable at 4 ticks.
    expect(ed3.view.repeaters[`${r1.x},1,${r1.z}`]?.protectedReason).toBe('custom_branch_host');
    expect(ed3.view.repeaters[`${r1.x},1,${r1.z}`]?.delay).toBe(2);
    expect(ed3.view.repeaters[`${r2.x},1,${r2.z}`]?.protectedReason).toBe('custom_branch_host');
    expect(ed3.view.repeaters[`${r2.x},1,${r2.z}`]?.delay).toBe(3);
    expect(ed3.view.repeaters[`${r3.x},1,${r3.z}`]?.protectedReason).toBeUndefined();
    expect(ed3.view.repeaters[`${r3.x},1,${r3.z}`]?.delay).toBe(4);
    expect(ed3.view.repeaterEdits).toEqual([{ x: r3.x, y: 1, z: r3.z, delay: 4 }]);

    // Simulation verifies every note across all 3 nested levels fires at its exact delayed tick!
    if (!('button' in ed3.view && ed3.view.button)) throw new Error('Missing button');
    const hits3 = runSignals(
      {
        cells: ed3.view.cells,
        palette: ed3.view.palette,
        button: ed3.view.button,
        end: ed3.result.stats.tickCount + 40,
      },
      () => {},
    );
    const notes3 = ed3.view.notes as CircuitNote[];
    expect(hits3.sort()).toEqual(notes3.map((n) => [n.t, n.x, n.y, n.z]).sort());

    // Cascading delete of level-2 wire removes wire2 + wire3 and notes 2 + 3, leaving wire1 + note 1 intact.
    const del2 = analyzeWireDeletion(2, [wire1, wire2, wire3], score);
    expect(del2?.removedWires.map((w) => w.id)).toEqual([2, 3]);
    expect(del2?.removedNotes.map((n) => n.uid)).toEqual([2, 3]);

    // After deleting wire2 + wire3, R1 on wire1 is unprotected again and retains delay=2 in repeaterEdits!
    const edAfterDel2 = prepareEditor({ score: [score[0]!], customWires: [wire1] }, 'nested.mid', {
      autoWire: true,
      annotateLanes: false,
      redstoneLayout: 'conveyor',
    });
    expect(edAfterDel2.view.repeaters[`${r1.x},1,${r1.z}`]?.protectedReason).toBeUndefined();
    expect(edAfterDel2.view.repeaters[`${r1.x},1,${r1.z}`]?.delay).toBe(2);
    expect(edAfterDel2.view.repeaterEdits).toEqual([{ x: r1.x, y: 1, z: r1.z, delay: 2 }]);

    // Cascading delete of level-1 root removes all 3 wires and all 3 notes.
    const del1 = analyzeWireDeletion(1, [wire1, wire2, wire3], score);
    expect(del1?.removedWires.map((w) => w.id)).toEqual([1, 2, 3]);
    expect(del1?.removedNotes.map((n) => n.uid)).toEqual([1, 2, 3]);
  });
});

describe.skipIf(!edge && !existsSync(chromium.executablePath()))('first batch fixes: E2E regressions', () => {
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

  it('syncs simulated piano pack in auto mode, jumps to generation settings on dropped notes, and preserves edits on author/sample change (01, 02, 06)', async () => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(server.url);

    // Item 11 & 18: Platform scope badge visible and zero vertical scroll at 1366x768 with demo loaded.
    expect(await page.textContent('.platformBadge')).toContain('Minecraft Java 版');
    await page.setInputFiles('#file', 'test/fixtures/redstone-overture.mid');
    await page.waitForFunction(() => !document.getElementById('advanced')?.hasAttribute('disabled'));
    const noExtraScroll = await page.evaluate(
      () => document.documentElement.scrollHeight <= window.innerHeight + 1,
    );
    expect(noExtraScroll).toBe(true);

    // Load wide-range piano MIDI to test Item 01 (auto mode -> sample checked, native -> unchecked) and Item 02.
    await page.setInputFiles('#file', {
      name: 'wide-piano.mid',
      mimeType: 'audio/midi',
      buffer: makeWidePianoMidiBuffer(),
    });
    await page.waitForFunction(() => document.getElementById('songLabel')?.textContent === 'wide-piano');
    await page.click('#tracksBtn');
    await page.waitForSelector('#mixer[open]');
    expect(await page.textContent('label[for="sample"]')).toContain('模拟钢琴资源包');
    expect(await page.isChecked('#sample')).toBe(false);

    // Select 'auto' (智能推荐) -> should recommend extended piano and auto-enable #sample!
    await page.selectOption('#instrumentMode', 'auto');
    await page.waitForFunction(() => {
      const btn = document.getElementById('applyMix') as HTMLButtonElement | null;
      return Boolean(
        btn && !btn.disabled && (document.getElementById('sample') as HTMLInputElement)?.checked,
      );
    });
    expect(await page.isChecked('#sample')).toBe(true);

    // Switch back to 'native' -> #sample auto-turns off!
    await page.selectOption('#instrumentMode', 'native');
    await page.waitForFunction(() => {
      const btn = document.getElementById('applyMix') as HTMLButtonElement | null;
      return Boolean(
        btn && !btn.disabled && !(document.getElementById('sample') as HTMLInputElement)?.checked,
      );
    });
    expect(await page.isChecked('#sample')).toBe(false);

    // Set outOfRange = 'drop' and apply so we have dropped notes (Item 02).
    await page.click('#tabPrefs');
    await page.selectOption('#outOfRange', 'drop');
    await page.waitForFunction(() => !(document.getElementById('applyMix') as HTMLButtonElement)?.disabled);
    await page.click('#applyMix');
    await page.waitForFunction(() => !document.querySelector('#mixer[open]'));

    // Check unified reminder count & no duplicate INSTRUMENT_RANGE_OVERFLOW at top level.
    expect(await page.textContent('#reportLabel')).toContain('1 项提醒');
    await page.click('#reportBtn');
    await page.waitForSelector('#review[open]');
    expect(await page.textContent('#reviewTitle')).toContain('1 项提醒');
    expect(await page.locator('#issues > details.isRisk').count()).toBe(0);
    // Clicking '调整设置' opens 生成设置 (#prefPane) and focuses #outOfRange!
    await page.click('#reviewEdit');
    await page.waitForSelector('#mixer[open]');
    expect(await page.isVisible('#prefPane')).toBe(true);
    await page.waitForFunction(() => document.activeElement?.id === 'outOfRange');
    await page.click('#cancelMix');

    // Item 06: Edit 1 note in editor, then change ONLY author & sample -> no confirm dialog, edits preserved, exported author updated!
    await page.click('#advanced');
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    await page.locator('#trackList .laneItem').first().click();
    await page.click('#up');
    await page.keyboard.press('Escape');
    expect(await page.textContent('#dirty')).toContain('已改 1 音');

    let confirmTriggered = false;
    const onDialog = async (d: import('playwright-core').Dialog) => {
      confirmTriggered = true;
      await d.dismiss();
    };
    page.once('dialog', onDialog);
    await page.click('#mixTop');
    await page.waitForSelector('#mixer[open]');
    await page.click('#sample');
    await page.click('#tabPrefs');
    await page.click('#exportAdvanced summary');
    await page.fill('#author', 'TesterMC');
    await page.click('#applyMix');
    await page.waitForFunction(() => !document.querySelector('#mixer[open]'));
    page.off('dialog', onDialog);
    expect(confirmTriggered).toBe(false);
    expect(await page.textContent('#dirty')).toContain('已改 1 音');
    expect(await page.isEnabled('#undo')).toBe(true);

    // Export .litematic and confirm updated author metadata is inside the file!
    await page.click('#export');
    await page.waitForSelector('#review[open]');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#reviewSave')]);
    const path = await dl.path();
    if (!path) throw new Error('Missing exported schematic');
    const parsed = parseLitematic(readFileSync(path));
    expect(parsed.metadata.author).toBe('TesterMC');
    await page.click('#stepsDone');

    // Item 07: Saving .musicbox uses cached MIDI snapshot (does not fail even if original File slice throws).
    const [projSave] = await Promise.all([page.waitForEvent('download'), page.click('#saveProject')]);
    const projPath = await projSave.path();
    expect(projPath).toBeTruthy();
    const savedDoc = JSON.parse(readFileSync(projPath!, 'utf8')) as {
      midi: string | null;
      settings: { author: string };
    };
    expect(savedDoc.midi?.startsWith('TVRoZA')).toBe(true);
    expect(savedDoc.settings.author).toBe('TesterMC');
  }, 30000);

  it('keeps wire-only blank sketch reachable after returning, protects unsaved edits on rename/save, and deletes custom wires safely (04, 05, 08)', async () => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(server.url);
    await page.click('#newScore');

    const checkBeforeUnload = () =>
      page.evaluate(() => {
        const ev = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(ev);
        return ev.defaultPrevented;
      });

    // Fresh empty sketch: no unsaved warning.
    expect(await checkBeforeUnload()).toBe(false);

    // Rename blank sketch -> unsaved!
    await page.click('#title');
    await page.fill('#nameInput', '我的新曲');
    await page.click('#nameForm .gold');
    expect(await checkBeforeUnload()).toBe(true);

    // Save project -> clean again!
    await Promise.all([page.waitForEvent('download'), page.click('#saveProject')]);
    expect(await checkBeforeUnload()).toBe(false);

    // Locate gold block at (-1, 0) and draw a custom wire (0 notes).
    await page.keyboard.press('v');
    const grid = await page.locator('#grid').boundingBox();
    if (!grid) throw new Error('Missing canvas');
    let gold: { x: number; y: number; scale: number } | null = null;
    for (let px = grid.x + 80; px < grid.x + 280; px += 10) {
      const py = grid.y + grid.height / 2 + 12;
      await page.mouse.move(px, py);
      const tip = (await page.textContent('#tip')) || '';
      if (tip.includes('金块') && tip.includes('-1, 1, 0')) {
        const scale = (parseFloat((await page.textContent('#scale')) || '100%') / 100) * 46;
        gold = { x: px, y: py, scale };
        break;
      }
    }
    if (!gold) throw new Error('Could not find gold block');
    const cellPt = (tx: number, tz: number) => ({
      x: gold!.x + (tx - -1) * gold!.scale,
      y: gold!.y + tz * gold!.scale,
    });

    await page.keyboard.press('w');
    await page.mouse.move(gold.x, gold.y);
    await page.mouse.down();
    await page.mouse.move(cellPt(-1, 2).x, cellPt(-1, 2).y, { steps: 5 });
    await page.mouse.move(cellPt(1, 2).x, cellPt(1, 2).y, { steps: 5 });
    await page.waitForSelector('#inkTip:not(.bad):not(.wait):visible');
    await page.mouse.up();
    await page.waitForFunction(() => document.getElementById('dirty')?.textContent?.includes('1 条红石线'));
    expect(await checkBeforeUnload()).toBe(true);

    // Item 04: Return to quick page with wire-only blank sketch -> #paper stays visible, can re-enter & save!
    await page.click('#return');
    expect(await page.evaluate(() => document.body.classList.contains('empty'))).toBe(false);
    expect(await page.isVisible('#paper')).toBe(true);
    expect(await page.isEnabled('#advanced')).toBe(true);
    expect(await page.isVisible('#saveQuickProject')).toBe(true);
    await page.click('#advanced');

    // Item 08: Add a note on the branched custom lane, then delete the wire -> impact dialog warns about 1 dependent note!
    await page.keyboard.press('b');
    const branchNotePt = cellPt(3, 2);
    await page.mouse.move(branchNotePt.x, branchNotePt.y);
    await page.waitForSelector('#inkTip:not(.wait):not(.bad):visible');
    await page.mouse.click(branchNotePt.x, branchNotePt.y);
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('1 音符盒'));
    await page.keyboard.press('Escape');

    await page.keyboard.press('v');
    const wirePt = cellPt(0, 2);
    await page.mouse.click(wirePt.x, wirePt.y);
    await page.waitForSelector('#deleteCustomWire:visible');
    await page.click('#deleteCustomWire');
    await page.waitForSelector('#box[open]');
    expect(await page.textContent('#message')).toContain('1 个依赖音符');
    await page.click('#ok');
    await page.waitForFunction(() => (document.getElementById('dirty')?.textContent || '') === '');
    expect(await page.textContent('#stats')).toContain('0 音符盒');
    // Undo restores both the wire and the dependent note!
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.getElementById('dirty')?.textContent?.includes('1 条红石线'));
    expect(await page.textContent('#stats')).toContain('1 音符盒');

    // Save project, reopen it on a fresh load, and confirm the custom wire can STILL be deleted after reload!
    const [wireProj] = await Promise.all([page.waitForEvent('download'), page.click('#saveProject')]);
    const wireProjPath = await wireProj.path();
    if (!wireProjPath) throw new Error('Missing saved wire project');
    const wireProjBytes = readFileSync(wireProjPath);
    await page.goto(server.url);
    await page.setInputFiles('#file', {
      name: 'wire-reopen.musicbox',
      mimeType: 'application/octet-stream',
      buffer: wireProjBytes,
    });
    await page.waitForFunction(() => document.getElementById('dirty')?.textContent?.includes('1 条红石线'));
    await page.keyboard.press('v');
    await page.click('#start');
    const reopenedScale = (parseFloat((await page.textContent('#scale')) || '100%') / 100) * 46;
    let reopenedGold: { x: number; y: number } | null = null;
    for (
      let py = grid.y + 80;
      py < grid.y + grid.height - 40 && !reopenedGold;
      py += Math.max(12, reopenedScale * 0.5)
    ) {
      for (let px = grid.x + 60; px < grid.x + grid.width - 40; px += Math.max(10, reopenedScale * 0.5)) {
        await page.mouse.move(px, py);
        const tip = (await page.textContent('#tip')) || '';
        if (tip.includes('金块') && tip.includes('-1, 1, 0')) {
          reopenedGold = { x: px, y: py };
          break;
        }
      }
    }
    if (!reopenedGold) throw new Error('Could not locate gold block after reopening project');
    await page.mouse.click(reopenedGold.x + reopenedScale, reopenedGold.y + 2 * reopenedScale);
    await page.waitForSelector('#deleteCustomWire:visible');
    await page.click('#deleteCustomWire');
    await page.waitForSelector('#box[open]');
    await page.click('#ok');
    await page.waitForFunction(() => (document.getElementById('dirty')?.textContent || '') === '');
  }, 30000);

  it('keeps custom branch repeater at 2 ticks when adding another note on main line (09)', async () => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(server.url);
    await page.click('#newScore');

    const grid = await page.locator('#grid').boundingBox();
    if (!grid) throw new Error('Missing canvas');

    // Step 2: Place 1 note on main line 0.
    const firstX = grid.x + grid.width / 4;
    const midY = grid.y + (grid.height + 26) / 2;
    await page.mouse.move(firstX, midY);
    await page.waitForSelector('#inkTip:not(.wait):visible');
    await page.mouse.click(firstX, midY);
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('1 音符盒'));
    await page.keyboard.press('Escape');

    // Center on start button, then zoom out slightly so 18 cells east fits cleanly on screen.
    await page.click('#start');
    await page.keyboard.press('Escape');
    await page.click('#less');
    await page.click('#less');
    await page.keyboard.press('v');

    let gold: { x: number; y: number; scale: number } | null = null;
    const scale = (parseFloat((await page.textContent('#scale')) || '100%') / 100) * 46;
    for (let py = grid.y + 120; py < grid.y + grid.height - 60 && !gold; py += Math.max(12, scale * 0.6)) {
      for (let px = grid.x + 40; px < grid.x + grid.width - 80; px += Math.max(10, scale * 0.5)) {
        await page.mouse.move(px, py);
        const tip = (await page.textContent('#tip')) || '';
        if (tip.includes('金块') && tip.includes('-1, 1, 0')) {
          gold = { x: px, y: py, scale };
          break;
        }
      }
    }
    if (!gold) throw new Error('Could not locate gold block');
    const cellPt = (tx: number, tz: number) => ({
      x: gold!.x + (tx - -1) * gold!.scale,
      y: gold!.y + tz * gold!.scale,
    });

    // Step 3: Draw a long branch wire from gold block (-1,0) -> (-1,3) -> (16,3) until auto-repeater appears!
    await page.keyboard.press('w');
    await page.mouse.move(gold.x, gold.y);
    await page.mouse.down();
    await page.mouse.move(cellPt(-1, 3).x, cellPt(-1, 3).y, { steps: 5 });
    await page.mouse.move(cellPt(16, 3).x, cellPt(16, 3).y, { steps: 14 });
    await page.waitForSelector('#inkTip:not(.bad):not(.wait):visible');
    expect(await page.textContent('#inkTip')).toContain('自动补');
    await page.mouse.up();
    await page.waitForFunction(() => document.getElementById('dirty')?.textContent?.includes('1 条红石线'));

    // Find the exact branch repeater cell along z = 3!
    await page.keyboard.press('v');
    let repPt: { x: number; y: number } | null = null;
    let repWorld: { x: number; y: number; z: number } | null = null;
    for (let x = 0; x <= 16; x++) {
      const pt = cellPt(x, 3);
      await page.mouse.move(pt.x, pt.y);
      const tip = (await page.textContent('#tip')) || '';
      if (tip.includes('红石中继器')) {
        const coords = /(-?\d+),\s*(-?\d+),\s*(-?\d+)$/.exec(tip.trim());
        repPt = pt;
        if (coords) {
          repWorld = { x: Number(coords[1]), y: Number(coords[2]), z: Number(coords[3]) };
        }
        break;
      }
    }
    expect(repPt).not.toBeNull();
    expect(repWorld).not.toBeNull();

    // Step 4: Right-click branch repeater to change delay from 1 -> 2 档!
    await page.mouse.click(repPt!.x, repPt!.y, { button: 'right' });
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    await page.mouse.move(repPt!.x, repPt!.y);
    expect(await page.textContent('#tip')).toContain('2 档');

    // Step 5: Switch to Pencil (B) and add a 2nd note on original main line 0!
    await page.keyboard.press('b');
    const secondNotePt = cellPt(4, 0);
    await page.mouse.move(secondNotePt.x, secondNotePt.y);
    await page.waitForSelector('#inkTip:not(.wait):not(.bad):visible');
    await page.mouse.click(secondNotePt.x, secondNotePt.y);
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('2 音符盒'));
    await page.waitForSelector('#pulseInfo[data-verified="true"]');

    // Step 6: Branch repeater MUST STILL be 2 档 (did NOT snap back to 1 档)!
    await page.keyboard.press('Escape');
    await page.keyboard.press('v');
    await page.mouse.move(repPt!.x, repPt!.y);
    expect(await page.textContent('#tip')).toContain('2 档');

    // Save project, reopen cleanly on fresh page, and export .litematic -> branch repeater MUST STILL be 2 档!
    const [projDl] = await Promise.all([page.waitForEvent('download'), page.click('#saveProject')]);
    const projPath = await projDl.path();
    if (!projPath) throw new Error('Missing saved project');
    const projBytes = readFileSync(projPath);
    await page.goto(server.url);
    await page.setInputFiles('#file', {
      name: 'branch-repeater.musicbox',
      mimeType: 'application/octet-stream',
      buffer: projBytes,
    });
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('2 音符盒'));
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    expect(await page.textContent('#dirty')).toContain('1 处中继器');

    const [litDl] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
    const litPath = await litDl.path();
    if (!litPath) throw new Error('Missing exported schematic');
    const parsed = parseLitematic(readFileSync(litPath));
    let foundBranchDelay: string | undefined;
    for (const r of parsed.regions) {
      const sx = Math.abs(r.size.x);
      const sz = Math.abs(r.size.z);
      for (let i = 0; i < r.indices.length; i++) {
        const state = r.palette[r.indices[i]!]!;
        if (state.name !== 'minecraft:repeater') continue;
        const bx = i % sx;
        const bz = Math.floor(i / sx) % sz;
        const by = Math.floor(i / (sx * sz));
        if (
          r.position.x + bx === repWorld!.x &&
          r.position.y + by === repWorld!.y &&
          r.position.z + bz === repWorld!.z
        ) {
          foundBranchDelay = state.properties?.delay;
        }
      }
    }
    expect(foundBranchDelay).toBe('2');
    await page.waitForSelector('#steps[open]');
    await page.click('#stepsDone');
  }, 30000);

  it('cascades deletion and undo/redo cleanly across nested custom branches with edited repeaters (Phase 2 #15)', async () => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(server.url);
    await page.click('#newScore');

    const grid = await page.locator('#grid').boundingBox();
    if (!grid) throw new Error('Missing canvas');
    await page.click('#less');
    await page.click('#less');
    await page.waitForFunction(() => parseFloat(document.getElementById('scale')?.textContent || '100') < 70);
    await page.keyboard.press('v');

    const scale = (parseFloat((await page.textContent('#scale')) || '64%') / 100) * 46;
    let gold: { x: number; y: number } | null = null;
    for (let py = grid.y + 100; py < grid.y + grid.height - 60 && !gold; py += Math.max(12, scale * 0.6)) {
      for (let px = grid.x + 40; px < grid.x + grid.width - 80; px += Math.max(10, scale * 0.5)) {
        await page.mouse.move(px, py);
        const tip = (await page.textContent('#tip')) || '';
        if (tip.includes('金块') && tip.includes('-1, 1, 0')) {
          gold = { x: px, y: py };
          break;
        }
      }
    }
    if (!gold) throw new Error('Could not find gold block');
    const cellPt = (tx: number, tz: number) => ({
      x: gold!.x + (tx - -1) * scale,
      y: gold!.y + tz * scale,
    });

    // Level-1 branch wire1: (-1,0) -> (-1,2) -> (2,2).
    await page.keyboard.press('w');
    await page.mouse.move(gold.x, gold.y);
    await page.mouse.down();
    await page.mouse.move(cellPt(-1, 2).x, cellPt(-1, 2).y, { steps: 6 });
    await page.mouse.move(cellPt(2, 2).x, cellPt(2, 2).y, { steps: 6 });
    await page.waitForSelector('#inkTip:not(.bad):not(.wait):visible');
    await page.mouse.up();
    await page.waitForFunction(() => document.getElementById('dirty')?.textContent?.includes('1 条红石线'));

    // Level-2 branch wire2 tapping wire1 at (2,2) -> (2,5) -> (18,5) so wire2 auto-gets a repeater!
    await page.keyboard.press('w');
    await page.mouse.move(cellPt(2, 2).x, cellPt(2, 2).y);
    await page.mouse.down();
    await page.mouse.move(cellPt(2, 5).x, cellPt(2, 5).y, { steps: 6 });
    await page.mouse.move(cellPt(18, 5).x, cellPt(18, 5).y, { steps: 16 });
    await page.waitForSelector('#inkTip:not(.bad):not(.wait):visible');
    expect(await page.textContent('#inkTip')).toContain('自动补');
    await page.mouse.up();
    await page.waitForFunction(() => document.getElementById('dirty')?.textContent?.includes('2 条红石线'));

    // Place a note on wire2's branched lane (z = 5, x = 20).
    await page.click('#pencil');
    const childNotePt = cellPt(20, 5);
    await page.mouse.move(childNotePt.x, childNotePt.y);
    await page.waitForSelector('#inkTip:not(.bad):not(.wait):visible');
    await page.mouse.click(childNotePt.x, childNotePt.y);
    await page.waitForFunction(() => document.getElementById('stats')?.textContent?.startsWith('1 音符盒'));
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    await page.keyboard.press('Escape');

    // Locate wire2's repeater along z = 5 and right-click twice to set it to 3 ticks!
    await page.keyboard.press('v');
    let childRepPt: { x: number; y: number } | null = null;
    let childRepWorld: { x: number; z: number } | null = null;
    for (let x = 2; x <= 18; x++) {
      const pt = cellPt(x, 5);
      await page.mouse.move(pt.x, pt.y);
      const tip = (await page.textContent('#tip')) || '';
      if (tip.includes('红石中继器')) {
        childRepPt = pt;
        const m = /(-?\d+),\s*\d+,\s*(-?\d+)$/.exec(tip.trim());
        if (m) childRepWorld = { x: Number(m[1]), z: Number(m[2]) };
        break;
      }
    }
    expect(childRepPt).not.toBeNull();
    expect(childRepWorld).not.toBeNull();
    await page.mouse.click(childRepPt!.x, childRepPt!.y, { button: 'right' });
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    await page.mouse.click(childRepPt!.x, childRepPt!.y, { button: 'right' });
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    expect(await page.textContent('#dirty')).toContain('1 处中继器');

    const findTipAt = async (worldX: number, worldZ: number) => {
      // Fit the whole circuit into view and wait for draw() to update #scale before computing pixel offsets.
      await page.click('#fit');
      await page.keyboard.press('v');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const curScale = (parseFloat((await page.textContent('#scale')) || '100%') / 100) * 46;
      const step = Math.max(12, Math.floor(curScale * 0.7));
      let anchor: { x: number; y: number } | null = null;
      for (let py = grid.y + 36; py < grid.y + grid.height - 12 && !anchor; py += step) {
        for (let px = grid.x + 40; px < grid.x + grid.width - 12; px += step) {
          await page.mouse.move(px, py);
          const tip = (await page.textContent('#tip')) || '';
          if (tip.includes('金块') && tip.endsWith('-1, 1, 0')) {
            anchor = { x: px, y: py };
            break;
          }
        }
      }
      if (!anchor) return '';
      const tx = anchor.x + (worldX - -1) * curScale;
      const ty = anchor.y + worldZ * curScale;
      await page.mouse.move(tx, ty);
      return (await page.textContent('#tip')) || '';
    };

    // Delete root wire1 at (0,2) -> confirms cascading impact of 1 note AND 1 child wire!
    await page.mouse.click(cellPt(0, 2).x, cellPt(0, 2).y);
    await page.waitForSelector('#deleteCustomWire:visible');
    await page.click('#deleteCustomWire');
    await page.waitForSelector('#box[open]');
    const warnMsg = (await page.textContent('#message')) || '';
    expect(warnMsg).toContain('1 个依赖音符');
    expect(warnMsg).toContain('1 条依赖支线');
    await page.click('#ok');
    await page.waitForFunction(() => (document.getElementById('dirty')?.textContent || '') === '');
    expect(await page.textContent('#stats')).toContain('0 音符盒');

    // Undo restores both nested wires, the child note, AND the 3-tick child repeater with verified simulation!
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.getElementById('dirty')?.textContent?.includes('2 条红石线'));
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    expect(await page.textContent('#stats')).toContain('1 音符盒');
    expect(await page.textContent('#dirty')).toContain('1 处中继器');
    expect(await findTipAt(childRepWorld!.x, childRepWorld!.z)).toContain('3 档');

    // Redo removes everything cleanly again, and second Undo restores everything cleanly again!
    await page.keyboard.press('Control+y');
    await page.waitForFunction(() => (document.getElementById('dirty')?.textContent || '') === '');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.getElementById('dirty')?.textContent?.includes('2 条红石线'));
    await page.waitForSelector('#pulseInfo[data-verified="true"]');
    expect(await findTipAt(childRepWorld!.x, childRepWorld!.z)).toContain('3 档');
  }, 30000);

  it('syncs quick volume with editor volume, persists it, and supports collapsible mobile panel (13, 18)', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(server.url);
    await page.setInputFiles('#file', 'test/fixtures/redstone-overture.mid');
    await page.waitForFunction(() => !document.getElementById('advanced')?.hasAttribute('disabled'));

    // Adjust quick volume & mute -> syncs to editor #volume and persists in localStorage!
    await page.locator('#quickVolume').evaluate((el: HTMLInputElement) => {
      el.value = '80';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(await page.inputValue('#volume')).toBe('80');
    await page.click('#quickMute');
    expect(await page.inputValue('#volume')).toBe('0');
    await page.click('#quickMute');
    expect(await page.inputValue('#volume')).toBe('80');

    // Reload page -> volume 80 is remembered!
    await page.reload();
    expect(await page.inputValue('#quickVolume')).toBe('80');
    expect(await page.inputValue('#volume')).toBe('80');

    // Enter editor on 390x844 mobile -> collapse and expand bottom panel!
    await page.setInputFiles('#file', 'test/fixtures/redstone-overture.mid');
    await page.waitForFunction(() => !document.getElementById('advanced')?.hasAttribute('disabled'));
    await page.click('#advanced');
    await page.waitForSelector('#mobileAsideToggle:visible');
    const beforeGrid = await page.locator('#area').boundingBox();
    await page.click('#mobileAsideToggle');
    expect(await page.evaluate(() => document.querySelector('aside')?.classList.contains('collapsed'))).toBe(
      true,
    );
    const afterGrid = await page.locator('#area').boundingBox();
    expect(afterGrid!.height).toBeGreaterThan(beforeGrid!.height);
    expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
  }, 25000);
});
