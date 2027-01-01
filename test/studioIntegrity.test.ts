import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Midi } from '@tonejs/midi';
import { chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CustomWire } from '../src/core/editor/customWire';
import { blockIndex, parseLitematic } from '../src/core/litematic/build';
import { RedstoneSim } from '../src/core/sim/redstone';
import type { BlockPlacement } from '../src/core/layout/types';
import { parseProject, stringifyProject } from '../src/renderer/studio/projectFile.js';
import { prepareEditor } from '../src/main/editor';
import { parseMidi } from '../src/core/midi/parse';
import { pasteNotes, snappedTick } from '../src/renderer/studio/edits.js';
import { defaults } from '../src/renderer/studio/settings.js';

const { serveRenderer } = createRequire(resolve('test/studioIntegrity.test.ts'))(
  '../scripts/serve-renderer.cjs',
) as { serveRenderer: () => Promise<{ url: string; close: () => void }> };
const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].some(
  (root) => root && existsSync(resolve(root, 'Microsoft/Edge/Application/msedge.exe')),
);
const demo = 'test/fixtures/redstone-overture.mid';

function exportedTicks(data: ReturnType<typeof parseLitematic>) {
  const blocks: BlockPlacement[] = [];
  for (const { size, position, indices, palette } of data.regions) {
    for (let y = 0; y < size.y; y++)
      for (let z = 0; z < size.z; z++)
        for (let x = 0; x < size.x; x++) {
          const state = palette[indices[blockIndex(x, y, z, size.x, size.z)]!]!;
          if (state.name === 'minecraft:air') continue;
          blocks.push({
            pos: { x: x + position.x, y: y + position.y, z: z + position.z },
            block: state.name,
            props: state.properties ?? {},
          });
        }
  }
  const sim = RedstoneSim.fromPlacements(blocks);
  const button = blocks.find((b) => b.block === 'minecraft:stone_button')!.pos;
  sim.setSource(button, true);
  sim.run(20);
  sim.setSource(button, false);
  sim.run(40);
  return sim.noteTriggers.map((n) => n.tick).sort((a, b) => a - b);
}

it('keeps clipboard spacing across source, delayed and re-timed branch lanes', () => {
  const notes = [0, 1, 2].map((line) => ({ uid: line, line, key: 'harp', n: 10, tick: 2 }));
  const clipboard = notes.map((note, i) => ({ note, at: [4, 6, 12][i], custom: i > 0 }));
  const model = {
    delay: 2,
    lanes: [
      [0, 0],
      [3, 1, 0, 0, 1, 17, 8],
      [6, 2, 0, 0, 2, 4, 4],
    ],
  };
  const { moved } = pasteNotes([], clipboard, 16, 3, model);
  expect(moved.map((n) => n.tick)).toEqual([14, 10, 20]);
  expect(() => pasteNotes([], clipboard, 6, 3, model)).toThrow('主线尚未启动');
  expect(() => pasteNotes([], clipboard, 16, 3, { ...model, lanes: [] })).toThrow('原自绘主线已删除');
});

const branch = (id: number, x: number, z: number, strength: number): CustomWire => ({
  id,
  source: { x, z },
  cells: [1, 2, 3].map((d) => ({ x, z: z + d, kind: 'wire' })),
  lane: { line: id, z: z + 3, startX: x + 1, baseDelayRt: 0, tailStrength: strength, name: '支线 ' + id },
});

function sketch(nested: boolean) {
  const parent = branch(1, -1, 0, 13);
  const wires = [parent];
  if (nested) wires.push(branch(2, 0, 3, 9));
  else {
    for (let x = 0; x <= 16; x++)
      parent.cells.push(
        x === 12 ? { x, z: 3, kind: 'repeater', facing: 'west', delay: 1 } : { x, z: 3, kind: 'wire' },
      );
    Object.assign(parent.lane!, { startX: 17, baseDelayRt: 1, tailStrength: 12 });
  }
  const score = nested
    ? [
        { uid: 1, line: 1, tick: 16, key: 'harp', n: 12 },
        { uid: 2, line: 2, tick: 2, key: 'harp', n: 12 },
      ]
    : [
        { uid: 0, line: 0, tick: 6, key: 'bell', n: 5 },
        { uid: 1, line: 1, tick: 2, key: 'harp', n: 13 },
      ];
  return Buffer.from(
    stringifyProject({
      name: 'test.mid',
      midi: null,
      cfg: defaults(),
      bpm: 120,
      lanes: ['主线'],
      spacing: 1,
      wires,
      score,
    }),
  );
}

