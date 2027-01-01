import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Midi } from '@tonejs/midi';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CustomWire } from '../src/core/editor/customWire';
import { runSignals } from '../src/core/editor/signal';
import { parseLitematic } from '../src/core/litematic/build';
import { parseMidi } from '../src/core/midi/parse';
import { prepareEditor } from '../src/main/editor';
import { parseProject, stringifyProject } from '../src/renderer/studio/projectFile.js';
import { defaults } from '../src/renderer/studio/settings.js';
import {
  createSequenceScheduler,
  exportGuidanceFor,
  riskMessagesFor,
} from '../src/renderer/studio/studioLogic.js';

describe('Third-round fixes: pure unit regressions', () => {
  it('2-unit: schedules 12/12 notes across stalls without dropping or piling up overdue chords, keeps 40 TPS 50ms spacing, and bounds long songs', () => {
    const pairNotes = [0, 5, 10, 15, 20, 25].flatMap((t, idx) => [
      { t, key: 'harp', n: idx },
      { t, key: 'harp', n: 12 },
    ]);

    // Case A: 390ms UI stall starting at 100ms (20 TPS) -> all 12 notes scheduled at exact original timestamps.
    let clock = 0;
    const scheduledA: { t: number; at: number }[] = [];
    const schedA = createSequenceScheduler(pairNotes, {
      tps: 20,
      now: () => clock,
      schedule: (n, at) => scheduledA.push({ t: n.t, at }),
    });
    schedA.feed(); // t = 0
    clock = 0.09;
    schedA.feed();
    clock = 0.49; // 400ms stall
    schedA.feed();
    clock = 2.5;
    expect(schedA.feed()).toBe(true);
    expect(scheduledA).toHaveLength(12);
    expect(scheduledA.map((s) => Math.round((s.at - scheduledA[0]!.at) * 1000))).toEqual([
      0, 0, 250, 250, 500, 500, 750, 750, 1000, 1000, 1250, 1250,
    ]);

    // Case B: severe 2.5s stall exceeding lookahead -> remaining overdue chords resync forward without piling up!
    const multiBeat = [0, 10, 20, 30, 40, 50].flatMap((t) => [
      { t, key: 'harp', n: 6 },
      { t, key: 'harp', n: 12 },
    ]);
    clock = 0;
    const scheduledB: { t: number; at: number }[] = [];
    const schedB = createSequenceScheduler(multiBeat, {
      tps: 20,
      lookahead: 0.6,
      resumeLead: 0.02,
      now: () => clock,
      schedule: (n, at) => scheduledB.push({ t: n.t, at }),
    });
    schedB.feed(); // schedules t=0 (0.05s) and t=10 (0.55s)
    expect(scheduledB).toHaveLength(4);
    clock = 3.0; // massive 3s stall: t=20 (1.05s), t=30 (1.55s), t=40 (2.05s), t=50 (2.55s) are all overdue
    schedB.feed(); // shifts t=20 to 3.02s, schedules t=30 at 3.52s (NOT piled up at 3.02s!)
    clock = 4.0;
    schedB.feed();
    clock = 6.0;
    expect(schedB.feed()).toBe(true);
    expect(scheduledB).toHaveLength(12);
    // Verify simultaneous pairs stayed simultaneous and overdue ticks kept 500ms separation instead of piling up.
    for (let i = 0; i < 12; i += 2) {
      expect(scheduledB[i]!.at).toBeCloseTo(scheduledB[i + 1]!.at, 6);
    }
    const beatTimes = [0, 2, 4, 6, 8, 10].map((i) => scheduledB[i]!.at);
    expect(beatTimes[2]!).toBeCloseTo(3.02, 5);
    expect(beatTimes[3]! - beatTimes[2]!).toBeCloseTo(0.5, 5);
    expect(beatTimes[4]! - beatTimes[3]!).toBeCloseTo(0.5, 5);
    expect(beatTimes[5]! - beatTimes[4]!).toBeCloseTo(0.5, 5);

    // Case C: 40 TPS keeps exact 50ms two-tick intervals.
    clock = 0;
    const scheduled40: number[] = [];
    const sched40 = createSequenceScheduler(
      [2, 4, 6, 8].map((t) => ({ t, key: 'harp', n: 12 })),
      {
        tps: 40,
        now: () => clock,
        schedule: (_n, at) => scheduled40.push(at),
      },
    );
    sched40.feed();
    expect(scheduled40.map((t) => Math.round((t - scheduled40[0]!) * 1000))).toEqual([0, 50, 100, 150]);

    // Case D: 2,000-note dense song stays bounded under maxAhead (even with wide lookahead) and stops cleanly on cancel.
    const longNotes = Array.from({ length: 2000 }, (_, i) => ({
      t: Math.floor(i / 4) * 2,
      key: 'harp',
      n: i % 25,
    }));
    clock = 0;
    const scheduledLong: number[] = [];
    const schedLong = createSequenceScheduler(longNotes, {
      tps: 20,
      lookahead: 5.0,
      maxAhead: 48,
      now: () => clock,
      schedule: (_n, at) => scheduledLong.push(at),
    });
    schedLong.feed();
    // Bounded at maxAhead (48) and never splits a 4-note chord.
    expect(scheduledLong.length).toBe(48);
    schedLong.stop();
    clock = 2.0;
    expect(schedLong.feed()).toBe(true);
    expect(scheduledLong.length).toBe(48);
  });

  it('3-unit: produces accurate risks and startup guidance across wire-only, unpowered, normal, manual, and command models', () => {
    const baseCfg = defaults();
    const button = { x: -2, y: 1, z: 0 };
    const makeModel = (overrides: Record<string, unknown> = {}) => ({
      cfg: { ...baseCfg },
      button,
      outside: 0,
      pack: false,
      notes: [],
      reports: [],
      chain: 64,
      ...overrides,
    });

    // Isolated wire-only
    const isoPower = { hasNotes: false, totalWires: 1, poweredWires: 0, unpoweredWires: 1 };
    expect(riskMessagesFor(makeModel(), '', isoPower)).toEqual([
      '当前只有线路，没有可播放的音符',
      '有 1 条自绘红石线未接电源',
    ]);
    const isoGuide = exportGuidanceFor(makeModel(), isoPower);
    expect(isoGuide.start).toBe('先接通电源并添加音符');
    expect(isoGuide.tip).toContain('当前只有线路，没有可播放的音符');
    expect(isoGuide.tip).toContain('未接电源');

    // Powered wire-only
    const powPower = { hasNotes: false, totalWires: 1, poweredWires: 1, unpoweredWires: 0 };
    expect(riskMessagesFor(makeModel(), '', powPower)).toEqual(['当前只有线路，没有可播放的音符']);
    const powGuide = exportGuidanceFor(makeModel(), powPower);
    expect(powGuide.start).toBe('添加音符后再启动');
    expect(powGuide.tip).toContain('当前只有线路，没有可播放的音符');
    expect(powGuide.tip).toContain('已接通起点金块按钮');

    // Orphaned project (has notes + unpowered wire)
    const orphanPower = { hasNotes: true, totalWires: 1, poweredWires: 0, unpoweredWires: 1 };
    const orphanGuide = exportGuidanceFor(makeModel({ notes: [{ t: 2 }] }), orphanPower);
    expect(orphanGuide.start).toBe('先补接未供电的线路');
    expect(orphanGuide.tip).toContain('未接电源');

    // Landing page (no loaded model yet) keeps normal default startup guide
    expect(exportGuidanceFor(null, null).start).toBe('按下起点的金块按钮');

    // Manual & command modes stay intact
    expect(
      exportGuidanceFor(makeModel({ cfg: { ...baseCfg, autoWire: false }, notes: [{ t: 2 }] }), {
        hasNotes: true,
        totalWires: 0,
        poweredWires: 0,
        unpoweredWires: 0,
      }).start,
    ).toBe('连接各条线路');
    expect(
      exportGuidanceFor(makeModel({ cfg: { ...baseCfg, commandPlayback: true }, notes: [{ t: 2 }] }), {
        hasNotes: true,
        totalWires: 0,
        poweredWires: 0,
        unpoweredWires: 0,
      }).start,
    ).toBe('运行命令播放器');
  });

  it('5-unit: updates Metadata.Description ticks after repeater edits across MIDI, wire-only sketch, and main+branch exports without accumulating offsets', () => {
    const readTicksFromDesc = (rawUncompressed: Uint8Array) => {
      const gz = gzipSync(rawUncompressed);
      const parsed = parseLitematic(gz);
      const m = /\/\s*(\d+)\s*ticks$/.exec(parsed.metadata.description);
      expect(m, `unexpected description: ${parsed.metadata.description}`).not.toBeNull();
      return { parsed, gz, ticks: Number(m![1]) };
    };

    const makeBranchWire = (delay = 1): CustomWire => {
      const cells: CustomWire['cells'] = [1, 2, 3].map((d) => ({ x: -1, z: d, kind: 'wire' }));
      for (let x = 0; x <= 16; x++) {
        cells.push(
          x === 12 ? { x, z: 3, kind: 'repeater', facing: 'west', delay } : { x, z: 3, kind: 'wire' },
        );
      }
      return {
        id: 1,
        source: { x: -1, z: 0 },
        cells,
        lane: { line: 1, z: 3, startX: 17, baseDelayRt: delay, tailStrength: 12, name: '支线 1' },
      };
    };

    // 5a. Main line + custom branch (A-like geometry): bell at tick 6, branch harp at tick 2 (actual 4 at delay=1, 8 at delay=3).
    const mainAndBranchScore = [
      { uid: 0, line: 0, tick: 6, key: 'bell' as const, n: 5 },
      { uid: 1, line: 1, tick: 2, key: 'harp' as const, n: 13 },
    ];
    const edBranch = prepareEditor(
      { score: mainAndBranchScore, customWires: [makeBranchWire(1)] },
      'branch.mid',
      { autoWire: true, redstoneLayout: 'conveyor', annotateLanes: false },
    );
    const repBranch = { x: 12, y: 1, z: 3 };
    const initBranch = readTicksFromDesc(edBranch.encode([], undefined, []));
    expect(initBranch.ticks).toBe(6);

    // Lengthen 1 -> 3: last note becomes tick 8; repeated export stays 8 (no offset accumulation!).
    const delay3First = readTicksFromDesc(edBranch.encode([], undefined, [{ ...repBranch, delay: 3 }]));
    expect(delay3First.ticks).toBe(8);
    const delay3Second = readTicksFromDesc(edBranch.encode([], undefined, [{ ...repBranch, delay: 3 }]));
    expect(delay3Second.ticks).toBe(8);
    expect(delay3Second.parsed.regions).toEqual(delay3First.parsed.regions);

    // Verify exported regions, note pitches, and edited repeater delay in pure Node (independent Java check runs in `npm run verify:litematic`).
    const allBranchBlocks: Array<{
      x: number;
      y: number;
      z: number;
      state: { name: string; properties?: Record<string, string> };
    }> = [];
    for (const r of delay3First.parsed.regions) {
      for (let y = 0; y < r.size.y; y++) {
        for (let z = 0; z < r.size.z; z++) {
          for (let x = 0; x < r.size.x; x++) {
            const idx = y * r.size.x * r.size.z + z * r.size.x + x;
            const state = r.palette[r.indices[idx]!]!;
            if (state.name !== 'minecraft:air') {
              allBranchBlocks.push({
                x: r.position.x + x,
                y: r.position.y + y,
                z: r.position.z + z,
                state,
              });
            }
          }
        }
      }
    }
    const editedRepBlock = allBranchBlocks.find(
      (b) => b.x === repBranch.x && b.y === repBranch.y && b.z === repBranch.z,
    );
    expect(editedRepBlock?.state.name).toBe('minecraft:repeater');
    expect(editedRepBlock?.state.properties?.delay).toBe('3');
    const exportedPitches = allBranchBlocks
      .filter((b) => b.state.name === 'minecraft:note_block')
      .map((b) => `${b.state.properties?.instrument}:${b.state.properties?.note}`)
      .sort();
    expect(exportedPitches).toEqual(['bell:5', 'harp:13']);

    // Lengthen 3 -> 4 => tick 10; shorten back to 1 => tick 6.
    expect(readTicksFromDesc(edBranch.encode([], undefined, [{ ...repBranch, delay: 4 }])).ticks).toBe(10);
    const backTo1 = readTicksFromDesc(edBranch.encode([], undefined, []));
    expect(backTo1.ticks).toBe(6);
    expect(backTo1.parsed.regions).toEqual(initBranch.parsed.regions);

    // Reopened project with saved repeater delay=3 (baked into initialRepeaters) -> 8 ticks; shorten to 2 -> 6 ticks.
    const reopenedBranch = prepareEditor(
      {
        score: mainAndBranchScore,
        customWires: [makeBranchWire(1)],
        repeaters: [{ ...repBranch, delay: 3 }],
      },
      'branch.mid',
      { autoWire: true, redstoneLayout: 'conveyor', annotateLanes: false },
    );
    expect(readTicksFromDesc(reopenedBranch.encode([], undefined, [{ ...repBranch, delay: 3 }])).ticks).toBe(
      8,
    );
    expect(readTicksFromDesc(reopenedBranch.encode([], undefined, [{ ...repBranch, delay: 2 }])).ticks).toBe(
      6,
    );

    // 5b. Wire-only sketch with notes (prepareWireOnlySketch): no base score, only custom wire notes!
    const edWireOnly = prepareEditor(
      {
        score: [{ uid: 1, line: 1, tick: 2, key: 'harp', n: 13 }],
        customWires: [makeBranchWire(1)],
      },
      'wire-only.mid',
      { autoWire: true, redstoneLayout: 'conveyor', annotateLanes: false },
    );
    expect(readTicksFromDesc(edWireOnly.encode([], undefined, [])).ticks).toBe(4);
    expect(readTicksFromDesc(edWireOnly.encode([], undefined, [{ ...repBranch, delay: 3 }])).ticks).toBe(8);
    expect(readTicksFromDesc(edWireOnly.encode([], undefined, [{ ...repBranch, delay: 3 }])).ticks).toBe(8);
    expect(readTicksFromDesc(edWireOnly.encode([], undefined, [{ ...repBranch, delay: 2 }])).ticks).toBe(6);

    // 5c. Ordinary MIDI (pipeline.ts encode): both lengthen and shorten, compared with RedstoneSim!
    const midi = new Midi();
    const tr = midi.addTrack();
    tr.addNote({ midi: 60, time: 0.4, duration: 0.1, velocity: 0.9 }); // tick 8 (delay 4 repeater!)
    const song = parseMidi(midi.toArray());
    const edMidi = prepareEditor({ song }, 'ordinary.mid', {
      autoWire: true,
      redstoneLayout: 'conveyor',
      annotateLanes: false,
    });
    const midiRep = Object.values(edMidi.view.repeaters).find((r) => !r.protectedReason)!;
    expect(midiRep.defaultDelay).toBe(4);
    const baseTicks = edMidi.result.stats.tickCount;
    expect(readTicksFromDesc(edMidi.encode([], undefined, [])).ticks).toBe(baseTicks);

    // Shorten 4 -> 1 (-6 ticks) and verify actual simulated hit tick matches description!
    const shortRes = readTicksFromDesc(
      edMidi.encode([], undefined, [{ x: midiRep.x, y: midiRep.y, z: midiRep.z, delay: 1 }]),
    );
    expect(shortRes.ticks).toBe(baseTicks - 6);
    // Repeat export does NOT subtract another 6!
    expect(
      readTicksFromDesc(
        edMidi.encode([], undefined, [{ x: midiRep.x, y: midiRep.y, z: midiRep.z, delay: 1 }]),
      ).ticks,
    ).toBe(baseTicks - 6);
    // Reopen at delay=1 and verify runSignals agrees with description!
    const reopenedMidi = prepareEditor(
      { song, repeaters: [{ x: midiRep.x, y: midiRep.y, z: midiRep.z, delay: 1 }] },
      'ordinary.mid',
      { autoWire: true, redstoneLayout: 'conveyor', annotateLanes: false },
    );
    if (!('button' in reopenedMidi.view && reopenedMidi.view.button)) throw new Error('missing button');
    const simHits = runSignals(
      {
        cells: reopenedMidi.view.cells,
        palette: reopenedMidi.view.palette,
        button: reopenedMidi.view.button,
        end: baseTicks + 20,
      },
      () => {},
    );
    const lastSimTick = Math.max(...simHits.map((h) => h[0]!));
    expect(shortRes.ticks).toBe(lastSimTick);
    expect(
      readTicksFromDesc(
        reopenedMidi.encode([], undefined, [{ x: midiRep.x, y: midiRep.y, z: midiRep.z, delay: 1 }]),
      ).ticks,
    ).toBe(lastSimTick);
  });

  it('6-unit: checks missing and stale outputs for demo MIDI, both workers (with deps), MP3s, icons, and piano pack while excluding icon-source.png', () => {
    const req = createRequire(resolve('test/thirdRoundFixes.test.ts'));
    const freshMod = req('../scripts/fresh-dist.cjs') as {
      checkFreshDist?: (projectRoot?: string) => void;
    };
    const manifest = req('../scripts/dist-manifest.cjs') as {
      AUDITION_COPIES: Array<{ source: string; target: string }>;
      RUNTIME_RENDERER_ROOT_FILES: Set<string>;
    };
    expect(typeof freshMod.checkFreshDist).toBe('function');
    const checkFreshDist = freshMod.checkFreshDist!;

    const tmp = mkdtempSync(join(tmpdir(), 'musicbox-fresh-dist-'));
    try {
      const older = new Date(Date.now() - 20_000);
      const newer = new Date(Date.now() - 10_000);
      const fresherInput = new Date(Date.now() - 1_000);
      const write = (rel: string, content: string, mtime: Date) => {
        const full = join(tmp, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
        utimesSync(full, mtime, mtime);
        return full;
      };

      // Populate minimal source inputs (older) and built outputs (newer).
      write('src/main/index.ts', 'export const main = true;\n', older);
      write('src/main/service.ts', 'export const ok = true;\n', older);
      write('src/main/songWorker.ts', 'export const worker = true;\n', older);
      write('src/main/editor.ts', 'export const ed = true;\n', older);
      write('src/preload/index.ts', 'export const preload = true;\n', older);
      write('src/core/editor/signal.ts', 'export const sig = true;\n', older);
      write('src/core/sim/redstone.ts', 'export const sim = true;\n', older);
      for (const rel of manifest.RUNTIME_RENDERER_ROOT_FILES) {
        write(`src/renderer/${rel}`, `// ${rel}\n`, older);
        write(`dist/src/renderer/${rel}`, `// ${rel}\n`, newer);
      }
      write('src/renderer/pitch.js', '// pitch\n', older);
      write('src/renderer/warningText.js', '// warn\n', older);
      write('src/renderer/studio/session.js', '// session\n', older);
      write('web/worker.ts', '// generator entry\n', older);
      write('web/signal.ts', '// signal entry\n', older);
      write('scripts/build-workers.mjs', '// worker build\n', older);
      write('test/fixtures/redstone-overture.mid', 'MThd', older);
      write('assets/icon.png', 'png', older);
      write('assets/icon-brand.png', 'brand-png', older);
      write('assets/icon-source.png', 'huge-source-excluded', fresherInput);
      write('assets/musicboxmc-piano-pack-1.20.4.zip', 'zip', older);
      for (const entry of manifest.AUDITION_COPIES) {
        write(entry.source, 'mp3', older);
        write(`dist/${entry.target}`, 'mp3', newer);
      }

      // Corresponding fresh outputs under dist/src/ (no icon-source.png!).
      write('dist/src/main/index.js', 'module.exports = {};\n', newer);
      write('dist/src/main/service.js', 'module.exports = {};\n', newer);
      write('dist/src/main/songWorker.js', 'module.exports = {};\n', newer);
      write('dist/src/main/editor.js', 'module.exports = {};\n', newer);
      write('dist/src/preload/index.js', 'module.exports = {};\n', newer);
      write('dist/src/core/editor/signal.js', 'module.exports = {};\n', newer);
      write('dist/src/core/sim/redstone.js', 'module.exports = {};\n', newer);
      write('dist/src/renderer/studio/session.js', '// session\n', newer);
      write('dist/src/renderer/generator.js', '// bundle\n', newer);
      write('dist/src/renderer/signal.js', '// bundle\n', newer);
      write('dist/src/assets/redstone-overture.mid', 'MThd', newer);
      write('dist/src/assets/icon.png', 'png', newer);
      write('dist/src/renderer/icon.png', 'brand-png', newer);
      write('dist/src/assets/musicboxmc-piano-pack-1.20.4.zip', 'zip', newer);

      // All fresh (even with fresher excluded icon-source.png) -> passes!
      expect(() => checkFreshDist(tmp)).not.toThrow();

      // Test both missing output AND stale output for every artifact category.
      const cases: Array<{ label: string; inputRel: string; outputRel: string }> = [
        {
          label: 'demo MIDI',
          inputRel: 'test/fixtures/redstone-overture.mid',
          outputRel: 'dist/src/assets/redstone-overture.mid',
        },
        {
          label: 'generator worker entry',
          inputRel: 'web/worker.ts',
          outputRel: 'dist/src/renderer/generator.js',
        },
        {
          label: 'generator worker dependency (warningText.js)',
          inputRel: 'src/renderer/warningText.js',
          outputRel: 'dist/src/renderer/generator.js',
        },
        {
          label: 'signal worker entry',
          inputRel: 'web/signal.ts',
          outputRel: 'dist/src/renderer/signal.js',
        },
        {
          label: 'signal worker dependency (redstone.ts)',
          inputRel: 'src/core/sim/redstone.ts',
          outputRel: 'dist/src/renderer/signal.js',
        },
        {
          label: 'vanilla audition MP3',
          inputRel: 'assets/audition/vanilla/harp.mp3',
          outputRel: 'dist/src/renderer/audition-vanilla/harp.mp3',
        },
        {
          label: 'piano audition MP3',
          inputRel: 'assets/audition/piano/harp.mp3',
          outputRel: 'dist/src/renderer/audition-piano/harp.mp3',
        },
        {
          label: 'main icon',
          inputRel: 'assets/icon.png',
          outputRel: 'dist/src/assets/icon.png',
        },
        {
          label: 'renderer icon',
          inputRel: 'assets/icon-brand.png',
          outputRel: 'dist/src/renderer/icon.png',
        },
        {
          label: 'piano resource pack',
          inputRel: 'assets/musicboxmc-piano-pack-1.20.4.zip',
          outputRel: 'dist/src/assets/musicboxmc-piano-pack-1.20.4.zip',
        },
      ];

      for (const c of cases) {
        const outPath = join(tmp, c.outputRel);
        const savedOut = readFileSync(outPath);
        // 1) Missing output -> throws clear rebuild hint.
        rmSync(outPath);
        expect(() => checkFreshDist(tmp), `${c.label} missing`).toThrow(/npm run build/);
        // Restore fresh output -> passes again.
        writeFileSync(outPath, savedOut);
        utimesSync(outPath, newer, newer);
        expect(() => checkFreshDist(tmp), `${c.label} restored`).not.toThrow();

        // 2) Stale output (input newer than output) -> throws clear rebuild hint.
        const inPath = join(tmp, c.inputRel);
        utimesSync(inPath, fresherInput, fresherInput);
        // Also touch compiled JS if input is a .ts under src/ so we isolate worker staleness when testing worker deps.
        if (c.inputRel.startsWith('src/') && c.inputRel.endsWith('.ts')) {
          const jsPath = join(tmp, 'dist', c.inputRel.replace(/\.ts$/, '.js'));
          if (existsSync(jsPath)) utimesSync(jsPath, fresherInput, fresherInput);
        }
        expect(() => checkFreshDist(tmp), `${c.label} stale`).toThrow(/npm run build/);

        // Reset input mtime back to older -> passes again!
        utimesSync(inPath, older, older);
        if (c.inputRel.startsWith('src/') && c.inputRel.endsWith('.ts')) {
          const jsPath = join(tmp, 'dist', c.inputRel.replace(/\.ts$/, '.js'));
          if (existsSync(jsPath)) utimesSync(jsPath, newer, newer);
        }
        expect(() => checkFreshDist(tmp), `${c.label} clean again`).not.toThrow();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 15000);
});

const { serveRenderer } = createRequire(resolve('test/thirdRoundFixes.test.ts'))(
  '../scripts/serve-renderer.cjs',
) as {
  serveRenderer: () => Promise<{ url: string; close: () => void }>;
};
const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].some(
  (root) => root && existsSync(resolve(root, 'Microsoft/Edge/Application/msedge.exe')),
);
const demo = 'test/fixtures/redstone-overture.mid';

describe.skipIf(!edge && !existsSync(chromium.executablePath()))('Third-round fixes: E2E regressions', () => {
  let browser: Browser;
  let server: Awaited<ReturnType<typeof serveRenderer>>;
  let generatorBody: string;
  let signalBody: string;

  beforeAll(async () => {
    const { buildWorkers } = await import('../scripts/build-workers.mjs');
    [generatorBody, signalBody] = await buildWorkers();
    server = await serveRenderer();
    browser = await chromium.launch(edge ? { channel: 'msedge' } : {});
  }, 25000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  }, 30000);

  async function openPage(desktopMock = false): Promise<Page> {
    const page = await browser.newPage({
      reducedMotion: 'reduce',
      viewport: { width: 1366, height: 860 },
    });
    page.setDefaultTimeout(10000);
    if (desktopMock) {
      await page.addInitScript(() => {
        let closeHandler: (() => void) | null = null;
        const replies: string[] = [];
        const savedPayloads: { name: string; bytes: number[] }[] = [];
        const w = window as unknown as Record<string, unknown>;
        w.__desktopMock = {
          saveShouldCancel: false,
          replies,
          savedPayloads,
          triggerClose() {
            closeHandler?.();
          },
        };
        w.musicbox = {
          saveProject: async (name: string, bytes: Uint8Array) => {
            const mock = w.__desktopMock as {
              saveShouldCancel: boolean;
              savedPayloads: { name: string; bytes: number[] }[];
            };
            if (mock.saveShouldCancel) return null;
            mock.savedPayloads.push({ name, bytes: Array.from(bytes) });
            return `C:\\mock\\${name}`;
          },
          demoScore: async () => {
            const res = await fetch('./redstone-overture.mid');
            return { token: 'demo-token', bytes: new Uint8Array(await res.arrayBuffer()) };
          },
          bindSource: async () => 'src-token',
          checkSource: async () => {},
          saveCircuit: async (_s: string | null, _g: string, _b: Uint8Array) => 'C:\\mock\\out.litematic',
          chooseOutput: async (name: string) => ({ token: 'out-token', path: `C:\\mock\\${name}` }),
          saveResourcePack: async () => null,
          reveal: async () => {},
          open: async () => {},
          onLog: () => {},
          windowControl: async () => {},
          getPreferences: async () => ({ lastOutputDir: null, mutePackReminder: false }),
          setPreferences: async () => ({ lastOutputDir: null, mutePackReminder: false, persisted: true }),
          appInfo: async () => ({
            name: 'MusicboxMC',
            version: '0.5.1',
            license: 'MIT',
            repository: 'https://example.com',
            author: 'test',
          }),
          versions: async () => ({}),
          saveReport: async () => null,
          onCloseRequest: (handler: () => void) => {
            closeHandler = handler;
          },
          replyClose: (decision: string) => {
            replies.push(decision);
          },
        };
      });
    }
    await page.route('**/generator.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: generatorBody }),
    );
    await page.route('**/signal.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: signalBody }),
    );
    await page.route('**/redstone-overture.mid', (route) =>
      route.fulfill({ contentType: 'audio/midi', path: demo }),
    );
    await page.route(/\/audition-(vanilla|piano)\/([a-z_]+)\.mp3$/, (route) => {
      const m = /\/audition-(vanilla|piano)\/([a-z_]+)\.mp3$/.exec(route.request().url());
      if (!m) return route.abort();
      return route.fulfill({
        contentType: 'audio/mpeg',
        path: resolve('assets/audition', m[1]!, `${m[2]!}.mp3`),
      });
    });
    await page.goto(server.url);
    return page;
  }

  const isBeforeUnloadBlocked = (page: Page) =>
    page.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    });

  const downloadProject = async (page: Page, selector = '#saveProject') => {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
    return readFileSync((await dl.path())!);
  };

  const askDesktopClose = (page: Page) =>
    page.evaluate(() => {
      const mock = (window as unknown as { __desktopMock: { replies: string[]; triggerClose: () => void } })
        .__desktopMock;
      mock.replies.length = 0;
      mock.triggerClose();
      return mock.replies.at(-1);
    });

  const switchLayout = async (page: Page, target: 'lateral' | 'conveyor') => {
    await page.selectOption('#layout', target);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const done = await page.evaluate<boolean>(
        "import('./studio/session.js').then(({studio:s})=>!s.pending&&!s.reflow&&s.layout===" +
          JSON.stringify(target) +
          '&&s.model?.cfg.redstoneLayout===' +
          JSON.stringify(target) +
          "&&document.getElementById('pulseInfo')?.getAttribute('data-verified')==='true')",
      );
      if (done) return;
      await page.waitForTimeout(30);
    }
    throw new Error('Timed out waiting for layout switch to ' + target);
  };

  it('1a/1b/1c/1d/1e/1f: detects unsaved layout switch and spacing change, preserves MIDI routing/author, handles cancel/corrupt/revert/undo cleanly', async () => {
    const page = await openPage(false);
    try {
      // Save demo as .musicbox and reopen it cleanly.
      await page.setInputFiles('#file', demo);
      await page.waitForSelector('#advanced:enabled');
      await page.click('#advanced');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      const baseProject = await downloadProject(page);

      await page.goto(server.url);
      await page.setInputFiles('#file', {
        name: 'demo.musicbox',
        mimeType: 'application/octet-stream',
        buffer: baseProject,
      });
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      expect(await page.inputValue('#layout')).toBe('conveyor');
      expect(await isBeforeUnloadBlocked(page)).toBe(false);

      // 1a. Switch sidebar layout conveyor -> lateral on clean project (no manual edits).
      await switchLayout(page, 'lateral');
      expect(await page.inputValue('#layout')).toBe('lateral');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);

      // Reopening original .musicbox must prompt; Cancel preserves 'lateral'.
      await page.setInputFiles('#file', {
        name: 'demo.musicbox',
        mimeType: 'application/octet-stream',
        buffer: baseProject,
      });
      await page.waitForSelector('#box[open]');
      expect(await page.textContent('#dialogTitle')).toContain('放弃未保存的修改');
      await page.click('#close');
      expect(await page.inputValue('#layout')).toBe('lateral');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);

      // Switching back to original 'conveyor' clears unsaved status by actual content!
      await switchLayout(page, 'conveyor');
      expect(await isBeforeUnloadBlocked(page)).toBe(false);

      // Switch to 'lateral' again, save, verify no false alarm, and verify reopen restores 'lateral' with notes=null (MIDI routing kept).
      await switchLayout(page, 'lateral');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);
      const lateralProject = await downloadProject(page);
      expect(await isBeforeUnloadBlocked(page)).toBe(false);
      const parsedLateral = parseProject(lateralProject.toString('utf8'));
      expect(parsedLateral.cfg.redstoneLayout).toBe('lateral');
      expect(parsedLateral.score).toBeNull();

      await page.goto(server.url);
      await page.setInputFiles('#file', {
        name: 'lateral.musicbox',
        mimeType: 'application/octet-stream',
        buffer: lateralProject,
      });
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      expect(await page.inputValue('#layout')).toBe('lateral');
      expect(await isBeforeUnloadBlocked(page)).toBe(false);

      // 1b. From clean project, change pencil spacing 1 -> 4 only.
      await page.click('#pencil');
      await page.click('[data-step="4"]');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);

      // Opening another file prompts; Cancel preserves spacing 4.
      await page.setInputFiles('#file', {
        name: 'demo.musicbox',
        mimeType: 'application/octet-stream',
        buffer: baseProject,
      });
      await page.waitForSelector('#box[open]');
      await page.click('#close');
      expect(await page.getAttribute('[data-step="4"]', 'aria-pressed')).toBe('true');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);

      // Changing spacing back to 1 clears unsaved status!
      await page.click('[data-step="1"]');
      expect(await isBeforeUnloadBlocked(page)).toBe(false);

      // Change via keyboard '4', save -> clean, reopen -> restored as 4 and clean.
      await page.keyboard.press('4');
      expect(await page.getAttribute('[data-step="4"]', 'aria-pressed')).toBe('true');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);
      const spacingProject = await downloadProject(page);
      expect(await isBeforeUnloadBlocked(page)).toBe(false);
      expect(parseProject(spacingProject.toString('utf8')).spacing).toBe(4);

      await page.goto(server.url);
      await page.setInputFiles('#file', {
        name: 'spacing4.musicbox',
        mimeType: 'application/octet-stream',
        buffer: spacingProject,
      });
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      await page.click('#pencil');
      expect(await page.getAttribute('[data-step="4"]', 'aria-pressed')).toBe('true');
      expect(await isBeforeUnloadBlocked(page)).toBe(false);

      // 1c. Modify author + track selection/merge, then switch sidebar layout without prompting or losing author/MIDI settings.
      await page.keyboard.press('Escape');
      await page.click('#mixTop');
      await page.waitForSelector('#mixer[open]');
      await page.locator('#mixRows input').nth(1).uncheck();
      await page.click('#tabPrefs');
      await page.selectOption('#merge', 'force');
      await page.click('#exportAdvanced summary');
      await page.fill('#author', 'Round3Author');
      await page.waitForSelector('#applyMix:enabled');
      await page.click('#applyMix');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      const customProject = await downloadProject(page);
      expect(await isBeforeUnloadBlocked(page)).toBe(false);

      // Modify ONLY author (light setting) -> unsaved = true, then switch layout lateral -> conveyor!
      await page.click('#mixTop');
      await page.waitForSelector('#mixer[open]');
      await page.click('#tabPrefs');
      if (!(await page.isVisible('#author'))) await page.click('#exportAdvanced summary');
      await page.fill('#author', 'EditedAuthor');
      await page.click('#applyMix');
      await page.waitForFunction(() => !document.querySelector('#mixer[open]'));
      expect(await isBeforeUnloadBlocked(page)).toBe(true);

      await switchLayout(page, 'conveyor');
      expect(await page.isVisible('#box[open]')).toBe(false);
      expect(await page.inputValue('#layout')).toBe('conveyor');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);

      // Even switching layout back to 'lateral' stays unsaved because author is still modified!
      await switchLayout(page, 'lateral');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);

      // Saving preserves author, excludeTracks, merge='force', spacing=4, and keeps MIDI score=null!
      const combinedProject = parseProject((await downloadProject(page)).toString('utf8'));
      expect(combinedProject.cfg.author).toBe('EditedAuthor');
      expect(combinedProject.cfg.excludeTracks).toEqual([1]);
      expect(combinedProject.cfg.merge).toBe('force');
      expect(combinedProject.spacing).toBe(4);
      expect(combinedProject.score).toBeNull();
      expect(await isBeforeUnloadBlocked(page)).toBe(false);

      // 1d. Opening a corrupt file fails and retains the current project and unsaved state.
      await switchLayout(page, 'conveyor');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);
      await page.setInputFiles('#file', {
        name: 'broken.musicbox',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from('{bad json'),
      });
      await page.waitForSelector('#box[open]');
      await page.click('#ok');
      await page.waitForFunction(() =>
        (document.getElementById('state')?.textContent || '').includes('已保留'),
      );
      expect(await page.inputValue('#layout')).toBe('conveyor');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);

      // 1e. Fresh import (after confirming) starts clean with default layout and spacing=1.
      const docBeforeFresh = await page.evaluate<number>(
        "import('./studio/session.js').then(({studio:s})=>s.docId)",
      );
      await page.setInputFiles('#file', demo);
      await page.waitForSelector('#box[open]');
      await page.click('#ok');
      const freshDeadline = Date.now() + 10000;
      while (Date.now() < freshDeadline) {
        const readyFresh = await page.evaluate<boolean>(
          "import('./studio/session.js').then(({studio:s})=>s.docId>" +
            docBeforeFresh +
            "&&!s.pending&&document.getElementById('pulseInfo')?.getAttribute('data-verified')==='true')",
        );
        if (readyFresh) break;
        await page.waitForTimeout(30);
      }
      expect(await page.inputValue('#layout')).toBe('conveyor');
      expect(await isBeforeUnloadBlocked(page)).toBe(false);
      await page.click('#pencil');
      expect(await page.getAttribute('[data-step="1"]', 'aria-pressed')).toBe('true');

      // 1f. Edited project: undo to saved state and manual switch back to saved layout both clear unsaved.
      await page.keyboard.press('Escape');
      await page.locator('#trackList .laneItem').first().click();
      await page.click('#up');
      if (await page.isVisible('#back')) await page.click('#back');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);
      await downloadProject(page);
      expect(await isBeforeUnloadBlocked(page)).toBe(false);

      await switchLayout(page, 'lateral');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);
      await page.click('#undo');
      const undoDeadline = Date.now() + 10000;
      while (Date.now() < undoDeadline) {
        const done = await page.evaluate<boolean>(
          "import('./studio/session.js').then(({studio:s})=>!s.reflow&&s.layout==='conveyor'&&document.getElementById('pulseInfo')?.getAttribute('data-verified')==='true')",
        );
        if (done) break;
        await page.waitForTimeout(30);
      }
      expect(await page.inputValue('#layout')).toBe('conveyor');
      expect(await isBeforeUnloadBlocked(page)).toBe(false);

      // Switch lateral then manually back to conveyor (not via undo) -> still clean by actual content!
      await switchLayout(page, 'lateral');
      expect(await isBeforeUnloadBlocked(page)).toBe(true);
      await switchLayout(page, 'conveyor');
      expect(await isBeforeUnloadBlocked(page)).toBe(false);

      // Keep customProject referenced to avoid unused warning.
      expect(customProject.length).toBeGreaterThan(100);
    } finally {
      await page.close();
    }
  }, 45000);

  it('1g: desktop close guard asks on layout/spacing change and never treats cancelled save as saved', async () => {
    const page = await openPage(true);
    try {
      await page.click('#demo');
      await page.waitForSelector('#advanced:enabled');
      await page.click('#advanced');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      expect(await askDesktopClose(page)).toBe('close');

      // Layout change -> desktop close must reply 'ask'.
      await switchLayout(page, 'lateral');
      expect(await askDesktopClose(page)).toBe('ask');

      // Cancelled desktop save must NOT clear unsaved state!
      await page.evaluate(() => {
        (
          window as unknown as { __desktopMock: { saveShouldCancel: boolean } }
        ).__desktopMock.saveShouldCancel = true;
      });
      await page.click('#saveProject');
      await page.waitForTimeout(100);
      expect(await askDesktopClose(page)).toBe('ask');

      // Actual desktop save clears unsaved state!
      await page.evaluate(() => {
        (
          window as unknown as { __desktopMock: { saveShouldCancel: boolean } }
        ).__desktopMock.saveShouldCancel = false;
      });
      await page.click('#saveProject');
      await page.waitForFunction(
        () =>
          (window as unknown as { __desktopMock: { savedPayloads: unknown[] } }).__desktopMock.savedPayloads
            .length === 1,
      );
      expect(await askDesktopClose(page)).toBe('close');

      // Spacing change 1 -> 4 -> desktop close must reply 'ask'; cancelled save keeps 'ask'; revert to 1 -> 'close'.
      await page.click('#pencil');
      await page.click('[data-step="4"]');
      expect(await askDesktopClose(page)).toBe('ask');
      await page.evaluate(() => {
        (
          window as unknown as { __desktopMock: { saveShouldCancel: boolean } }
        ).__desktopMock.saveShouldCancel = true;
      });
      await page.click('#saveProject');
      await page.waitForTimeout(100);
      expect(await askDesktopClose(page)).toBe('ask');
      await page.click('[data-step="1"]');
      expect(await askDesktopClose(page)).toBe('close');
    } finally {
      await page.close();
    }
  }, 30000);

  it('2: keeps all notes in mixer, solo, and selection audition under a 390ms UI stall, respects 40 TPS, cancels cleanly, and bounds long-song pre-scheduling', async () => {
    const makePairMidi = () => {
      const midi = new Midi();
      for (const pitches of [
        [36, 48, 60, 72, 84, 96],
        [60, 60, 60, 60, 60, 60],
      ]) {
        const track = midi.addTrack();
        track.instrument.number = 0;
        pitches.forEach((p, i) => track.addNote({ midi: p, time: i * 0.25, duration: 0.2, velocity: 0.9 }));
      }
      return Buffer.from(midi.toArray());
    };
    const makeLongMidi = () => {
      const midi = new Midi();
      const track = midi.addTrack();
      track.instrument.number = 0;
      for (let i = 0; i < 320; i++) {
        track.addNote({ midi: 60 + (i % 12), time: i * 0.05, duration: 0.04, velocity: 0.8 });
      }
      return Buffer.from(midi.toArray());
    };

    const page = await openPage(false);
    try {
      await page.setInputFiles('#file', {
        name: 'pair.mid',
        mimeType: 'audio/midi',
        buffer: makePairMidi(),
      });
      await page.waitForSelector('#tracksBtn:enabled');
      await page.click('#tracksBtn');
      await page.waitForSelector('#mixer[open]');

      // Instrument AudioBufferSourceNode.start/stop to record exact scheduled timestamps & cancellations.
      await page.evaluate(() => {
        const w = window as unknown as {
          __audioLog: { starts: { when: number; rate: number }[]; stops: number };
        };
        w.__audioLog = { starts: [], stops: 0 };
        const origStart = AudioBufferSourceNode.prototype.start;
        const origStop = AudioBufferSourceNode.prototype.stop;
        AudioBufferSourceNode.prototype.start = function (when = 0) {
          w.__audioLog.starts.push({ when, rate: this.playbackRate.value });
          return origStart.call(this, when);
        };
        AudioBufferSourceNode.prototype.stop = function (when?: number) {
          w.__audioLog.stops++;
          return when === undefined ? origStop.call(this) : origStop.call(this, when);
        };
      });

      // Wait briefly so preloaded harp MP3 is decoded into AudioBuffer before audition begins.
      await page.waitForTimeout(250);

      const runWithStall = async (clickSelector: string, expectedCount: number) => {
        await page.evaluate(() => {
          const w = window as unknown as {
            __audioLog: { starts: { when: number; rate: number }[]; stops: number };
          };
          w.__audioLog.starts.length = 0;
          w.__audioLog.stops = 0;
        });
        await page.click(clickSelector);
        await page.waitForTimeout(100);
        // Block the UI main thread for ~390ms right after playback starts.
        await page.evaluate(() => {
          const end = performance.now() + 390;
          while (performance.now() < end) {
            /* intentional UI stall */
          }
        });
        // Wait until the short 1.25s audition finishes scheduling all notes.
        await page.waitForTimeout(1300);
        const log = await page.evaluate(() => {
          const w = window as unknown as {
            __audioLog: { starts: { when: number; rate: number }[]; stops: number };
          };
          return { starts: [...w.__audioLog.starts], stops: w.__audioLog.stops };
        });
        // Ensure playback button is stopped before the next check.
        const btnText = (await page.locator(clickSelector).first().textContent()) || '';
        if (btnText.includes('■') || btnText.includes('停止')) {
          await page.locator(clickSelector).first().click();
        }
        return { log, expectedCount };
      };

      // 2a. Mixer full preview (both tracks = 12 notes, 6 chords of 2 simultaneous notes).
      const mixRes = await runWithStall('#previewMix', 12);
      expect(mixRes.log.starts).toHaveLength(12);
      for (let i = 0; i < 12; i += 2) {
        expect(Math.abs(mixRes.log.starts[i]!.when - mixRes.log.starts[i + 1]!.when)).toBeLessThan(0.001);
      }

      // 2b. Single-track solo (track 0 = 6 notes) under the same 100ms + 390ms stall.
      const soloRes = await runWithStall('#mixRows button', 6);
      expect(soloRes.log.starts).toHaveLength(6);

      // 2c. Stop and immediately switch tracks, then close mixer window -> stops scheduled sources & leaks 0 notes.
      await page.evaluate(() => {
        const w = window as unknown as {
          __audioLog: { starts: { when: number; rate: number }[]; stops: number };
        };
        w.__audioLog.starts.length = 0;
        w.__audioLog.stops = 0;
      });
      await page.locator('#mixRows button').nth(0).click();
      await page.waitForFunction(
        () => (window as unknown as { __audioLog: { starts: unknown[] } }).__audioLog.starts.length > 0,
      );
      const countAfterTrack0 = await page.evaluate(
        () => (window as unknown as { __audioLog: { starts: unknown[] } }).__audioLog.starts.length,
      );
      // Immediately switch to track 1 -> cancels track 0's active sources!
      await page.locator('#mixRows button').nth(1).click();
      await page.waitForFunction(
        (prev) =>
          (window as unknown as { __audioLog: { starts: unknown[]; stops: number } }).__audioLog.stops > 0 &&
          (window as unknown as { __audioLog: { starts: unknown[] } }).__audioLog.starts.length > prev,
        countAfterTrack0,
      );
      const stopsBeforeClose = await page.evaluate(
        () => (window as unknown as { __audioLog: { stops: number } }).__audioLog.stops,
      );
      await page.click('#cancelMix');
      const afterClose = await page.evaluate(() => {
        const w = window as unknown as {
          __audioLog: { starts: { when: number; rate: number }[]; stops: number };
        };
        return { count: w.__audioLog.starts.length, stops: w.__audioLog.stops };
      });
      expect(afterClose.stops).toBeGreaterThan(stopsBeforeClose);
      await page.waitForTimeout(450);
      const laterCount = await page.evaluate(
        () => (window as unknown as { __audioLog: { starts: unknown[] } }).__audioLog.starts.length,
      );
      expect(laterCount).toBe(afterClose.count);

      // 2d. Selection audition in editor (select all 12 notes) under 100ms + 390ms stall.
      await page.click('#advanced');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      await page.keyboard.press('Control+a');
      await page.waitForSelector('#batchListen:visible');
      const selRes = await runWithStall('#batchListen', 12);
      expect(selRes.log.starts).toHaveLength(12);
      for (let i = 0; i < 12; i += 2) {
        expect(Math.abs(selRes.log.starts[i]!.when - selRes.log.starts[i + 1]!.when)).toBeLessThan(0.001);
      }

      // 2e. 40 TPS check: 2-tick spacing stays 50ms.
      await page.click('#mixTop');
      await page.waitForSelector('#mixer[open]');
      await page.click('#tabPrefs');
      await page.click('#exportAdvanced summary');
      await page.fill('#baseTps', '40');
      await page.waitForSelector('#applyMix:enabled');
      await page.click('#applyMix');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');

      const midi40 = new Midi();
      const t40 = midi40.addTrack();
      for (const time of [0.05, 0.1, 0.15, 0.2])
        t40.addNote({ midi: 60, time, duration: 0.025, velocity: 0.8 });
      await page.setInputFiles('#file', {
        name: 'fast40.mid',
        mimeType: 'audio/midi',
        buffer: Buffer.from(midi40.toArray()),
      });
      await page.waitForSelector('#box[open]');
      await page.click('#ok');
      await page.waitForFunction(() => document.getElementById('title')?.textContent === 'fast40.mid');
      await page.click('#mixTop');
      await page.waitForSelector('#mixer[open]');
      await page.click('#tabPrefs');
      if (!(await page.isVisible('#baseTps'))) await page.click('#exportAdvanced summary');
      await page.fill('#baseTps', '40');
      await page.waitForSelector('#applyMix:enabled');
      await page.evaluate(() => {
        const w = window as unknown as { __audioLog: { starts: { when: number; rate: number }[] } };
        w.__audioLog.starts.length = 0;
      });
      await page.click('#previewMix');
      await page.waitForFunction(
        () => (window as unknown as { __audioLog: { starts: unknown[] } }).__audioLog.starts.length >= 4,
      );
      const t40Starts = await page.evaluate(() =>
        (window as unknown as { __audioLog: { starts: { when: number }[] } }).__audioLog.starts.map(
          (s) => s.when,
        ),
      );
      expect(t40Starts.slice(0, 4).map((t) => Math.round((t - t40Starts[0]!) * 1000))).toEqual([
        0, 50, 100, 150,
      ]);
      await page.click('#cancelMix');

      // 2f. Long song (320 notes) must NOT create all 320 AudioBufferSourceNodes up front!
      await page.setInputFiles('#file', {
        name: 'long320.mid',
        mimeType: 'audio/midi',
        buffer: makeLongMidi(),
      });
      await page.waitForFunction(() => document.getElementById('title')?.textContent === 'long320.mid');
      await page.click('#mixTop');
      await page.waitForSelector('#mixer[open]');
      await page.evaluate(() => {
        const w = window as unknown as { __audioLog: { starts: unknown[] } };
        w.__audioLog.starts.length = 0;
      });
      await page.click('#previewMix');
      await page.waitForTimeout(80);
      const initialLongCount = await page.evaluate(
        () => (window as unknown as { __audioLog: { starts: unknown[] } }).__audioLog.starts.length,
      );
      expect(initialLongCount).toBeGreaterThan(0);
      expect(initialLongCount).toBeLessThan(120);
      await page.click('#cancelMix');
    } finally {
      await page.close();
    }
  }, 45000);

  it('3: corrects export review and guidance for isolated wire-only, powered wire-only, normal, manual, command, orphaned-power, and corrupt-MIDI recovery', async () => {
    const page = await openPage(false);
    try {
      const makeWireProject = (wires: unknown[], score: unknown[]) =>
        Buffer.from(
          stringifyProject({
            name: 'wires.mid',
            midi: null,
            cfg: defaults(),
            bpm: 120,
            lanes: ['主线'],
            spacing: 1,
            wires,
            score,
          }),
        );

      // 3a. Isolated unpowered wire-only project (no notes, far from gold block) -> save, reopen, export.
      const isolatedWire = {
        id: 1,
        cells: [
          { x: 10, z: 6, kind: 'wire' },
          { x: 11, z: 6, kind: 'wire' },
        ],
      };
      await page.setInputFiles('#file', {
        name: 'isolated.musicbox',
        mimeType: 'application/octet-stream',
        buffer: makeWireProject([isolatedWire], []),
      });
      await page.waitForSelector('#export:enabled');
      // Wire-only with 0 notes must NOT wait for a signal simulation.
      expect(await page.getAttribute('#pulseInfo', 'data-verified')).toBeNull();
      expect(await page.isDisabled('#play')).toBe(true);
      expect(await page.isDisabled('#quickPlay')).toBe(true);

      // Save & reopen wire-only project cleanly.
      const savedIsolated = await downloadProject(page);
      await page.goto(server.url);
      await page.setInputFiles('#file', {
        name: 'isolated-reopen.musicbox',
        mimeType: 'application/octet-stream',
        buffer: savedIsolated,
      });
      await page.waitForSelector('#export:enabled');

      // Corrupt MIDI import on wire-only project: fails, keeps project, both #quickPlay and #play stay disabled!
      await page.click('#return');
      expect(await page.isDisabled('#quickPlay')).toBe(true);
      await page.setInputFiles('#file', {
        name: 'broken.mid',
        mimeType: 'audio/midi',
        buffer: Buffer.from('MThd-not-a-valid-midi'),
      });
      await page.waitForSelector('#loadNote:visible');
      expect(await page.isDisabled('#quickPlay')).toBe(true);
      expect(await page.isDisabled('#play')).toBe(true);
      await page.click('#advanced');
      expect(await page.isDisabled('#play')).toBe(true);
      expect(await page.isDisabled('#quickPlay')).toBe(true);
      // Corrupt MIDI import while in editor also keeps both play buttons disabled.
      await page.setInputFiles('#file', {
        name: 'broken2.mid',
        mimeType: 'audio/midi',
        buffer: Buffer.from('MThd-still-invalid'),
      });
      await page.waitForFunction(() =>
        (document.getElementById('state')?.textContent || '').includes('已保留'),
      );
      expect(await page.isDisabled('#play')).toBe(true);
      expect(await page.isDisabled('#quickPlay')).toBe(true);

      // Export isolated wire-only -> review opens with wire-only & unpowered notice, export succeeds, #steps must NOT say press gold button to start!
      await page.click('#export');
      await page.waitForSelector('#review[open]');
      const isolatedReview = (await page.textContent('#issues')) || '';
      expect(isolatedReview).toContain('当前只有线路，没有可播放的音符');
      expect(isolatedReview).toContain('未接电源');
      const [dlIso] = await Promise.all([page.waitForEvent('download'), page.click('#reviewSave')]);
      expect(await dlIso.path()).toBeTruthy();
      await page.waitForSelector('#steps[open]');
      const isoStepStart = (await page.textContent('#stepStart')) || '';
      const isoStepTip = (await page.textContent('#stepTip')) || '';
      expect(isoStepStart).not.toContain('按下起点的金块按钮');
      expect(isoStepTip).toContain('当前只有线路，没有可播放的音符');
      expect(isoStepTip).toContain('未接电源');
      await page.click('#stepsDone');

      // 3b. Powered wire-only project (taps gold block at (-1, 0), 0 notes).
      const poweredWire = {
        id: 1,
        source: { x: -1, z: 0 },
        cells: [
          { x: -1, z: 1, kind: 'wire' },
          { x: -1, z: 2, kind: 'wire' },
          { x: 0, z: 2, kind: 'wire' },
        ],
        lane: { line: 1, z: 2, startX: 1, baseDelayRt: 0, tailStrength: 13, name: '支线 1' },
      };
      await page.goto(server.url);
      await page.setInputFiles('#file', {
        name: 'powered-wire.musicbox',
        mimeType: 'application/octet-stream',
        buffer: makeWireProject([poweredWire], []),
      });
      await page.waitForSelector('#export:enabled');
      expect(await page.getAttribute('#pulseInfo', 'data-verified')).toBeNull();
      await page.click('#export');
      await page.waitForSelector('#review[open]');
      const poweredReview = (await page.textContent('#issues')) || '';
      expect(poweredReview).toContain('当前只有线路，没有可播放的音符');
      expect(poweredReview).not.toContain('未接电源');
      await Promise.all([page.waitForEvent('download'), page.click('#reviewSave')]);
      await page.waitForSelector('#steps[open]');
      const powStepStart = (await page.textContent('#stepStart')) || '';
      const powStepTip = (await page.textContent('#stepTip')) || '';
      expect(powStepStart).not.toContain('按下起点的金块按钮');
      expect(powStepTip).toContain('当前只有线路，没有可播放的音符');
      expect(powStepTip).not.toContain('未接电源');
      await page.click('#stepsDone');

      // 3c. Old orphaned project (wire missing parent power source + 1 note on it) -> waits for sim, fails verify, warns unpowered in review & steps.
      const orphanedWire = {
        id: 2,
        source: { x: 0, z: 3 },
        cells: [
          { x: 0, z: 4, kind: 'wire' },
          { x: 0, z: 5, kind: 'wire' },
          { x: 0, z: 6, kind: 'wire' },
        ],
        lane: { line: 2, z: 6, startX: 1, baseDelayRt: 0, tailStrength: 9, name: '支线 2' },
      };
      await page.goto(server.url);
      await page.setInputFiles('#file', {
        name: 'orphaned.musicbox',
        mimeType: 'application/octet-stream',
        buffer: makeWireProject([orphanedWire], [{ uid: 2, line: 2, tick: 2, key: 'harp', n: 12 }]),
      });
      await page.waitForSelector('#pulseInfo[data-verified="false"]');
      await page.click('#export');
      await page.waitForSelector('#review[open]');
      const orphanReview = (await page.textContent('#issues')) || '';
      expect(orphanReview).toContain('信号与乐谱有差异');
      expect(orphanReview).toContain('未接电源');
      await Promise.all([page.waitForEvent('download'), page.click('#reviewSave')]);
      await page.waitForSelector('#steps[open]');
      expect(await page.textContent('#stepStart')).not.toContain('按下起点的金块按钮');
      expect(await page.textContent('#stepTip')).toContain('未接电源');
      await page.click('#stepsDone');

      // 3d. Normal auto-wired song, manual power song, and command playback retain exact expected guidance.
      await page.goto(server.url);
      await page.setInputFiles('#file', demo);
      await page.waitForSelector('#pulseInfo[data-verified="true"]', { state: 'attached' });
      const dlNormal = page.waitForEvent('download');
      await page.click('#quickExport');
      if (await page.isVisible('#review')) await page.click('#reviewSave');
      await dlNormal;
      await page.waitForSelector('#steps[open]');
      expect(await page.textContent('#stepStart')).toContain('按下起点的金块按钮');
      expect(await page.textContent('#stepTip')).toContain('按一次即可启动');
      await page.click('#stepsDone');

      // Manual power (autoWire = false)
      await page.click('#prefsBtn');
      await page.waitForSelector('#mixer[open]');
      await page.uncheck('#autoWire');
      await page.waitForSelector('#applyMix:enabled');
      await page.click('#applyMix');
      await page.waitForSelector('#quickExport:enabled');
      expect(await page.getAttribute('#pulseInfo', 'data-verified')).toBeNull();
      await page.click('#quickExport');
      await page.waitForSelector('#review[open]');
      expect(await page.textContent('#issues')).toContain('手动同步启动');
      await Promise.all([page.waitForEvent('download'), page.click('#reviewSave')]);
      await page.waitForSelector('#steps[open]');
      expect(await page.textContent('#stepStart')).toContain('连接各条线路');
      await page.click('#stepsDone');

      // Command playback
      await page.click('#prefsBtn');
      await page.waitForSelector('#mixer[open]');
      await page.selectOption('#commandPlayback', 'true');
      await page.waitForSelector('#applyMix:enabled');
      await page.click('#applyMix');
      await page.waitForSelector('#quickExport:enabled');
      expect(await page.getAttribute('#pulseInfo', 'data-verified')).toBeNull();
      const dlCmd = page.waitForEvent('download');
      await page.click('#quickExport');
      if (await page.isVisible('#review')) await page.click('#reviewSave');
      await dlCmd;
      await page.waitForSelector('#steps[open]');
      expect(await page.textContent('#stepStart')).toContain('运行命令播放器');
      await page.click('#stepsDone');
    } finally {
      await page.close();
    }
  }, 45000);

  it('4: keeps canvas roomy and core controls directly tappable inside viewport at 320px, 390x844, 844x390, and preserves 1366x768 desktop', async () => {
    const checkDirectlyTappable = async (page: Page, selector: string) =>
      page.evaluate((sel) => {
        const el = document.querySelector(sel) as HTMLElement | null;
        if (!el) return { ok: false, reason: 'missing', box: null };
        const r = el.getBoundingClientRect();
        const inViewport =
          r.width >= 20 &&
          r.height >= 20 &&
          r.left >= -0.5 &&
          r.top >= -0.5 &&
          r.right <= window.innerWidth + 0.5 &&
          r.bottom <= window.innerHeight + 0.5;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const hit = inViewport ? document.elementFromPoint(cx, cy) : null;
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
          hitTag: hit ? `${hit.tagName}#${hit.id}` : null,
        };
      }, selector);

    const openTouchPage = async (width: number, height: number, touch = true) => {
      const ctx = await browser.newContext({
        viewport: { width, height },
        hasTouch: touch,
        isMobile: touch,
        reducedMotion: 'reduce',
        acceptDownloads: true,
      });
      const p = await ctx.newPage();
      p.setDefaultTimeout(10000);
      await p.route('**/generator.js', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: generatorBody }),
      );
      await p.route('**/signal.js', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: signalBody }),
      );
      await p.route('**/redstone-overture.mid', (route) =>
        route.fulfill({ contentType: 'audio/midi', path: demo }),
      );
      await p.goto(server.url);
      return { ctx, p };
    };

    // 4a. 390x844 touch portrait: no whole-page scroll, toggle directly tappable expanded & collapsed, aside scrolls independently.
    {
      const { ctx, p } = await openTouchPage(390, 844, true);
      try {
        await p.locator('#demo').tap();
        await p.waitForSelector('#pulseInfo[data-verified="true"]', { state: 'attached' });
        await p.locator('#advanced').tap();
        await p.waitForSelector('#mobileAsideToggle:visible');

        const expanded = await p.evaluate(() => ({
          scrollW: document.documentElement.scrollWidth,
          scrollH: document.documentElement.scrollHeight,
          innerW: window.innerWidth,
          innerH: window.innerHeight,
          area: document.getElementById('area')!.getBoundingClientRect().toJSON(),
          headerOverflow:
            document.querySelector('header')!.scrollWidth > document.querySelector('header')!.clientWidth + 1,
          projectScrollable:
            getComputedStyle(document.getElementById('project')!).overflowY === 'auto' &&
            document.getElementById('project')!.scrollHeight >
              document.getElementById('project')!.clientHeight,
        }));
        expect(expanded.scrollW).toBeLessThanOrEqual(expanded.innerW + 1);
        expect(expanded.scrollH).toBeLessThanOrEqual(expanded.innerH + 1);
        expect(expanded.headerOverflow).toBe(false);
        expect(expanded.area.height).toBeGreaterThanOrEqual(220);
        expect(expanded.projectScrollable).toBe(true);
        for (const sel of [
          '#mobileAsideToggle',
          '#export',
          '#btnOpenSettings',
          '#saveProject',
          '#return',
          '#play',
        ]) {
          const hit = await checkDirectlyTappable(p, sel);
          expect(hit, `390x844 expanded ${sel}`).toMatchObject({ ok: true });
        }

        // Collapse via actual touch tap -> canvas expands, toggle stays inside viewport without scrolling!
        await p.locator('#mobileAsideToggle').tap();
        const collapsed = await p.evaluate(() => ({
          collapsed: document.querySelector('aside')?.classList.contains('collapsed'),
          scrollH: document.documentElement.scrollHeight,
          innerH: window.innerHeight,
          area: document.getElementById('area')!.getBoundingClientRect().toJSON(),
        }));
        expect(collapsed.collapsed).toBe(true);
        expect(collapsed.scrollH).toBeLessThanOrEqual(collapsed.innerH + 1);
        expect(collapsed.area.height).toBeGreaterThanOrEqual(420);
        expect(await checkDirectlyTappable(p, '#mobileAsideToggle')).toMatchObject({ ok: true });

        // Expand again via actual touch tap -> works immediately without scrolling!
        await p.locator('#mobileAsideToggle').tap();
        expect(await p.evaluate(() => document.querySelector('aside')?.classList.contains('collapsed'))).toBe(
          false,
        );
      } finally {
        await ctx.close();
      }
    }

    // 4b. 320x640 narrow portrait: #export and core header controls stay inside 320px without horizontal header scroll.
    {
      const { ctx, p } = await openTouchPage(320, 640, true);
      try {
        await p.locator('#demo').tap();
        await p.waitForSelector('#pulseInfo[data-verified="true"]', { state: 'attached' });
        expect(await checkDirectlyTappable(p, '#quickExport')).toMatchObject({ ok: true });
        expect(await checkDirectlyTappable(p, '#btnOpenSettings')).toMatchObject({ ok: true });
        await p.locator('#advanced').tap();
        await p.waitForSelector('#mobileAsideToggle:visible');
        const narrow = await p.evaluate(() => ({
          scrollW: document.documentElement.scrollWidth,
          scrollH: document.documentElement.scrollHeight,
          innerW: window.innerWidth,
          innerH: window.innerHeight,
          headerScrollW: document.querySelector('header')!.scrollWidth,
          headerClientW: document.querySelector('header')!.clientWidth,
          areaH: document.getElementById('area')!.getBoundingClientRect().height,
        }));
        expect(narrow.scrollW).toBeLessThanOrEqual(narrow.innerW + 1);
        expect(narrow.scrollH).toBeLessThanOrEqual(narrow.innerH + 1);
        expect(narrow.headerScrollW).toBeLessThanOrEqual(narrow.headerClientW + 1);
        expect(narrow.areaH).toBeGreaterThanOrEqual(160);
        for (const sel of ['#export', '#btnOpenSettings', '#saveProject', '#return', '#mobileAsideToggle']) {
          expect(await checkDirectlyTappable(p, sel), `320x640 ${sel}`).toMatchObject({ ok: true });
        }
      } finally {
        await ctx.close();
      }
    }

    // 4c. 844x390 touch landscape: canvas gets generous height (>=170px, not ~70px), controls directly tappable.
    {
      const { ctx, p } = await openTouchPage(844, 390, true);
      try {
        await p.locator('#demo').tap();
        await p.waitForSelector('#pulseInfo[data-verified="true"]', { state: 'attached' });
        await p.locator('#advanced').tap();
        await p.waitForSelector('#grid:visible');
        const land = await p.evaluate(() => ({
          scrollW: document.documentElement.scrollWidth,
          scrollH: document.documentElement.scrollHeight,
          innerW: window.innerWidth,
          innerH: window.innerHeight,
          area: document.getElementById('area')!.getBoundingClientRect().toJSON(),
        }));
        expect(land.scrollW).toBeLessThanOrEqual(land.innerW + 1);
        expect(land.scrollH).toBeLessThanOrEqual(land.innerH + 1);
        expect(land.area.height).toBeGreaterThanOrEqual(170);
        for (const sel of ['#export', '#btnOpenSettings', '#panelToggle', '#play']) {
          expect(await checkDirectlyTappable(p, sel), `844x390 ${sel}`).toMatchObject({ ok: true });
        }
      } finally {
        await ctx.close();
      }
    }

    // 4d. 1366x768 desktop: preserves side-by-side layout and roomy canvas with no mobile toggle shown.
    {
      const { ctx, p } = await openTouchPage(1366, 768, false);
      try {
        await p.click('#demo');
        await p.waitForSelector('#pulseInfo[data-verified="true"]', { state: 'attached' });
        expect(await p.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1)).toBe(
          true,
        );
        await p.click('#advanced');
        await p.waitForSelector('#grid:visible');
        const desk = await p.evaluate(() => ({
          scrollW: document.documentElement.scrollWidth,
          scrollH: document.documentElement.scrollHeight,
          innerW: window.innerWidth,
          innerH: window.innerHeight,
          area: document.getElementById('area')!.getBoundingClientRect().toJSON(),
          aside: document.querySelector('aside')!.getBoundingClientRect().toJSON(),
          mobileToggleVisible:
            getComputedStyle(document.getElementById('mobileAsideToggle')!).display !== 'none',
        }));
        expect(desk.scrollW).toBeLessThanOrEqual(desk.innerW + 1);
        expect(desk.scrollH).toBeLessThanOrEqual(desk.innerH + 1);
        expect(desk.area.height).toBeGreaterThanOrEqual(400);
        expect(desk.aside.left).toBeGreaterThan(desk.area.left);
        expect(desk.aside.width).toBeGreaterThanOrEqual(280);
        expect(desk.mobileToggleVisible).toBe(false);
      } finally {
        await ctx.close();
      }
    }
  }, 45000);

  it('5-e2e: exports updated Metadata.Description ticks after live repeater edits, consecutive exports, undo/redo, and save/reopen', async () => {
    const parent: CustomWire = {
      id: 1,
      source: { x: -1, z: 0 },
      cells: [
        ...[1, 2, 3].map((d) => ({ x: -1, z: d, kind: 'wire' as const })),
        ...Array.from({ length: 17 }, (_, x) =>
          x === 12
            ? { x, z: 3, kind: 'repeater' as const, facing: 'west' as const, delay: 1 }
            : { x, z: 3, kind: 'wire' as const },
        ),
      ],
      lane: { line: 1, z: 3, startX: 17, baseDelayRt: 1, tailStrength: 12, name: '支线 1' },
    };
    const projectBuf = Buffer.from(
      stringifyProject({
        name: 'desc-check.mid',
        midi: null,
        cfg: defaults(),
        bpm: 120,
        lanes: ['主线'],
        spacing: 1,
        wires: [parent],
        score: [
          { uid: 0, line: 0, tick: 6, key: 'bell', n: 5 },
          { uid: 1, line: 1, tick: 2, key: 'harp', n: 13 },
        ],
      }),
    );

    const page = await openPage(false);
    try {
      const clickWorld = async (x: number, z: number, button: 'left' | 'right' = 'left') => {
        const [sx, sy] = await page.evaluate<[number, number]>(
          "import('./studio/session.js').then(({studio:s})=>{const r=document.getElementById('grid').getBoundingClientRect();return [r.left+s.ox+s.scale*(" +
            x +
            '+.5),r.top+s.oy+s.scale*(' +
            z +
            '+.5)]})',
        );
        await page.mouse.click(sx, sy, { button });
      };
      const exportDesc = async () => {
        const dl = page.waitForEvent('download');
        await page.click('#export');
        if (await page.isVisible('#review')) await page.click('#reviewSave');
        const parsed = parseLitematic(readFileSync((await (await dl).path())!));
        await page.click('#stepsDone');
        return parsed;
      };

      await page.setInputFiles('#file', {
        name: 'a-like.musicbox',
        mimeType: 'application/octet-stream',
        buffer: projectBuf,
      });
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      await page.keyboard.press('v');
      await page.click('#fit');

      // Initial export: 6 ticks.
      expect((await exportDesc()).metadata.description).toContain('/ 6 ticks');

      // Right-click (12, 3) twice (delay 1 -> 3): last note is at tick 8!
      await clickWorld(12, 3, 'right');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      await clickWorld(12, 3, 'right');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      const d3a = await exportDesc();
      expect(d3a.metadata.description).toContain('/ 8 ticks');
      // Consecutive export stays 8 ticks (no accumulation).
      const d3b = await exportDesc();
      expect(d3b.metadata.description).toContain('/ 8 ticks');
      expect(d3b.regions).toEqual(d3a.regions);

      // Undo once (delay 3 -> 2): last note is tick 6!
      await page.click('#undo');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      expect((await exportDesc()).metadata.description).toContain('/ 6 ticks');

      // Redo (delay 2 -> 3): back to 8 ticks!
      await page.click('#redo');
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      expect((await exportDesc()).metadata.description).toContain('/ 8 ticks');

      // Save & reopen -> still exports 8 ticks with identical blocks!
      const savedBuf = await downloadProject(page);
      await page.goto(server.url);
      await page.setInputFiles('#file', {
        name: 'a-saved.musicbox',
        mimeType: 'application/octet-stream',
        buffer: savedBuf,
      });
      await page.waitForSelector('#pulseInfo[data-verified="true"]');
      const reopened = await exportDesc();
      expect(reopened.metadata.description).toContain('/ 8 ticks');
      expect(reopened.regions).toEqual(d3a.regions);
    } finally {
      await page.close();
    }
  }, 30000);
});