function pianoMidi() {
  const midi = new Midi();
  for (const pitches of [
    [36, 48, 60, 72, 84, 96],
    [60, 60, 60, 60, 60, 60],
  ]) {
    const track = midi.addTrack();
    track.instrument.number = 0;
    pitches.forEach((p, i) => track.addNote({ midi: p, time: i * 0.25, duration: 0.2, velocity: 0.9 }));
  }
  return { name: 'piano.mid', mimeType: 'audio/midi', buffer: Buffer.from(midi.toArray()) };
}

it('keeps explicit legacy sample values and validates the new follow preference', () => {
  const data = JSON.parse(sketch(false).toString());
  delete data.settings.sampleAutoSync;
  for (const sample of [true, false]) {
    data.settings.sample = sample;
    expect(parseProject(JSON.stringify(data)).cfg).toMatchObject({ sample, sampleAutoSync: false });
  }
  data.settings.sampleAutoSync = 'true';
  expect(() => parseProject(JSON.stringify(data))).toThrow();
});

it.each([10, 40, 75, 100])('keeps edited tick positions and summary speed at %i TPS', (baseTps) => {
  const { wires, score } = parseProject(sketch(true).toString());
  for (const customWires of [undefined, wires]) {
    const editor = prepareEditor({ score: score!, customWires }, 'edited.mid', { baseTps, autoWire: true });
    expect(editor.result.song.summaryTps).toBe(baseTps);
    expect(editor.view.notes.map((n) => n.t - editor.view.delay)).toEqual([2, 16]);
    expect(snappedTick((16 + editor.view.delay) / baseTps, editor.view.delay, baseTps)).toBe(16);
  }
});

it('retains MIDI identities when saved repeater changes reorder notes across tracks', () => {
  const midi = new Midi();
  for (const [i, time] of [0.1, 0.2].entries()) {
    const track = midi.addTrack();
    track.channel = i;
    track.addNote({ midi: 60 + i, time, duration: 0.08, velocity: 0.8 });
  }
  const song = parseMidi(midi.toArray());
  const cfg = {
    autoWire: true,
    laneSharing: false,
    laneRide: false,
    centerLead: false,
    smartSelection: false,
  };
  const { view } = prepareEditor({ song }, 'pair.mid', cfg);
  const first = Object.values(view.repeaters).find((r) => r.lane === 0 && !r.protectedReason)!;
  const repeaters = [{ x: first.x, y: first.y, z: first.z, delay: 4 }];
  const { view: reopened } = prepareEditor({ song, repeaters }, 'pair.mid', cfg);
  expect(reopened.notes.map((n) => ('uid' in n ? n.uid : undefined))).toEqual([1, 0]);
});

it('computes the playback length from the last actual note when a saved delay gets shorter', () => {
  const score = [{ uid: 0, line: 0, tick: 8, key: 'harp' as const, n: 12 }];
  const cfg = { baseTps: 40, autoWire: true };
  const { view } = prepareEditor({ score }, 'short.mid', cfg);
  const rep = Object.values(view.repeaters).find((r) => r.lane === 0)!;
  const repeaters = [{ x: rep.x, y: rep.y, z: rep.z, delay: 1 }];
  const reopened = prepareEditor({ score, repeaters }, 'short.mid', cfg);
  expect(reopened.result.stats.tickCount).toBe(reopened.view.notes[0]!.t);
});

describe.skipIf(!edge && !existsSync(chromium.executablePath()))('Studio project integrity', () => {
  let page: Page;
  let server: Awaited<ReturnType<typeof serveRenderer>>;
  beforeAll(async () => {
    const { buildWorkers } = await import('../scripts/build-workers.mjs');
    const [generator, signal] = await buildWorkers();
    server = await serveRenderer();
    const browser = await chromium.launch(edge ? { channel: 'msedge' } : {});
    page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(8000);
    await page.route('**/audition-vanilla/harp.mp3', (route) =>
      route.fulfill({
        contentType: 'audio/mpeg',
        path: 'assets/audition/vanilla/harp.mp3',
      }),
    );
    await page.route('**/generator.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: generator }),
    );
    await page.route('**/signal.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: signal }),
    );
  }, 20000);
  beforeEach(async () => {
    await page.goto(server.url);
  });
  afterAll(async () => {
    const browser = page?.context().browser();
    await page?.close();
    await browser?.close();
    server?.close();
  }, 30000);

  const ready = async () => {
    await page.waitForSelector('#pulseInfo[data-verified="true"]', { state: 'attached' });
  };
  const openSketch = async (buffer: Buffer) => {
    await page.setInputFiles('#file', {
      name: 'check.musicbox',
      mimeType: 'application/octet-stream',
      buffer,
    });
    await ready();
    await page.keyboard.press('v');
    await page.click('#fit');
  };
  const point = async (x: number, z: number, button: 'left' | 'right' = 'left') => {
    const [sx, sy] = await page.evaluate<[number, number]>(
      "import('./studio/session.js').then(({studio:s})=>{const r=document.getElementById('grid').getBoundingClientRect();return [r.left+s.ox+s.scale*(" +
        x +
        '+.5),r.top+s.oy+s.scale*(' +
        z +
        '+.5)]})',
    );
    await page.mouse.click(sx, sy, { button });
  };
  const download = async (id: string) => {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#' + id)]);
    return readFileSync((await dl.path())!);
  };
  const exported = async () => {
    const done = page.waitForEvent('download');
    await page.click('#export');
    if (await page.isVisible('#review')) await page.click('#reviewSave');
    const data = parseLitematic(readFileSync((await (await done).path())!));
    await page.click('#stepsDone');
    return data;
  };
  const mixReady = () => page.waitForSelector('#applyMix:enabled');

  const verifiedTicks = async () => {
    await ready();
    return page.evaluate<number[]>(
      "import('./studio/session.js').then(({studio})=>studio.events.slice().sort((a,b)=>a.uid-b.uid).map(n=>n.t))",
    );
  };
  const settled = () =>
    expect
      .poll(() =>
        page.evaluate<boolean>(
          "import('./studio/session.js').then(({studio})=>!studio.reflow && studio.simDone)",
        ),
      )
      .toBe(true);

  it.each([5, 0])(
    'keeps the same sounding notes when a chord moves repeater X=%i',
    async (x) => {
      const score = [2, 2, 2, 2, 2, 2, 2, 2, 4, 6, 8, 10, 12].map((tick, uid) => ({
        uid,
        line: 0,
        tick,
        n: uid < 8 ? 12 + uid : 12,
        key: 'harp',
      }));
      const input = {
        ...JSON.parse(sketch(false).toString()),
        wires: undefined,
        notes: score,
        repeaters: [{ x, y: 1, z: 0, delay: 3 }],
      };
      await openSketch(Buffer.from(JSON.stringify(input)));
      const ticks = score.map((n) => n.tick + (x === 0 || n.tick > 2 ? 4 : 0));
      expect(await verifiedTicks()).toEqual(ticks);
      const before = await exported();
      await page.selectOption('#layout', 'lateral');
      await settled();
      expect(await page.inputValue('#layout')).toBe('lateral');
      expect(await verifiedTicks()).toEqual(ticks);
      const after = await exported();
      expect(exportedTicks(after)).toEqual(ticks);
      expect(after.regions).not.toEqual(before.regions);
      const saved = await download('saveProject');
      const doc = parseProject(saved.toString());
      if (x === 5) expect(doc.repeaters).toEqual([{ x: 3, y: 1, z: 0, delay: 3 }]);
      else expect(doc.score?.map((n: { tick: number }) => n.tick)).toEqual(ticks);
      for (const cold of [false, true]) {
        for (const action of ['undo', 'redo']) {
          if (cold) await page.evaluate("import('./studio/recent.js').then(m=>m.discardRecent())");
          await page.click('#' + action);
          await settled();
          expect(await verifiedTicks()).toEqual(ticks);
          expect((await exported()).regions).toEqual((action === 'undo' ? before : after).regions);
        }
      }
      await page.goto(server.url);
      await openSketch(saved);
      expect(await verifiedTicks()).toEqual(ticks);
      expect((await exported()).regions).toEqual(after.regions);
    },
    30000,
  );

  it.each([0, 5])(
    'reopens a reflowed MIDI chord with the same physical notes after editing X=%i',
    async (x) => {
      const midi = new Midi();
      const track = midi.addTrack();
      for (let i = 0; i < 8; i++) track.addNote({ midi: 60 + i, time: 0.1, duration: 0.05, velocity: 0.9 });
      for (let i = 2; i <= 5; i++) track.addNote({ midi: 60, time: i / 10, duration: 0.05, velocity: 0.9 });
      const input = {
        ...JSON.parse(sketch(false).toString()),
        wires: undefined,
        notes: null,
        midi: Buffer.from(midi.toArray()).toString('base64'),
        repeaters: [{ x, y: 1, z: 0, delay: 3 }],
      };
      await openSketch(Buffer.from(JSON.stringify(input)));
      const before = await exported();
      await page.selectOption('#layout', 'lateral');
      await settled();
      expect(await page.inputValue('#layout')).toBe('lateral');
      const after = await exported();
      expect(exportedTicks(after)).toEqual(exportedTicks(before));
      const saved = await download('saveProject');
      if (x === 5) expect(parseProject(saved.toString()).score).toBeNull();
      await page.evaluate("import('./studio/recent.js').then(m=>m.discardRecent())");
      await page.click('#undo');
      await settled();
      expect((await exported()).regions).toEqual(before.regions);
      await page.click('#redo');
      await settled();
      await page.locator('#trackList .laneItem').first().click();
      await page.click('#up');
      const edited = await exported();
      expect(edited.regions).not.toEqual(after.regions);
      const editedFile = await download('saveProject');
      await page.goto(server.url);
      await openSketch(editedFile);
      expect((await exported()).regions).toEqual(edited.regions);
      await page.goto(server.url);
      await openSketch(saved);
      expect((await exported()).regions).toEqual(after.regions);
    },
    20000,
  );

  it.each([20, 40])(
    'pastes a branch note at the playhead including its own delay at %i TPS',
    async (tps) => {
      const input = JSON.parse(sketch(false).toString());
      input.settings.baseTps = tps;
      await openSketch(Buffer.from(JSON.stringify(input)));
      await page.locator('#trackList .laneItem').last().click();
      await page.click('#copyOne');
      await page.click('#back');
      await page.locator('#trackList .laneItem').first().click();
      expect(await page.textContent('#when')).toContain('6 刻');
      await page.keyboard.press('Control+v');
      await settled();
      expect(await verifiedTicks()).toEqual([6, 4, 6]);
      const after = await exported();
      expect(exportedTicks(after)).toEqual([4, 6, 6]);
      const saved = await download('saveProject');
      expect(parseProject(saved.toString()).score).toContainEqual(
        expect.objectContaining({ uid: 2, line: 1, tick: 4 }),
      );
      await page.click('#undo');
      await settled();
      expect(await verifiedTicks()).toEqual([6, 4]);
      await page.click('#redo');
      await settled();
      expect(await verifiedTicks()).toEqual([6, 4, 6]);
      await page.goto(server.url);
      await openSketch(saved);
      expect(await verifiedTicks()).toEqual([6, 4, 6]);
      expect((await exported()).regions).toEqual(after.regions);
    },
    20000,
  );

  it('uses the new branch delay after copying, and pastes multiple lanes by first audible tick', async () => {
    const input = JSON.parse(sketch(false).toString());
    input.notes[0].tick = 12;
    await openSketch(Buffer.from(JSON.stringify(input)));
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Escape');
    await point(12, 3, 'right');
    await ready();
    expect(await verifiedTicks()).toEqual([12, 6]);
    await point(2, 0);
    await page.evaluate("import('./studio/playback.js').then(m=>m.seek(0.8, false, false))");
    await page.keyboard.press('Control+v');
    await settled();
    expect(await verifiedTicks()).toEqual([12, 6, 16, 24]);
    expect(await page.textContent('#time')).toBe('00:00.8');
    expect(exportedTicks(await exported())).toEqual([6, 12, 16, 24]);
  }, 20000);

  it('keeps actual note, base and repeater blocks after changes in playback order and warm or cold undo', async () => {
    await openSketch(sketch(false));
    await point(12, 3, 'right');
    await point(12, 3, 'right');
    await ready();
    expect(await page.textContent('#dirty')).toContain('1 处中继器');
    const before = await exported();
    await point(-1, 2);
    await page.click('#deleteCustomWire');
    await page.click('#ok');
    await page.waitForSelector('#pulseInfo[data-hits="1"]', { state: 'attached' });
    for (const cold of [false, true]) {
      if (cold) {
        await page.click('#redo');
        await page.waitForSelector('#pulseInfo[data-hits="1"]', { state: 'attached' });
        await page.evaluate("import('./studio/recent.js').then(m=>m.discardRecent())");
      }
      await page.click('#undo');
      await page.waitForSelector('#pulseInfo[data-hits="2"]', { state: 'attached' });
      expect((await exported()).regions).toEqual(before.regions);
    }
    const file = await download('saveProject');
    await page.goto(server.url);
    await openSketch(file);
    expect((await exported()).regions).toEqual(before.regions);
  }, 30000);

  it('removes the child tapping generated dust, with both voices, and restores them on undo', async () => {
    await openSketch(sketch(true));
    await point(3, 3);
    await page.click('#removeOne');
    await page.waitForFunction(() =>
      document.getElementById('notice')?.textContent?.includes('断开自绘支线'),
    );
    expect(await page.isEnabled('#export')).toBe(true);
    await point(-1, 2);
    await page.click('#deleteCustomWire');
    expect(await page.textContent('#message')).toContain('2 个依赖音符 和 1 条依赖支线');
    await page.click('#ok');
    expect(await page.isDisabled('#export')).toBe(true);
    await page.click('#undo');
    await ready();
    expect(await page.getAttribute('#pulseInfo', 'data-hits')).toBe('2');
    await point(0, 5);
    expect(await page.textContent('#props')).toContain('已接通');
    await page.click('#redo');
    expect(await page.isDisabled('#export')).toBe(true);
  }, 20000);

  it('identifies a missing power source in an older orphaned project', async () => {
    const old = JSON.parse(sketch(true).toString());
    old.wires.shift();
    old.notes.shift();
    await page.setInputFiles('#file', {
      name: 'old.musicbox',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(JSON.stringify(old)),
    });
    await page.waitForSelector('#pulseInfo[data-verified="false"]');
    await page.keyboard.press('v');
    await page.click('#fit');
    await point(0, 5);
    expect(await page.textContent('#props')).toContain('未接电源');
    await page.click('#export');
    expect(await page.textContent('#issues')).toContain('信号与乐谱有差异');
  }, 20000);

  it('exports manual input and command projects without waiting for a button simulation', async () => {
    await page.setInputFiles('#file', demo);
    for (const mode of ['manual', 'command']) {
      await page.click('#prefsBtn');
      if (mode === 'manual') await page.uncheck('#autoWire');
      else await page.selectOption('#commandPlayback', 'true');
      await page.click('#applyMix');
      await page.waitForSelector('#quickExport:enabled');
      expect(await page.getAttribute('#pulseInfo', 'data-verified')).toBeNull();
      await page.click('#quickExport');
      if (mode === 'manual') expect(await page.textContent('#issues')).toContain('手动同步启动');
      if (await page.isVisible('#review')) await page.click('#reviewSave');
      await page.click('#stepsDone');
    }
  }, 20000);

  it('waits for the current signal check, including inside an open review, before allowing export', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      '**/signal.js',
      async (route) => {
        await gate;
        await route.fulfill({
          contentType: 'text/javascript',
          body: 'onmessage=()=>postMessage({done:true,hits:[]})',
        });
      },
      { times: 1 },
    );
    try {
      await page.setInputFiles('#file', {
        name: 'test.musicbox',
        mimeType: 'application/octet-stream',
        buffer: sketch(false),
      });
      await page.waitForSelector('#editorReport');
      expect(await page.textContent('#editorReport')).toContain('检查中');
      for (const id of ['export', 'quickExport']) expect(await page.isDisabled('#' + id)).toBe(true);
      await page.click('#editorReport');
      expect(await page.isDisabled('#reviewSave')).toBe(true);
      expect(await page.textContent('#issues')).not.toContain('可直接导出');
    } finally {
      release();
    }
    await page.waitForSelector('#reviewSave:enabled');
    expect(await page.textContent('#issues')).toContain('信号与乐谱有差异');
    await page.click('#reviewClose');
    await page.click('#export');
    await page.waitForSelector('#review[open]');
    expect(await page.textContent('#issues')).toContain('信号与乐谱有差异');
  }, 20000);

  it('keeps the applied author and sample when undoing and redoing a note deletion', async () => {
    await page.setInputFiles('#file', demo);
    await ready();
    await page.click('#advanced');
    await page.locator('#trackList .laneItem').first().click();
    await page.click('#removeOne');
    await page.waitForSelector('#pulseInfo[data-hits="94"]', { state: 'attached' });
    await page.click('#mixTop');
    await page.check('#sample');
    await page.click('#tabPrefs');
    await page.click('#exportAdvanced summary');
    await page.fill('#author', 'TestAuthor');
    await page.click('#applyMix');
    for (const action of ['undo', 'redo']) {
      await page.click('#' + action);
      await page.waitForSelector('#pulseInfo[data-hits="' + (action === 'undo' ? 95 : 94) + '"]', {
        state: 'attached',
      });
      await page.click('#mixTop');
      expect(await page.inputValue('#author')).toBe('TestAuthor');
      expect(await page.isChecked('#sample')).toBe(true);
      await page.click('#cancelMix');
      expect(
        await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))),
      ).toBe(true);
      expect((await exported()).metadata.author).toBe('TestAuthor');
    }
  }, 20000);

  it('follows the piano recommendation across mixer sessions and respects a saved manual override', async () => {
    await page.setInputFiles('#file', pianoMidi());
    await page.click('#tracksBtn');
    const wide = page.locator('#mixRows input').first();
    await wide.uncheck();
    await page.selectOption('#instrumentMode', 'auto');
    await mixReady();
    expect(await page.isChecked('#sample')).toBe(false);
    await page.click('#applyMix');
    for (const checked of [true, false, true]) {
      await page.click('#tracksBtn');
      await wide.setChecked(checked);
      await mixReady();
      expect(await page.isChecked('#sample')).toBe(checked);
      await page.click('#applyMix');
    }
    await page.click('#tracksBtn');
    await page.uncheck('#sample');
    await page.click('#applyMix');
    const buffer = await download('saveQuickProject');
    await page.goto(server.url);
    await page.setInputFiles('#file', {
      name: 'manual.musicbox',
      mimeType: 'application/octet-stream',
      buffer,
    });
    await page.click('#mixTop');
    await wide.uncheck();
    await mixReady();
    await wide.check();
    await mixReady();
    expect(await page.isChecked('#sample')).toBe(false);
  }, 30000);

  it('uses the configured game speed in playback, selection, time labels and reflow', async () => {
    await page.setInputFiles('#file', demo);
    await page.click('#prefsBtn');
    await page.click('#exportAdvanced summary');
    await page.fill('#baseTps', '40');
    await mixReady();
    await page.click('#applyMix');
    await ready();
    await page.click('#advanced');
    const timing = () =>
      page.evaluate<number[]>(
        "import('./studio/session.js').then(({studio:s})=>[s.duration,s.model.ticks,s.journey.at(-1)[0]])",
      );
    expect(await timing()).toEqual([12.45, 458, 498]);
    expect(await page.textContent('#duration')).toContain('00:12.45');
    await page.click('#pencil');
    expect(await page.textContent('#stepDuration')).toBe('0.05 秒');
    await page.keyboard.press('v');
    await page.locator('#trackList .laneItem').first().click();
    await page.click('#removeOne');
    await page.waitForSelector('#pulseInfo[data-hits="94"]', { state: 'attached' });
    const [duration, ticks] = await timing();
    expect(duration).toBeCloseTo(ticks! / 40 + 1);
  }, 20000);

  it('schedules 50 ms gaps in draft, solo, main and selected playback at 40 TPS', async () => {
    const midi = new Midi();
    const track = midi.addTrack();
    for (const time of [0.05, 0.1, 0.15]) track.addNote({ midi: 60, time, duration: 0.025, velocity: 0.8 });
    await page.setInputFiles('#file', {
      name: 'timing.mid',
      mimeType: 'audio/midi',
      buffer: Buffer.from(midi.toArray()),
    });
    await page.click('#prefsBtn');
    await page.click('#exportAdvanced summary');
    await page.fill('#baseTps', '40');
    await mixReady();
    await page.click('#tabTracks');
    // Record scheduled Web Audio start times without depending on host speaker latency.
    await page.evaluate(() => {
      AudioBufferSourceNode.prototype.start = function (when = 0) {
        const starts = JSON.parse(document.body.dataset.starts || '[]');
        starts.push(when);
        document.body.dataset.starts = JSON.stringify(starts);
      };
    });
    const check = async (selector: string) => {
      await page.evaluate(() => {
        document.body.dataset.starts = '[]';
      });
      await page.click(selector);
      await page.waitForFunction(() => JSON.parse(document.body.dataset.starts || '[]').length >= 3);
      const starts = await page.evaluate<number[]>(() => JSON.parse(document.body.dataset.starts!));
      expect(starts.map((t) => Math.round((t - starts[0]!) * 1000))).toEqual([0, 50, 100]);
      await page.click(selector);
    };
    await check('#previewMix');
    await check('#mixRows button');
    await page.click('#applyMix');
    await ready();
    await check('#quickPlay');
    await page.click('#advanced');
    await page.keyboard.press('Control+a');
    expect(await page.textContent('#later')).toContain('0.05 秒');
    await check('#batchListen');
  }, 20000);
});
