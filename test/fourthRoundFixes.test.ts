import { spawnSync } from 'node:child_process';
import { Midi } from '@tonejs/midi';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CustomWire } from '../src/core/editor/customWire';
import { parseLitematic } from '../src/core/litematic/build';
import { parseProject, stringifyProject } from '../src/renderer/studio/projectFile.js';
import { defaults } from '../src/renderer/studio/settings.js';
import {
  createSequenceScheduler,
  exportGuidanceFor,
  openingSampleKeys,
  riskMessagesFor,
  summarizeWirePower,
} from '../src/renderer/studio/studioLogic.js';

const { serveRenderer } = createRequire(resolve('test/fourthRoundFixes.test.ts'))(
  '../scripts/serve-renderer.cjs',
) as {
  serveRenderer: () => Promise<{ url: string; close: () => void }>;
};
const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].some(
  (root) => root && existsSync(resolve(root, 'Microsoft/Edge/Application/msedge.exe')),
);
const demo = 'test/fixtures/redstone-overture.mid';
const multi16 = 'test/fixtures/happy-birthday-16.mid';
const delayedTempo = 'test/fixtures/delayed-tempo.mid';

function makeTwoTrackMidi(): Buffer {
  const midi = new Midi();
  midi.header.setTempo(120);
  const t0 = midi.addTrack();
  t0.name = 'Bass Track';
  t0.instrument.number = 32; // Acoustic Bass -> bass
  t0.addNote({ midi: 48, time: 0.2, duration: 0.2 });
  t0.addNote({ midi: 52, time: 0.6, duration: 0.2 });
  const t1 = midi.addTrack();
  t1.name = 'Flute Track';
  t1.instrument.number = 73; // Flute -> flute
  t1.addNote({ midi: 72, time: 0.2, duration: 0.2 });
  t1.addNote({ midi: 76, time: 0.5, duration: 0.2 });
  t1.addNote({ midi: 79, time: 0.8, duration: 0.2 });
  return Buffer.from(midi.toArray());
}

/** Three simultaneous (harp, bass) pairs at 0.1s, 0.4s, 0.6s -> exact 300ms and 200ms gaps at 20 TPS. */
function makeThreePairMidi(): Buffer {
  const midi = new Midi();
  midi.header.setTempo(120);
  const times = [0.1, 0.4, 0.6];
  const t0 = midi.addTrack();
  t0.name = 'Harp Lead';
  t0.instrument.number = 0; // harp
  for (const [idx, time] of times.entries()) t0.addNote({ midi: 60 + idx * 2, time, duration: 0.1 });
  const t1 = midi.addTrack();
  t1.name = 'Bass Pair';
  t1.instrument.number = 32; // bass
  for (const [idx, time] of times.entries()) t1.addNote({ midi: 48 + idx * 2, time, duration: 0.1 });
  return Buffer.from(midi.toArray());
}

describe.skipIf(!edge && !existsSync(chromium.executablePath()))(
  'Fourth-round fixes: E2E regressions',
  () => {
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

    /**
     * Open a page whose generator Web Worker can be deterministically paused/released
     * via `window.__workerGate` (holding generator.js replies until tests release them).
     */
    async function openGatedPage(): Promise<Page> {
      const page = await browser.newPage({
        reducedMotion: 'reduce',
        viewport: { width: 1366, height: 860 },
        acceptDownloads: true,
      });
      page.setDefaultTimeout(10000);
      await page.addInitScript(() => {
        const OrigWorker = window.Worker;
        const held: Array<{
          id: number;
          layout: string | null;
          release: () => void;
          deliverEvenIfTerminated: () => void;
          failNext: (msg: string) => void;
          terminated: boolean;
        }> = [];
        let holdNext = false;
        let holdSignal = false;
        const heldSignal: Array<() => void> = [];
        let nextId = 1;
        const w = window as unknown as Record<string, unknown>;
        w.__workerGate = {
          setHold(flag: boolean) {
            holdNext = flag;
          },
          setHoldSignal(flag: boolean) {
            holdSignal = flag;
          },
          releaseSignal() {
            while (heldSignal.length) heldSignal.shift()!();
          },
          pending() {
            return held.map((h) => ({ id: h.id, layout: h.layout, terminated: h.terminated }));
          },
          releaseAll() {
            while (held.length) {
              const item = held.shift()!;
              item.release();
            }
          },
          forceLateReplies() {
            while (held.length) {
              const item = held.shift()!;
              item.deliverEvenIfTerminated();
            }
          },
          failFirst(msg: string) {
            const item = held.shift();
            item?.failNext(msg);
            return item?.id ?? null;
          },
          releaseFirst() {
            const item = held.shift();
            item?.release();
            return item?.id ?? null;
          },
        };

        class GatedWorker extends OrigWorker {
          #isGenerator: boolean;
          #isSignal: boolean;
          #lastLayout: string | null = null;
          #terminated = false;
          #userOnMessage: ((this: Worker, ev: MessageEvent) => unknown) | null = null;

          constructor(scriptURL: string | URL, options?: WorkerOptions) {
            super(scriptURL, options);
            this.#isGenerator = String(scriptURL).includes('generator.js');
            this.#isSignal = String(scriptURL).includes('signal.js');
            if (this.#isSignal) {
              super.onmessage = (ev: MessageEvent) => {
                const deliver = () => {
                  if (this.#terminated) return;
                  this.#userOnMessage?.call(this, ev);
                };
                if (holdSignal) heldSignal.push(deliver);
                else deliver();
              };
            }
            if (this.#isGenerator) {
              super.onmessage = (ev: MessageEvent) => {
                const deliver = () => {
                  if (this.#terminated) return;
                  this.#userOnMessage?.call(this, ev);
                };
                if (holdNext) {
                  const entry = {
                    id: nextId++,
                    layout: this.#lastLayout,
                    release: deliver,
                    deliverEvenIfTerminated: () => {
                      this.#userOnMessage?.call(this, ev);
                    },
                    failNext: (msg: string) => {
                      this.#userOnMessage?.call(this, new MessageEvent('message', { data: { error: msg } }));
                    },
                    terminated: false,
                  };
                  const origTerminate = this.terminate.bind(this);
                  this.terminate = () => {
                    this.#terminated = true;
                    entry.terminated = true;
                    origTerminate();
                  };
                  held.push(entry);
                } else {
                  deliver();
                }
              };
            }
          }

          override set onmessage(fn: ((this: Worker, ev: MessageEvent) => unknown) | null) {
            if (this.#isGenerator || this.#isSignal) {
              this.#userOnMessage = fn;
            } else {
              super.onmessage = fn;
            }
          }
          override get onmessage() {
            return this.#isGenerator || this.#isSignal ? this.#userOnMessage : super.onmessage;
          }

          override postMessage(message: unknown, options?: StructuredSerializeOptions | Transferable[]) {
            if (this.#isGenerator && message && typeof message === 'object' && 'layout' in message) {
              this.#lastLayout = String((message as { layout?: string }).layout ?? '');
            }
            if (Array.isArray(options)) super.postMessage(message, options);
            else if (options) super.postMessage(message, options);
            else super.postMessage(message);
          }

          override terminate() {
            this.#terminated = true;
            super.terminate();
          }
        }
        window.Worker = GatedWorker as unknown as typeof Worker;
      });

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

    const isDirty = (page: Page) =>
      page.evaluate(() => {
        const ev = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(ev);
        return ev.defaultPrevented;
      });

    const waitSettled = async (page: Page, expectedLayout: 'conveyor' | 'lateral') => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const ok = await page.evaluate<boolean>(
          "import('./studio/session.js').then(({studio:s})=>!s.pending&&!s.reflow&&s.layout===" +
            JSON.stringify(expectedLayout) +
            '&&s.model?.cfg.redstoneLayout===' +
            JSON.stringify(expectedLayout) +
            "&&document.getElementById('pulseInfo')?.getAttribute('data-verified')==='true')",
        );
        if (ok) return;
        await page.waitForTimeout(25);
      }
      throw new Error('Timed out waiting for settled layout: ' + expectedLayout);
    };

    const exportRegions = async (page: Page) => {
      const dl = page.waitForEvent('download');
      await page.click('#export');
      if (await page.isVisible('#review')) await page.click('#reviewSave');
      const data = parseLitematic(readFileSync((await (await dl).path())!));
      await page.click('#stepsDone');
      return data.regions;
    };

    const saveProjectParsed = async (page: Page) => {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#saveProject')]);
      return parseProject(readFileSync((await dl.path())!, 'utf8'));
    };

    it('1a: rapid A->B->A and A->B->A->B layout switching on unedited MIDI cancels stale jobs, preserves final choice, unsaved state, and exported regions', async () => {
      const page = await openGatedPage();
      try {
        await page.setInputFiles('#file', demo);
        await page.waitForSelector('#advanced:enabled');
        await page.click('#advanced');
        await waitSettled(page, 'conveyor');
        const conveyorRegions = await exportRegions(page);
        expect(await isDirty(page)).toBe(false);

        // Hold generator replies to deterministically exercise A -> B -> A while B is still in flight.
        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.selectOption('#layout', 'lateral');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length === 1,
        );
        // Immediately switch back to conveyor before lateral finishes!
        await page.selectOption('#layout', 'conveyor');
        // Release any held worker replies and allow unheld future replies.
        await page.evaluate(() => {
          const g = (
            window as unknown as { __workerGate: { setHold: (v: boolean) => void; releaseAll: () => void } }
          ).__workerGate;
          g.setHold(false);
          g.releaseAll();
        });
        await page.waitForTimeout(150);
        await waitSettled(page, 'conveyor');

        expect(await page.inputValue('#layout')).toBe('conveyor');
        expect(await isDirty(page)).toBe(false);
        expect(await page.isEnabled('#export')).toBe(true);
        expect(await exportRegions(page)).toEqual(conveyorRegions);
        const savedAfterABA = await saveProjectParsed(page);
        expect(savedAfterABA.cfg.redstoneLayout).toBe('conveyor');
        expect(savedAfterABA.score).toBeNull();

        // Now test A -> B -> A -> B (conveyor -> lateral -> conveyor -> lateral): final choice lateral MUST win!
        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.selectOption('#layout', 'lateral');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length >= 1,
        );
        await page.selectOption('#layout', 'conveyor');
        await page.selectOption('#layout', 'lateral');
        await page.evaluate(() => {
          const g = (
            window as unknown as { __workerGate: { setHold: (v: boolean) => void; releaseAll: () => void } }
          ).__workerGate;
          g.setHold(false);
          g.releaseAll();
        });
        await waitSettled(page, 'lateral');
        expect(await page.inputValue('#layout')).toBe('lateral');
        expect(await isDirty(page)).toBe(true);
        const lateralRegions = await exportRegions(page);
        expect(lateralRegions).not.toEqual(conveyorRegions);

        // Reverse direction B -> A -> B (lateral -> conveyor -> lateral) from saved lateral!
        await saveProjectParsed(page);
        expect(await isDirty(page)).toBe(false);
        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.selectOption('#layout', 'conveyor');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length >= 1,
        );
        await page.selectOption('#layout', 'lateral');
        await page.evaluate(() => {
          const g = (
            window as unknown as { __workerGate: { setHold: (v: boolean) => void; releaseAll: () => void } }
          ).__workerGate;
          g.setHold(false);
          g.releaseAll();
        });
        await page.waitForTimeout(150);
        await waitSettled(page, 'lateral');
        expect(await page.inputValue('#layout')).toBe('lateral');
        expect(await isDirty(page)).toBe(false);
        expect(await exportRegions(page)).toEqual(lateralRegions);

        // Also verify multi-instrument happy-birthday-16.mid A->B->A stays on conveyor cleanly.
        await page.setInputFiles('#file', multi16);
        await waitSettled(page, 'conveyor');
        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.selectOption('#layout', 'lateral');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length >= 1,
        );
        await page.selectOption('#layout', 'conveyor');
        await page.evaluate(() => {
          const g = (
            window as unknown as { __workerGate: { setHold: (v: boolean) => void; releaseAll: () => void } }
          ).__workerGate;
          g.setHold(false);
          g.releaseAll();
        });
        await page.waitForTimeout(150);
        await waitSettled(page, 'conveyor');
        expect(await page.inputValue('#layout')).toBe('conveyor');
        expect(await isDirty(page)).toBe(false);
      } finally {
        await page.close();
      }
    }, 40000);

    it('1b: rapid A->B->A and A->B->A->B work cleanly on repeater-edited, manually note-edited, and custom-wire projects without corrupting undo stack or dirty state', async () => {
      const page = await openGatedPage();
      try {
        // 1) Manually note-edited MIDI
        await page.setInputFiles('#file', demo);
        await page.waitForSelector('#advanced:enabled');
        await page.click('#advanced');
        await waitSettled(page, 'conveyor');
        await page.locator('#trackList .laneItem').first().click();
        await page.click('#up');
        if (await page.isVisible('#back')) await page.click('#back');
        await saveProjectParsed(page);
        expect(await isDirty(page)).toBe(false);
        const pastLenBefore = await page.evaluate<number>(
          "import('./studio/session.js').then(({studio:s})=>s.past.length)",
        );

        // A -> B -> A while B is held -> must cancel B, push 0 ops to undo stack, stay clean!
        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.selectOption('#layout', 'lateral');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length >= 1,
        );
        await page.selectOption('#layout', 'conveyor');
        await page.evaluate(() => {
          const g = (
            window as unknown as { __workerGate: { setHold: (v: boolean) => void; releaseAll: () => void } }
          ).__workerGate;
          g.setHold(false);
          g.releaseAll();
        });
        await page.waitForTimeout(150);
        await waitSettled(page, 'conveyor');
        expect(await page.inputValue('#layout')).toBe('conveyor');
        expect(await isDirty(page)).toBe(false);
        expect(
          await page.evaluate<number>("import('./studio/session.js').then(({studio:s})=>s.past.length)"),
        ).toBe(pastLenBefore);

        // A -> B -> A -> B -> lands on lateral with 1 layout op in past, undo returns clean!
        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.selectOption('#layout', 'lateral');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length >= 1,
        );
        await page.selectOption('#layout', 'conveyor');
        await page.selectOption('#layout', 'lateral');
        await page.evaluate(() => {
          const g = (
            window as unknown as { __workerGate: { setHold: (v: boolean) => void; releaseAll: () => void } }
          ).__workerGate;
          g.setHold(false);
          g.releaseAll();
        });
        await waitSettled(page, 'lateral');
        expect(await page.inputValue('#layout')).toBe('lateral');
        expect(await isDirty(page)).toBe(true);
        expect(
          await page.evaluate<number>("import('./studio/session.js').then(({studio:s})=>s.past.length)"),
        ).toBe(pastLenBefore + 1);
        await page.click('#undo');
        await waitSettled(page, 'conveyor');
        expect(await isDirty(page)).toBe(false);

        // 2) Repeater-edited MIDI (preserving Codex P0 #1 relocation + notes: null)
        await page.goto(server.url);
        await page.setInputFiles('#file', demo);
        await page.waitForSelector('#advanced:enabled');
        await page.click('#advanced');
        await waitSettled(page, 'conveyor');
        const [repX, repY] = await page.evaluate<[number, number]>(
          "import('./studio/session.js').then(({studio:s})=>{const r=document.getElementById('grid').getBoundingClientRect();const rep=Object.values(s.model.repeaters).find(v=>!v.protectedReason);return [r.left+s.ox+s.scale*(rep.x+.5),r.top+s.oy+s.scale*(rep.z+.5)]})",
        );
        await page.mouse.click(repX, repY, { button: 'right' });
        await waitSettled(page, 'conveyor');
        await saveProjectParsed(page);
        expect(await isDirty(page)).toBe(false);

        // A -> B -> A while B is held -> cancels cleanly, stays clean, repeater edit intact!
        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.selectOption('#layout', 'lateral');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length >= 1,
        );
        await page.selectOption('#layout', 'conveyor');
        await page.evaluate(() => {
          const g = (
            window as unknown as { __workerGate: { setHold: (v: boolean) => void; releaseAll: () => void } }
          ).__workerGate;
          g.setHold(false);
          g.releaseAll();
        });
        await page.waitForTimeout(150);
        await waitSettled(page, 'conveyor');
        expect(await isDirty(page)).toBe(false);
        expect(await page.textContent('#dirty')).toContain('1 处中继器');

        // 3) Custom-wire project A -> B -> A and A -> B -> A -> B
        const branch: CustomWire = {
          id: 1,
          source: { x: -1, z: 0 },
          cells: [
            ...[1, 2, 3, 4, 5, 6].map((d) => ({ x: -1, z: d, kind: 'wire' as const })),
            { x: 0, z: 6, kind: 'wire' as const },
          ],
          lane: { line: 1, z: 6, startX: 1, baseDelayRt: 0, tailStrength: 8, name: '支线 1' },
        };
        const wireProj = Buffer.from(
          stringifyProject({
            name: 'wire-switch.mid',
            midi: null,
            cfg: defaults(),
            bpm: 120,
            lanes: ['主线'],
            spacing: 1,
            wires: [branch],
            score: [
              { uid: 0, line: 0, tick: 2, key: 'harp', n: 12 },
              { uid: 1, line: 0, tick: 12, key: 'harp', n: 6 },
              { uid: 2, line: 0, tick: 12, key: 'harp', n: 10 },
              { uid: 3, line: 0, tick: 12, key: 'harp', n: 14 },
              { uid: 4, line: 0, tick: 12, key: 'harp', n: 18 },
              { uid: 5, line: 1, tick: 4, key: 'bell', n: 12 },
            ],
          }),
        );
        await page.goto(server.url);
        await page.setInputFiles('#file', {
          name: 'wire-switch.musicbox',
          mimeType: 'application/octet-stream',
          buffer: wireProj,
        });
        await waitSettled(page, 'conveyor');
        const wireConveyorRegions = await exportRegions(page);
        expect(await isDirty(page)).toBe(false);

        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.selectOption('#layout', 'lateral');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length >= 1,
        );
        await page.selectOption('#layout', 'conveyor');
        await page.evaluate(() => {
          const g = (
            window as unknown as { __workerGate: { setHold: (v: boolean) => void; releaseAll: () => void } }
          ).__workerGate;
          g.setHold(false);
          g.releaseAll();
        });
        await page.waitForTimeout(150);
        await waitSettled(page, 'conveyor');
        expect(await isDirty(page)).toBe(false);
        expect(await exportRegions(page)).toEqual(wireConveyorRegions);

        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.selectOption('#layout', 'lateral');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length >= 1,
        );
        await page.selectOption('#layout', 'conveyor');
        await page.selectOption('#layout', 'lateral');
        await page.evaluate(() => {
          const g = (
            window as unknown as { __workerGate: { setHold: (v: boolean) => void; releaseAll: () => void } }
          ).__workerGate;
          g.setHold(false);
          g.releaseAll();
        });
        await waitSettled(page, 'lateral');
        expect(await page.inputValue('#layout')).toBe('lateral');
        expect(await isDirty(page)).toBe(true);
        expect(await exportRegions(page)).not.toEqual(wireConveyorRegions);
      } finally {
        await page.close();
      }
    }, 45000);

    it('1c: layout selector never cancels unrelated import/edit, keeps pending-sim export lock, and ignores failed or late worker replies', async () => {
      const page = await openGatedPage();
      try {
        // 1) Pending-sim export lock must remain disabled after cancelling an in-flight layout switch.
        await page.evaluate(() =>
          (
            window as unknown as { __workerGate: { setHoldSignal: (v: boolean) => void } }
          ).__workerGate.setHoldSignal(true),
        );
        await page.setInputFiles('#file', demo);
        await page.waitForSelector('#advanced:enabled');
        await page.click('#advanced');
        expect(await page.isDisabled('#export')).toBe(true);

        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.selectOption('#layout', 'lateral');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length === 1,
        );
        await page.selectOption('#layout', 'conveyor');
        // Still simulating original circuit -> export MUST remain disabled!
        expect(await page.isDisabled('#export')).toBe(true);
        expect(await page.isDisabled('#quickExport')).toBe(true);
        // Force late reply from cancelled lateral worker -> must be completely ignored!
        await page.evaluate(() => {
          const g = (
            window as unknown as {
              __workerGate: {
                setHold: (v: boolean) => void;
                setHoldSignal: (v: boolean) => void;
                forceLateReplies: () => void;
                releaseSignal: () => void;
              };
            }
          ).__workerGate;
          g.setHold(false);
          g.forceLateReplies();
          g.setHoldSignal(false);
          g.releaseSignal();
        });
        await waitSettled(page, 'conveyor');
        expect(await page.isEnabled('#export')).toBe(true);

        // 2) Failed layout switch recovers cleanly to current layout without corrupting state.
        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.selectOption('#layout', 'lateral');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length === 1,
        );
        await page.evaluate(() => {
          const g = (
            window as unknown as {
              __workerGate: { setHold: (v: boolean) => void; failFirst: (msg: string) => void };
            }
          ).__workerGate;
          g.setHold(false);
          g.failFirst('测试模拟失败');
        });
        await waitSettled(page, 'conveyor');
        expect(await page.inputValue('#layout')).toBe('conveyor');
        expect(await isDirty(page)).toBe(false);

        // 3) Unrelated MIDI import MUST NOT be cancelled when #layout is changed mid-import.
        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.setInputFiles('#file', multi16);
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length === 1,
        );
        await page.selectOption('#layout', 'lateral');
        // Layout change during unrelated import resets selector and keeps import pending!
        expect(await page.inputValue('#layout')).toBe('conveyor');
        const importStillAlive = await page.evaluate(() => {
          const items = (
            window as unknown as { __workerGate: { pending: () => Array<{ terminated: boolean }> } }
          ).__workerGate.pending();
          return items.length === 1 && !items[0]!.terminated;
        });
        expect(importStillAlive).toBe(true);
        await page.evaluate(() => {
          const g = (
            window as unknown as { __workerGate: { setHold: (v: boolean) => void; releaseAll: () => void } }
          ).__workerGate;
          g.setHold(false);
          g.releaseAll();
        });
        await waitSettled(page, 'conveyor');
        expect(await page.textContent('#title')).toBe('happy-birthday-16.mid');

        // 4) Unrelated structural edit reflow (deleting a note) MUST NOT be cancelled when #layout changes.
        await page.locator('#trackList .laneItem').first().click();
        await page.evaluate(() =>
          (window as unknown as { __workerGate: { setHold: (v: boolean) => void } }).__workerGate.setHold(
            true,
          ),
        );
        await page.click('#removeOne');
        await page.waitForFunction(
          () =>
            (window as unknown as { __workerGate: { pending: () => unknown[] } }).__workerGate.pending()
              .length === 1,
        );
        if (await page.isVisible('#back')) await page.click('#back');
        await page.selectOption('#layout', 'lateral');
        expect(await page.inputValue('#layout')).toBe('conveyor');
        const editStillAlive = await page.evaluate(() => {
          const items = (
            window as unknown as { __workerGate: { pending: () => Array<{ terminated: boolean }> } }
          ).__workerGate.pending();
          return items.length === 1 && !items[0]!.terminated;
        });
        expect(editStillAlive).toBe(true);
        await page.evaluate(() => {
          const g = (
            window as unknown as { __workerGate: { setHold: (v: boolean) => void; releaseAll: () => void } }
          ).__workerGate;
          g.setHold(false);
          g.releaseAll();
        });
        await waitSettled(page, 'conveyor');
        expect(await page.textContent('#dirty')).toContain('已改 1 音');
      } finally {
        await page.close();
      }
    }, 45000);

    async function openAudioSpyPage(): Promise<Page> {
      const page = await browser.newPage({
        reducedMotion: 'reduce',
        viewport: { width: 1366, height: 860 },
        acceptDownloads: true,
      });
      page.setDefaultTimeout(10000);
      await page.addInitScript(() => {
        const sampleMeta = new WeakMap<AudioBuffer, string>();
        const bufTag = new WeakMap<ArrayBuffer, string>();
        const origFetch = window.fetch.bind(window);
        window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
          const res = await origFetch(input, init);
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const m = /\/audition-(vanilla|piano)\/([a-z_]+)\.mp3$/.exec(url);
          if (m) {
            const tag = `${m[1]}:${m[2]}`;
            const origArrayBuffer = res.arrayBuffer.bind(res);
            res.arrayBuffer = async () => {
              const ab = await origArrayBuffer();
              bufTag.set(ab, tag);
              return ab;
            };
          }
          return res;
        };
        const origDecode = BaseAudioContext.prototype.decodeAudioData;
        BaseAudioContext.prototype.decodeAudioData = function (
          this: BaseAudioContext,
          audioData: ArrayBuffer,
          ...rest: unknown[]
        ) {
          const tag = bufTag.get(audioData) || 'unknown';
          const p = (origDecode as (...args: unknown[]) => Promise<AudioBuffer>).call(
            this,
            audioData,
            ...rest,
          );
          return p.then((buf: AudioBuffer) => {
            sampleMeta.set(buf, tag);
            return buf;
          });
        } as typeof BaseAudioContext.prototype.decodeAudioData;

        const starts: Array<{ at: number; rate: number; sample: string; ctxNow: number }> = [];
        let generatorPosts = 0;
        const origStart = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (when?: number, offset?: number, duration?: number) {
          const ctxNow = this.context.currentTime;
          starts.push({
            at: when ?? ctxNow,
            rate: Number(this.playbackRate.value.toFixed(6)),
            sample: (this.buffer && sampleMeta.get(this.buffer)) || 'unknown',
            ctxNow,
          });
          return origStart.call(this, when, offset, duration);
        };
        const OrigWorker = window.Worker;
        class SpyWorker extends OrigWorker {
          #isGenerator: boolean;
          constructor(url: string | URL, opts?: WorkerOptions) {
            super(url, opts);
            this.#isGenerator = String(url).includes('generator.js');
          }
          override postMessage(msg: unknown, options?: StructuredSerializeOptions | Transferable[]) {
            if (this.#isGenerator) generatorPosts++;
            if (Array.isArray(options)) super.postMessage(msg, options);
            else if (options) super.postMessage(msg, options);
            else super.postMessage(msg);
          }
        }
        window.Worker = SpyWorker as unknown as typeof Worker;
        (window as unknown as Record<string, unknown>).__audioSpy = {
          clear() {
            starts.length = 0;
          },
          read() {
            return starts.slice();
          },
          workerPosts() {
            return generatorPosts;
          },
          resetWorkerPosts() {
            generatorPosts = 0;
          },
        };
      });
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

    type AudioStart = { at: number; rate: number; sample: string; ctxNow: number };

    async function recordAudition(
      page: Page,
      selector: string,
      nth = 0,
      waitMs = 350,
    ): Promise<AudioStart[]> {
      await page.evaluate(() =>
        (window as unknown as { __audioSpy: { clear: () => void } }).__audioSpy.clear(),
      );
      const btn = page.locator(selector).nth(nth);
      await btn.click();
      await page.waitForTimeout(waitMs);
      const list = await page.evaluate(() =>
        (window as unknown as { __audioSpy: { read: () => AudioStart[] } }).__audioSpy.read(),
      );
      // Stop playback cleanly if still playing.
      const txt = (await btn.textContent()) || '';
      if (txt.includes('■')) await btn.click();
      return list;
    }

    it('2a: unchanged mixer solo audition matches deleted note, pitch/instrument edit, repeater delay edit, undo, reopen, light settings, and draft cancel', async () => {
      const page = await openAudioSpyPage();
      try {
        await page.setInputFiles('#file', delayedTempo);
        await page.waitForSelector('#advanced:enabled');
        await page.click('#advanced');
        await waitSettled(page, 'conveyor');

        // 1) Delete the first note -> only 1 surviving note remains.
        await page.locator('#trackList .laneItem').first().click();
        await page.click('#removeOne');
        await waitSettled(page, 'conveyor');

        await page.click('#mixTop');
        await page.waitForSelector('#mixer[open]');
        const fullAfterDelete = await recordAudition(page, '#previewMix');
        const soloAfterDelete = await recordAudition(page, '#mixRows button', 0);
        expect(fullAfterDelete).toHaveLength(1);
        expect(soloAfterDelete).toHaveLength(1);
        expect(soloAfterDelete[0]!.sample).toBe(fullAfterDelete[0]!.sample);
        expect(soloAfterDelete[0]!.rate).toBe(fullAfterDelete[0]!.rate);

        // Light settings (author & sample) MUST NOT trigger generator worker recalculation.
        await page.evaluate(() =>
          (
            window as unknown as { __audioSpy: { resetWorkerPosts: () => void } }
          ).__audioSpy.resetWorkerPosts(),
        );
        await page.click('#tabPrefs');
        if (!(await page.locator('#exportAdvanced').evaluate((el: HTMLDetailsElement) => el.open))) {
          await page.click('#exportAdvanced summary');
        }
        await page.fill('#author', 'Tester');
        await page.click('#tabTracks');
        await page.click('#sample');
        await page.waitForTimeout(300);
        const postsAfterLight = await page.evaluate(() =>
          (window as unknown as { __audioSpy: { workerPosts: () => number } }).__audioSpy.workerPosts(),
        );
        expect(postsAfterLight).toBe(0);
        await page.click('#sample'); // revert sample
        await page.click('#cancelMix');

        // 2) Change surviving note's voice & pitch -> solo reflects updated sample & playbackRate.
        await page.locator('#trackList .laneItem').first().click();
        await page.selectOption('#instrument', 'bell');
        await page.click('#up');
        await page.click('#mixTop');
        await page.waitForSelector('#mixer[open]');
        const fullAfterVoice = await recordAudition(page, '#previewMix');
        const soloAfterVoice = await recordAudition(page, '#mixRows button', 0);
        expect(fullAfterVoice).toHaveLength(1);
        expect(soloAfterVoice).toHaveLength(1);
        expect(soloAfterVoice[0]!.sample).toBe('vanilla:bell');
        expect(soloAfterVoice[0]!.rate).toBe(fullAfterVoice[0]!.rate);
        await page.click('#cancelMix');

        // 3) Save .musicbox and reopen -> solo STILL plays the 1 edited bell note, never 2 raw MIDI notes!
        const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#saveProject')]);
        const savedBytes = readFileSync((await dl.path())!);
        await page.goto(server.url);
        await page.setInputFiles('#file', {
          name: 'delayed-edited.musicbox',
          mimeType: 'application/octet-stream',
          buffer: savedBytes,
        });
        await waitSettled(page, 'conveyor');
        await page.click('#mixTop');
        await page.waitForSelector('#mixer[open]');
        const soloAfterReopen = await recordAudition(page, '#mixRows button', 0);
        expect(soloAfterReopen).toHaveLength(1);
        expect(soloAfterReopen[0]!.sample).toBe('vanilla:bell');
        await page.click('#cancelMix');

        // 4) Reload original delayed-tempo, edit repeater delay between the 2 notes -> solo reflects shifted interval & undo restores it!
        await page.goto(server.url);
        await page.setInputFiles('#file', delayedTempo);
        await page.waitForSelector('#advanced:enabled');
        await page.click('#advanced');
        await waitSettled(page, 'conveyor');
        const beforeTicks = await page.evaluate<number[]>(
          "import('./studio/session.js').then(({studio:s})=>s.events.map(n=>n.t))",
        );
        expect(beforeTicks).toHaveLength(2);
        const baseGapSec = (beforeTicks[1]! - beforeTicks[0]!) / 20;

        // Cycle repeater between note 0 and note 1.
        const [repX, repY] = await page.evaluate<[number, number]>(
          "import('./studio/session.js').then(({studio:s})=>{const r=document.getElementById('grid').getBoundingClientRect();const reps=Object.values(s.model.repeaters).filter(v=>!v.protectedReason).sort((a,b)=>a.x-b.x);const rep=reps.at(-1);return [r.left+s.ox+s.scale*(rep.x+.5),r.top+s.oy+s.scale*(rep.z+.5)]})",
        );
        await page.mouse.click(repX, repY, { button: 'right' });
        await waitSettled(page, 'conveyor');
        const afterTicks = await page.evaluate<number[]>(
          "import('./studio/session.js').then(({studio:s})=>s.events.map(n=>n.t))",
        );
        const editedGapSec = (afterTicks[1]! - afterTicks[0]!) / 20;
        expect(editedGapSec).not.toBeCloseTo(baseGapSec, 3);

        await page.click('#mixTop');
        await page.waitForSelector('#mixer[open]');
        const fullAfterRep = await recordAudition(page, '#previewMix', 0, 450);
        const soloAfterRep = await recordAudition(page, '#mixRows button', 0, 450);
        expect(fullAfterRep).toHaveLength(2);
        expect(soloAfterRep).toHaveLength(2);
        expect(fullAfterRep[1]!.at - fullAfterRep[0]!.at).toBeCloseTo(editedGapSec, 2);
        expect(soloAfterRep[1]!.at - soloAfterRep[0]!.at).toBeCloseTo(editedGapSec, 2);

        // 5) Change draft baseTps to 40 -> BOTH full & solo use 40 TPS draft (original 2 notes at half gap),
        //    then Cancel -> edits and undo stack MUST be preserved intact!
        const pastBeforeDraft = await page.evaluate<number>(
          "import('./studio/session.js').then(({studio:s})=>s.past.length)",
        );
        await page.click('#tabPrefs');
        if (!(await page.locator('#exportAdvanced').evaluate((el: HTMLDetailsElement) => el.open))) {
          await page.click('#exportAdvanced summary');
        }
        await page.fill('#baseTps', '40');
        await page.waitForSelector('#applyMix:enabled');
        const fullDraft40 = await recordAudition(page, '#previewMix', 0, 450);
        await page.click('#tabTracks');
        const soloDraft40 = await recordAudition(page, '#mixRows button', 0, 450);
        expect(fullDraft40).toHaveLength(2);
        expect(soloDraft40).toHaveLength(2);
        expect(fullDraft40[1]!.at - fullDraft40[0]!.at).toBeCloseTo(0.25, 2);
        expect(soloDraft40[1]!.at - soloDraft40[0]!.at).toBeCloseTo(0.25, 2);
        await page.click('#cancelMix');
        expect(
          await page.evaluate<number>("import('./studio/session.js').then(({studio:s})=>s.past.length)"),
        ).toBe(pastBeforeDraft);
        expect(await page.textContent('#dirty')).toContain('1 处中继器');

        // Undo repeater edit -> solo returns to baseGapSec!
        await page.click('#undo');
        await waitSettled(page, 'conveyor');
        await page.click('#mixTop');
        await page.waitForSelector('#mixer[open]');
        const soloAfterUndo = await recordAudition(page, '#mixRows button', 0, 450);
        expect(soloAfterUndo).toHaveLength(2);
        expect(soloAfterUndo[1]!.at - soloAfterUndo[0]!.at).toBeCloseTo(baseGapSec, 2);
        await page.click('#cancelMix');
      } finally {
        await page.close();
      }
    }, 50000);

    it('2b: multi-track solo distinguishes unmerged tracks, handles empty edited track without raw fallback, labels merged tracks as 原轨试听, and honors 40 TPS', async () => {
      const page = await openAudioSpyPage();
      try {
        const midiBuf = makeTwoTrackMidi();
        await page.setInputFiles('#file', {
          name: 'two-tracks.mid',
          mimeType: 'audio/midi',
          buffer: midiBuf,
        });
        await page.waitForSelector('#advanced:enabled');
        await page.click('#advanced');
        await waitSettled(page, 'conveyor');

        // Switch to 40 TPS + unmerged ('off') + laneSharing off first and apply.
        await page.click('#mixTop');
        await page.waitForSelector('#mixer[open]');
        await page.click('#tabPrefs');
        await page.selectOption('#merge', 'off');
        await page.locator('#redPrefs details summary').click();
        if (await page.isChecked('#laneSharing')) await page.click('#laneSharing');
        if (!(await page.locator('#exportAdvanced').evaluate((el: HTMLDetailsElement) => el.open))) {
          await page.click('#exportAdvanced summary');
        }
        await page.fill('#baseTps', '40');
        await page.waitForSelector('#applyMix:enabled');
        await page.click('#applyMix');
        await waitSettled(page, 'conveyor');

        // Delete ALL 2 notes on Bass Track (source track 0) via clicking track 0's lane!
        const bassLaneIdx = await page.evaluate<number>(
          "import('./studio/session.js').then(({studio:s})=>s.model.lanes.findIndex(([,idx])=>idx===0))",
        );
        expect(bassLaneIdx).toBeGreaterThanOrEqual(0);
        for (let i = 0; i < 2; i++) {
          await page.locator('#trackList .laneItem').nth(bassLaneIdx).click();
          await page.click('#removeOne');
          await waitSettled(page, 'conveyor');
        }

        await page.click('#mixTop');
        await page.waitForSelector('#mixer[open]');
        // Unmerged tracks must NOT show 原轨试听.
        expect(await page.locator('#mixrow0 button').textContent()).toBe('▶');
        expect(await page.locator('#mixrow1 button').textContent()).toBe('▶');
        // Soloing Track 0 (all notes deleted!) MUST play 0 notes (never fall back to raw MIDI or play Track 1)!
        const soloEmpty = await recordAudition(page, '#mixrow0 button', 0, 250);
        expect(soloEmpty).toHaveLength(0);
        // Soloing Track 1 (3 flute notes at 40 TPS: gaps 0.3s, 0.3s) plays exact 3 flute notes!
        const soloFlute = await recordAudition(page, '#mixrow1 button', 0, 750);
        expect(soloFlute).toHaveLength(3);
        expect(soloFlute.every((n) => n.sample === 'vanilla:flute')).toBe(true);
        expect(soloFlute[1]!.at - soloFlute[0]!.at).toBeCloseTo(0.3, 2);
        expect(soloFlute[2]!.at - soloFlute[1]!.at).toBeCloseTo(0.3, 2);

        // Now force-merge both tracks onto 1 lane -> solo buttons MUST clearly display 原轨试听 and keep raw solo working!
        await page.click('#tabPrefs');
        await page.selectOption('#merge', 'force');
        await page.waitForSelector('#applyMix:enabled');
        page.once('dialog', (d) => d.accept());
        await page.click('#applyMix');
        await waitSettled(page, 'conveyor');

        await page.click('#mixTop');
        await page.waitForSelector('#mixer[open]');
        expect(await page.locator('#mixrow0 button').textContent()).toContain('原轨试听');
        expect(await page.locator('#mixrow1 button').textContent()).toContain('原轨试听');
        const mergedSolo0 = await recordAudition(page, '#mixrow0 button', 0, 600);
        const mergedSolo1 = await recordAudition(page, '#mixrow1 button', 0, 750);
        expect(mergedSolo0).toHaveLength(2);
        expect(mergedSolo1).toHaveLength(3);
        await page.click('#cancelMix');
      } finally {
        await page.close();
      }
    }, 50000);

    async function openSlowDecodePage(opts: {
      delayAfterArmMs?: number;
      hangKeys?: string[];
      failFirstKeys?: string[];
    }): Promise<Page> {
      const page = await browser.newPage({
        reducedMotion: 'reduce',
        viewport: { width: 1366, height: 860 },
        acceptDownloads: true,
      });
      page.setDefaultTimeout(10000);
      await page.addInitScript((cfg) => {
        const sampleMeta = new WeakMap<AudioBuffer, string>();
        const bufTag = new WeakMap<ArrayBuffer, string>();
        const failOnce = new Set<string>(cfg.failFirstKeys || []);
        const hangSet = new Set<string>(cfg.hangKeys || []);
        let armPromiseResolve: (() => void) | null = null;
        let armPromise: Promise<void> =
          cfg.delayAfterArmMs != null
            ? new Promise<void>((res) => {
                armPromiseResolve = res;
              })
            : Promise.resolve();
        const origFetch = window.fetch.bind(window);
        window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
          const res = await origFetch(input, init);
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const m = /\/audition-(vanilla|piano)\/([a-z_]+)\.mp3$/.exec(url);
          if (m) {
            const tag = `${m[1]}:${m[2]}`;
            const origArrayBuffer = res.arrayBuffer.bind(res);
            res.arrayBuffer = async () => {
              const ab = await origArrayBuffer();
              bufTag.set(ab, tag);
              return ab;
            };
          }
          return res;
        };
        const origDecode = BaseAudioContext.prototype.decodeAudioData;
        BaseAudioContext.prototype.decodeAudioData = function (
          this: BaseAudioContext,
          audioData: ArrayBuffer,
          ...rest: unknown[]
        ) {
          const tag = bufTag.get(audioData) || 'unknown';
          const keyOnly = tag.split(':')[1] || '';
          if (hangSet.has(tag) || hangSet.has(keyOnly)) {
            return new Promise<AudioBuffer>(() => {});
          }
          const run = async () => {
            await armPromise;
            if (failOnce.has(tag) || failOnce.has(keyOnly)) {
              failOnce.delete(tag);
              failOnce.delete(keyOnly);
              throw new DOMException('Simulated decode failure', 'EncodingError');
            }
            const buf = await (origDecode as (...args: unknown[]) => Promise<AudioBuffer>).call(
              this,
              audioData,
              ...rest,
            );
            sampleMeta.set(buf, tag);
            return buf;
          };
          return run();
        } as typeof BaseAudioContext.prototype.decodeAudioData;

        const starts: Array<{ at: number; rate: number; sample: string; ctxNow: number }> = [];
        const origStart = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (when?: number, offset?: number, duration?: number) {
          const ctxNow = this.context.currentTime;
          starts.push({
            at: when ?? ctxNow,
            rate: Number(this.playbackRate.value.toFixed(6)),
            sample: (this.buffer && sampleMeta.get(this.buffer)) || 'unknown',
            ctxNow,
          });
          return origStart.call(this, when, offset, duration);
        };
        (window as unknown as Record<string, unknown>).__slowAudio = {
          arm(ms?: number) {
            const wait = ms ?? cfg.delayAfterArmMs ?? 645;
            setTimeout(() => {
              armPromiseResolve?.();
              armPromiseResolve = null;
            }, wait);
          },
          rearm() {
            armPromise = new Promise<void>((res) => {
              armPromiseResolve = res;
            });
          },
          clear() {
            starts.length = 0;
          },
          read() {
            return starts.slice();
          },
        };
      }, opts);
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

    it('3a: slow initial sample decode (~645ms) preserves 300ms/200ms pair rhythm across main, mixer, solo, and selection without unused-sample blocking, late notes, or stuck failure', async () => {
      const midiBuf = makeThreePairMidi();

      // Helper: check 3 synchronized pairs with relative gaps ~300ms and ~200ms.
      const assertThreePairs = (starts: AudioStart[], gap1Sec = 0.3, gap2Sec = 0.2) => {
        expect(starts).toHaveLength(6);
        const sorted = [...starts].sort((a, b) => a.at - b.at);
        expect(Math.abs(sorted[1]!.at - sorted[0]!.at)).toBeLessThan(0.015);
        expect(Math.abs(sorted[3]!.at - sorted[2]!.at)).toBeLessThan(0.015);
        expect(Math.abs(sorted[5]!.at - sorted[4]!.at)).toBeLessThan(0.015);
        const g1 = sorted[2]!.at - sorted[0]!.at;
        const g2 = sorted[4]!.at - sorted[2]!.at;
        expect(g1).toBeGreaterThan(gap1Sec - 0.05);
        expect(g1).toBeLessThan(gap1Sec + 0.05);
        expect(g2).toBeGreaterThan(gap2Sec - 0.05);
        expect(g2).toBeLessThan(gap2Sec + 0.05);
      };

      const armDecode = (page: Page, ms = 645) =>
        page.evaluate(
          (d) => (window as unknown as { __slowAudio: { arm: (ms: number) => void } }).__slowAudio.arm(d),
          ms,
        );

      // 1) Main playback with full 645ms decode wait after click + hung unused cow_bell sample.
      const pageMain = await openSlowDecodePage({ delayAfterArmMs: 645, hangKeys: ['cow_bell'] });
      try {
        await pageMain.setInputFiles('#file', { name: 'pairs.mid', mimeType: 'audio/midi', buffer: midiBuf });
        await pageMain.waitForSelector('#advanced:enabled');
        await pageMain.click('#advanced');
        await waitSettled(pageMain, 'conveyor');
        await armDecode(pageMain, 645);
        await pageMain.click('#play');
        await pageMain.waitForTimeout(1600);
        const mainStarts = await pageMain.evaluate(() =>
          (window as unknown as { __slowAudio: { read: () => AudioStart[] } }).__slowAudio.read(),
        );
        assertThreePairs(mainStarts, 0.3, 0.2);
      } finally {
        await pageMain.close();
      }

      // 2) Mixer full preview with full 645ms decode wait after click + hung unused cow_bell.
      const pageMix = await openSlowDecodePage({ delayAfterArmMs: 645, hangKeys: ['cow_bell'] });
      try {
        await pageMix.setInputFiles('#file', { name: 'pairs.mid', mimeType: 'audio/midi', buffer: midiBuf });
        await pageMix.waitForSelector('#tracksBtn:enabled');
        await pageMix.click('#tracksBtn');
        await pageMix.waitForSelector('#mixer[open]');
        await armDecode(pageMix, 645);
        await pageMix.click('#previewMix');
        await pageMix.waitForTimeout(1500);
        const mixStarts = await pageMix.evaluate(() =>
          (window as unknown as { __slowAudio: { read: () => AudioStart[] } }).__slowAudio.read(),
        );
        assertThreePairs(mixStarts, 0.3, 0.2);
      } finally {
        await pageMix.close();
      }

      // 3) Single-track solo with full 645ms decode wait after click.
      const pageSolo = await openSlowDecodePage({ delayAfterArmMs: 645, hangKeys: ['cow_bell'] });
      try {
        await pageSolo.setInputFiles('#file', { name: 'pairs.mid', mimeType: 'audio/midi', buffer: midiBuf });
        await pageSolo.waitForSelector('#tracksBtn:enabled');
        await pageSolo.click('#tracksBtn');
        await pageSolo.waitForSelector('#mixer[open]');
        await armDecode(pageSolo, 645);
        await pageSolo.locator('#mixrow0 button').click();
        await pageSolo.waitForTimeout(1500);
        const soloStarts = await pageSolo.evaluate(() =>
          (window as unknown as { __slowAudio: { read: () => AudioStart[] } }).__slowAudio.read(),
        );
        expect(soloStarts).toHaveLength(3);
        expect(soloStarts[1]!.at - soloStarts[0]!.at).toBeCloseTo(0.3, 1);
        expect(soloStarts[2]!.at - soloStarts[1]!.at).toBeCloseTo(0.2, 1);
      } finally {
        await pageSolo.close();
      }

      // 4) Selection audition with full 645ms decode wait after click.
      const pageSel = await openSlowDecodePage({ delayAfterArmMs: 645, hangKeys: ['cow_bell'] });
      try {
        await pageSel.setInputFiles('#file', { name: 'pairs.mid', mimeType: 'audio/midi', buffer: midiBuf });
        await pageSel.waitForSelector('#advanced:enabled');
        await pageSel.click('#advanced');
        await waitSettled(pageSel, 'conveyor');
        await pageSel.keyboard.press('Control+a');
        await pageSel.waitForSelector('#batchListen:visible');
        await armDecode(pageSel, 645);
        await pageSel.click('#batchListen');
        await pageSel.waitForTimeout(1500);
        const selStarts = await pageSel.evaluate(() =>
          (window as unknown as { __slowAudio: { read: () => AudioStart[] } }).__slowAudio.read(),
        );
        assertThreePairs(selStarts, 0.3, 0.2);
      } finally {
        await pageSel.close();
      }

      // 5) Cancel while awaiting decode (stop, page switch, switch song, close mixer) -> ZERO late audio starts!
      const pageCancel = await openSlowDecodePage({ delayAfterArmMs: 645, hangKeys: ['cow_bell'] });
      try {
        await pageCancel.setInputFiles('#file', {
          name: 'pairs.mid',
          mimeType: 'audio/midi',
          buffer: midiBuf,
        });
        await pageCancel.waitForSelector('#advanced:enabled');
        await pageCancel.click('#advanced');
        await waitSettled(pageCancel, 'conveyor');
        await pageCancel.click('#play');
        await pageCancel.waitForTimeout(60);
        await pageCancel.click('#stop');
        await pageCancel.click('#play');
        await pageCancel.waitForTimeout(60);
        await pageCancel.click('#return');
        await pageCancel.click('#tracksBtn');
        await pageCancel.waitForSelector('#mixer[open]');
        await pageCancel.click('#previewMix');
        await pageCancel.waitForTimeout(60);
        await pageCancel.click('#cancelMix');
        // Release decoding now -> NONE of those cancelled requests may emit audio!
        await armDecode(pageCancel, 50);
        await pageCancel.waitForTimeout(350);
        const leaked = await pageCancel.evaluate(() =>
          (window as unknown as { __slowAudio: { read: () => AudioStart[] } }).__slowAudio.read(),
        );
        expect(leaked).toHaveLength(0);
      } finally {
        await pageCancel.close();
      }

      // 6) First decode failure shows brief toast, resets cleanly (not stuck), and retry succeeds!
      const pageFail = await openSlowDecodePage({ delayAfterArmMs: 80, failFirstKeys: ['vanilla:harp'] });
      try {
        await pageFail.setInputFiles('#file', { name: 'pairs.mid', mimeType: 'audio/midi', buffer: midiBuf });
        await pageFail.waitForSelector('#advanced:enabled');
        await pageFail.click('#advanced');
        await waitSettled(pageFail, 'conveyor');
        await armDecode(pageFail, 80);
        await pageFail.click('#play');
        await pageFail.waitForTimeout(350);
        const failedState = await pageFail.evaluate<{ playing: boolean; awaiting: boolean; toast: string }>(
          "import('./studio/session.js').then(({studio:s})=>({playing:s.playing,awaiting:s.awaitingAudio,toast:document.getElementById('notice')?.textContent||''}))",
        );
        expect(failedState.playing).toBe(false);
        expect(failedState.awaiting).toBe(false);
        expect(failedState.toast).toContain('音色加载失败');
        expect(await pageFail.isEnabled('#play')).toBe(true);
        await pageFail.evaluate(() =>
          (window as unknown as { __slowAudio: { clear: () => void } }).__slowAudio.clear(),
        );
        await pageFail.click('#play');
        await pageFail.waitForTimeout(1000);
        const retryStarts = await pageFail.evaluate(() =>
          (window as unknown as { __slowAudio: { read: () => AudioStart[] } }).__slowAudio.read(),
        );
        assertThreePairs(retryStarts, 0.3, 0.2);
      } finally {
        await pageFail.close();
      }

      // 7) Non-default 40 TPS with full 645ms decode wait preserves exact 40 TPS gaps (0.3s, 0.2s)!
      const page40 = await openSlowDecodePage({ delayAfterArmMs: 645, hangKeys: ['cow_bell'] });
      try {
        const proj40 = Buffer.from(
          stringifyProject({
            name: 'pairs-40tps.mid',
            midi: null,
            cfg: { ...defaults(), baseTps: 40 },
            bpm: 120,
            lanes: ['主线'],
            spacing: 1,
            score: [
              { uid: 0, line: 0, tick: 2, key: 'harp', n: 6 },
              { uid: 1, line: 0, tick: 2, key: 'bass', n: 6 },
              { uid: 2, line: 0, tick: 14, key: 'harp', n: 8 },
              { uid: 3, line: 0, tick: 14, key: 'bass', n: 8 },
              { uid: 4, line: 0, tick: 22, key: 'harp', n: 10 },
              { uid: 5, line: 0, tick: 22, key: 'bass', n: 10 },
            ],
          }),
        );
        await page40.setInputFiles('#file', {
          name: 'pairs-40tps.musicbox',
          mimeType: 'application/octet-stream',
          buffer: proj40,
        });
        await waitSettled(page40, 'conveyor');
        await armDecode(page40, 645);
        await page40.click('#play');
        await page40.waitForTimeout(1600);
        const tps40Starts = await page40.evaluate(() =>
          (window as unknown as { __slowAudio: { read: () => AudioStart[] } }).__slowAudio.read(),
        );
        assertThreePairs(tps40Starts, 0.3, 0.2);
      } finally {
        await page40.close();
      }
    }, 60000);

    it('4: phone rotation recovers sidebar/bottom-sheet without blank voids, and narrow landscape/short windows keep core controls directly hittable', async () => {
      const page = await openGatedPage();
      try {
        await page.setViewportSize({ width: 844, height: 390 });
        await page.setInputFiles('#file', demo);
        await page.waitForSelector('#advanced:enabled');
        await page.click('#advanced');
        await waitSettled(page, 'conveyor');

        const hitVisible = async (selector: string) =>
          page.evaluate((sel) => {
            const el = document.querySelector(sel) as HTMLElement | null;
            if (!el) return { ok: false, reason: 'missing' };
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return { ok: false, reason: 'zero-rect' };
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) {
              return {
                ok: false,
                reason: `clipped (${Math.round(r.left)},${Math.round(r.top)}..${Math.round(r.right)},${Math.round(r.bottom)} in ${vw}x${vh})`,
              };
            }
            const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2));
            const cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2));
            const hit = document.elementFromPoint(cx, cy);
            const ok = Boolean(hit && (hit === el || el.contains(hit)));
            return {
              ok,
              reason: ok ? 'ok' : `covered by ${hit?.tagName}#${hit?.id}.${hit?.className}`,
              rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height },
            };
          }, selector);

        // Case A: 844x390 hide panel -> rotate to 390x844 (same page, no reload) -> must expose #mobileAsideToggle with no blank void and re-expand cleanly!
        expect((await hitVisible('#panelToggle')).ok).toBe(true);
        await page.click('#panelToggle');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(80);
        const toggleInPortrait = await hitVisible('#mobileAsideToggle');
        expect(toggleInPortrait.ok, toggleInPortrait.reason).toBe(true);
        const canvasHeightCollapsed = await page.evaluate(
          () => document.getElementById('area')!.getBoundingClientRect().height,
        );
        expect(canvasHeightCollapsed).toBeGreaterThan(500);
        await page.click('#mobileAsideToggle');
        await page.waitForTimeout(60);
        expect((await hitVisible('#sideReport')).ok).toBe(true);
        await page.locator('#layout').scrollIntoViewIfNeeded();
        expect((await hitVisible('#layout')).ok).toBe(true);

        // Case B: 390x844 collapse bottom sheet -> rotate to 667x375 (same page, no reload) -> no blank 224px sidebar; clicking #panelToggle restores populated sidebar!
        await page.click('#mobileAsideToggle');
        await page.setViewportSize({ width: 667, height: 375 });
        await page.waitForTimeout(80);
        const panelInSmallLandscape = await hitVisible('#panelToggle');
        expect(panelInSmallLandscape.ok, panelInSmallLandscape.reason).toBe(true);
        const canvasWidthHidden = await page.evaluate(
          () => document.getElementById('area')!.getBoundingClientRect().width,
        );
        expect(canvasWidthHidden).toBeGreaterThan(640);
        await page.click('#panelToggle');
        await page.waitForTimeout(60);
        await page.locator('#layout').scrollIntoViewIfNeeded();
        const layoutVisibleInSmallLandscape = await hitVisible('#layout');
        expect(layoutVisibleInSmallLandscape.ok, layoutVisibleInSmallLandscape.reason).toBe(true);
        await page.locator('#sideReport').scrollIntoViewIfNeeded();
        const reportInSmallLandscape = await hitVisible('#sideReport');
        expect(reportInSmallLandscape.ok, reportInSmallLandscape.reason).toBe(true);

        // Repeated rotations back and forth remain recoverable.
        await page.click('#panelToggle');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(60);
        expect((await hitVisible('#mobileAsideToggle')).ok).toBe(true);
        await page.click('#mobileAsideToggle');
        await page.setViewportSize({ width: 844, height: 390 });
        await page.waitForTimeout(60);
        await page.locator('#sideReport').scrollIntoViewIfNeeded();
        expect((await hitVisible('#sideReport')).ok).toBe(true);

        // Case C: Narrow landscape 568x320 & 640x360 -> #panelToggle, #export, #play directly hittable!
        for (const vp of [
          { width: 568, height: 320 },
          { width: 640, height: 360 },
        ]) {
          await page.setViewportSize(vp);
          await page.waitForTimeout(80);
          for (const sel of ['#panelToggle', '#export', '#play']) {
            const res = await hitVisible(sel);
            expect(res.ok, `${vp.width}x${vp.height} ${sel}: ${res.reason}`).toBe(true);
          }
          await page.click('#panelToggle');
          await page.waitForTimeout(50);
          expect((await hitVisible('#panelToggle')).ok).toBe(true);
          await page.click('#panelToggle');
          await page.waitForTimeout(50);
        }

        // Case D: Short narrow window 540x360 -> #mobileAsideToggle, #export, #play hittable, NO footer overlap with timeline!
        await page.setViewportSize({ width: 540, height: 360 });
        await page.waitForTimeout(80);
        for (const sel of ['#mobileAsideToggle', '#export', '#play', '#scrub']) {
          const res = await hitVisible(sel);
          expect(res.ok, `540x360 ${sel}: ${res.reason}`).toBe(true);
        }
        await page.click('#mobileAsideToggle');
        await page.waitForTimeout(50);
        expect((await hitVisible('#mobileAsideToggle')).ok).toBe(true);
        await page.click('#mobileAsideToggle');
        await page.waitForTimeout(50);

        // Real edit & export on compact viewport (320x640) works end-to-end.
        await page.setViewportSize({ width: 320, height: 640 });
        await page.waitForTimeout(80);
        expect((await hitVisible('#mobileAsideToggle')).ok).toBe(true);
        expect((await hitVisible('#export')).ok).toBe(true);
        await page.locator('#trackList .laneItem').first().click();
        await page.click('#up');
        expect(await page.textContent('#dirty')).toBeDefined();
        const regions = await exportRegions(page);
        expect(regions.length).toBeGreaterThan(0);

        // Desktop 1366x768 layout preserved cleanly.
        await page.setViewportSize({ width: 1366, height: 768 });
        await page.waitForTimeout(80);
        expect((await hitVisible('#panelToggle')).ok).toBe(true);
        expect(await page.isVisible('#mobileAsideToggle')).toBe(false);
      } finally {
        await page.close();
      }
    }, 45000);

    it('5b-e2e: two playable notes plus an unrelated empty wire keeps normal start guidance, while unpowered child branch notes warn accurately and pending sim still locks all 3 export buttons', async () => {
      const page = await openGatedPage();
      try {
        const poweredBranch: CustomWire = {
          id: 1,
          source: { x: -1, z: 0 },
          cells: [
            { x: -1, z: 1, kind: 'wire' },
            { x: -1, z: 2, kind: 'wire' },
            { x: -1, z: 3, kind: 'wire' },
            { x: 0, z: 3, kind: 'wire' },
          ],
          lane: { line: 1, z: 3, startX: 1, baseDelayRt: 0, tailStrength: 11, name: '自绘主线 2' },
        };
        const emptyWire: CustomWire = {
          id: 5,
          cells: [
            { x: 10, z: 10, kind: 'wire' },
            { x: 11, z: 10, kind: 'wire' },
          ],
        };
        const twoPlayablePlusEmpty = Buffer.from(
          stringifyProject({
            name: 'playable-plus-empty.mid',
            midi: null,
            cfg: defaults(),
            bpm: 120,
            lanes: ['主线 1'],
            spacing: 1,
            wires: [poweredBranch, emptyWire],
            score: [
              { uid: 0, line: 0, tick: 6, key: 'bell', n: 5 },
              { uid: 1, line: 1, tick: 2, key: 'harp', n: 13 },
            ],
          }),
        );

        // Hold signal simulation briefly to confirm all 3 export entries remain locked until sim finishes.
        await page.evaluate(() =>
          (
            window as unknown as { __workerGate: { setHoldSignal: (v: boolean) => void } }
          ).__workerGate.setHoldSignal(true),
        );
        await page.setInputFiles('#file', {
          name: 'playable-plus-empty.musicbox',
          mimeType: 'application/octet-stream',
          buffer: twoPlayablePlusEmpty,
        });
        await page.waitForFunction(() =>
          Boolean(document.getElementById('title')?.textContent?.includes('playable-plus-empty')),
        );
        expect(await page.isDisabled('#export')).toBe(true);
        expect(await page.isDisabled('#quickExport')).toBe(true);
        await page.click('#sideReport');
        await page.waitForSelector('#review[open]');
        expect(await page.isDisabled('#reviewSave')).toBe(true);
        await page.click('#reviewCancel');

        // Release simulation -> both notes verify!
        await page.evaluate(() => {
          const g = (
            window as unknown as {
              __workerGate: { setHoldSignal: (v: boolean) => void; releaseSignal: () => void };
            }
          ).__workerGate;
          g.setHoldSignal(false);
          g.releaseSignal();
        });
        await waitSettled(page, 'conveyor');
        expect(await page.getAttribute('#pulseInfo', 'data-hits')).toBe('2');

        // Export -> review mentions unpowered empty wire (not affecting notes); #steps keeps gold button start!
        await page.click('#export');
        await page.waitForSelector('#review[open]');
        const reviewText = (await page.textContent('#issues')) || '';
        expect(reviewText).toContain('空红石线');
        expect(reviewText).toContain('不影响现有音符');
        const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#reviewSave')]);
        expect(parseLitematic(readFileSync((await dl.path())!)).regions.length).toBeGreaterThan(0);
        await page.waitForSelector('#steps[open]');
        expect(await page.textContent('#stepStart')).toBe('按下起点的金块按钮');
        const stepTip = (await page.textContent('#stepTip')) || '';
        expect(stepTip).toContain('按一次即可启动');
        expect(stepTip).toContain('空红石线未接电源');
        expect(stepTip).not.toContain('不会触发对应音符');
        await page.click('#stepsDone');

        // Now test unpowered child branch WITH a note -> warns accurately that notes won't trigger!
        const unpoweredChild: CustomWire = {
          id: 6,
          source: { x: 11, z: 10 },
          cells: [
            { x: 11, z: 11, kind: 'wire' },
            { x: 11, z: 12, kind: 'wire' },
            { x: 12, z: 12, kind: 'wire' },
          ],
          lane: { line: 2, z: 12, startX: 13, baseDelayRt: 0, tailStrength: 10, name: '未供电支线' },
        };
        const withUnpoweredChildNote = Buffer.from(
          stringifyProject({
            name: 'unpowered-child-note.mid',
            midi: null,
            cfg: defaults(),
            bpm: 120,
            lanes: ['主线 1'],
            spacing: 1,
            wires: [poweredBranch, emptyWire, unpoweredChild],
            score: [
              { uid: 0, line: 0, tick: 6, key: 'bell', n: 5 },
              { uid: 1, line: 1, tick: 2, key: 'harp', n: 13 },
              { uid: 2, line: 2, tick: 4, key: 'flute', n: 10 },
            ],
          }),
        );
        await page.goto(server.url);
        await page.setInputFiles('#file', {
          name: 'unpowered-child-note.musicbox',
          mimeType: 'application/octet-stream',
          buffer: withUnpoweredChildNote,
        });
        await page.waitForSelector('#pulseInfo[data-verified="false"]');
        await page.click('#export');
        await page.waitForSelector('#review[open]');
        const childReview = (await page.textContent('#issues')) || '';
        expect(childReview).toContain('带音符的自绘红石线未接电源');
        await Promise.all([page.waitForEvent('download'), page.click('#reviewSave')]);
        await page.waitForSelector('#steps[open]');
        expect(await page.textContent('#stepStart')).toBe('先补接未供电的线路');
        expect(await page.textContent('#stepTip')).toContain('不会触发对应音符');
        await page.click('#stepsDone');
      } finally {
        await page.close();
      }
    }, 45000);
  },
);

describe('Fourth-round fixes: pure unit regressions', () => {
  it('3b: sequence scheduler preserves dense 120-note chords atomically and openingSampleKeys scopes strictly to opening window', () => {
    const denseChord = [
      ...Array.from({ length: 120 }, (_, i) => ({ t: 2, key: 'harp', n: i % 25 })),
      { t: 10, key: 'bell', n: 12 },
    ];
    let clock = 1.0;
    const scheduled: Array<{ t: number; at: number }> = [];
    const sched = createSequenceScheduler(denseChord, {
      tps: 20,
      now: () => clock,
      schedule: (note, at) => scheduled.push({ t: note.t, at }),
      leadIn: 0.05,
      lookahead: 1.0,
      maxAhead: 96,
    });
    sched.feed();
    expect(scheduled).toHaveLength(120);
    expect(scheduled.every((s) => s.t === 2 && s.at === scheduled[0]!.at)).toBe(true);
    clock = scheduled[0]!.at + 0.01;
    sched.feed();
    expect(scheduled).toHaveLength(121);
    expect(scheduled[120]!.t).toBe(10);
    expect(scheduled[120]!.at - scheduled[0]!.at).toBeCloseTo(0.4, 5);

    const keys = openingSampleKeys(
      [
        { t: 2, key: 'harp' },
        { t: 8, key: 'bass' },
        { t: 12, key: 'harp' },
        { t: 200, key: 'cow_bell' },
      ],
      { tps: 20, horizonSec: 1.2, usePiano: true, hasPiano: (k) => k === 'harp' || k === 'bass' },
    );
    expect(keys).toEqual([
      { bank: 'piano', key: 'harp' },
      { bank: 'piano', key: 'bass' },
    ]);
  });

  it('5a-unit: exportGuidanceFor and summarizeWirePower distinguish isolated empty wires from unpowered notes, manual input, and unknown sim failures', () => {
    const baseModel = {
      cfg: { ...defaults(), autoWire: true, commandPlayback: false },
      button: { x: -2, y: 1, z: 0 },
      notes: [
        { uid: 0, line: 0, lane: 0, key: 'bell', n: 5, t: 6 },
        { uid: 1, line: 1, lane: 1, key: 'harp', n: 13, t: 2 },
      ],
      lanes: [
        [0, 0],
        [3, 1, undefined, undefined, 1],
      ],
      palette: [
        ['stone_button', { face: 'wall', facing: 'west' }],
        ['gold_block', {}],
        ['redstone_wire', {}],
      ],
      cells: new Int32Array([-2, 1, 0, 0, -1, 1, 0, 1, -1, 1, 1, 2, 10, 1, 10, 2, 11, 1, 10, 2]),
    };
    const poweredBranch = {
      id: 1,
      source: { x: -1, z: 0 },
      cells: [{ x: -1, z: 1, kind: 'wire' }],
      lane: { line: 1, z: 3, startX: 1, baseDelayRt: 0, tailStrength: 14, name: '支线 1' },
    };
    const isolatedEmpty = {
      id: 5,
      cells: [
        { x: 10, z: 10, kind: 'wire' },
        { x: 11, z: 10, kind: 'wire' },
      ],
    };

    const wp = summarizeWirePower(baseModel, [poweredBranch, isolatedEmpty], baseModel.notes);
    expect(wp).toMatchObject({
      hasNotes: true,
      totalWires: 2,
      poweredWires: 1,
      unpoweredWires: 1,
      unpoweredNoteWires: 0,
      unpoweredEmptyWires: 1,
      unpoweredNoteCount: 0,
    });
    expect(summarizeWirePower(baseModel, [poweredBranch, isolatedEmpty], baseModel.notes)).toEqual(wp);

    const gIsolated = exportGuidanceFor(baseModel, wp, { simDone: true, verified: true, simError: '' });
    expect(gIsolated.start).toBe('按下起点的金块按钮');
    expect(gIsolated.tip).toContain('-2, 1, 0');
    expect(gIsolated.tip).toContain('按一次即可启动');
    expect(gIsolated.tip).toContain('空红石线未接电源');
    expect(gIsolated.tip).not.toContain('不会触发对应音符');
    const rIsolated = riskMessagesFor(baseModel, '', wp);
    expect(rIsolated.some((m) => m.includes('空红石线') && m.includes('不影响现有音符'))).toBe(true);

    const unpoweredNoteWire = {
      id: 7,
      cells: [{ x: 10, z: 10, kind: 'wire' }],
      lane: { line: 2, z: 10, startX: 12, baseDelayRt: 0, tailStrength: 10, name: '断电子线' },
    };
    const notesWithUnpowered = [...baseModel.notes, { uid: 2, line: 2, lane: 2, key: 'harp', n: 10, t: 4 }];
    const wpUnpoweredNote = summarizeWirePower(
      { ...baseModel, notes: notesWithUnpowered },
      [poweredBranch, unpoweredNoteWire],
      notesWithUnpowered,
    );
    expect(wpUnpoweredNote?.unpoweredNoteWires).toBe(1);
    expect(wpUnpoweredNote?.unpoweredNoteCount).toBe(1);
    const gUnpoweredNote = exportGuidanceFor(baseModel, wpUnpoweredNote, {
      simDone: true,
      verified: false,
      simError: '信号与乐谱有差异',
    });
    expect(gUnpoweredNote.start).toBe('先补接未供电的线路');
    expect(gUnpoweredNote.tip).toContain('不会触发对应音符');

    const gSimFail = exportGuidanceFor(baseModel, wp, {
      simDone: true,
      verified: false,
      simError: '模拟中断',
    });
    expect(gSimFail.start).not.toBe('按下起点的金块按钮');
    expect(gSimFail.tip).toContain('模拟中断');
    expect(gSimFail.tip).not.toContain('不会触发对应音符');

    const manualModel = { ...baseModel, cfg: { ...baseModel.cfg, autoWire: false }, button: undefined };
    const wpManual = summarizeWirePower(manualModel, [isolatedEmpty], manualModel.notes);
    expect(wpManual?.unpoweredWires).toBe(0);
    expect(exportGuidanceFor(manualModel, wpManual).start).toBe('连接各条线路');
  });

  it('6-unit: distinguishes missing required inputs, missing outputs, stale dependencies, ignores stray assets, and guards dev smoke-ipc', () => {
    const req = createRequire(resolve('test/fourthRoundFixes.test.ts'));
    const freshMod = req('../scripts/fresh-dist.cjs') as {
      checkFreshDist: (projectRoot?: string) => void;
    };
    const manifest = req('../scripts/dist-manifest.cjs') as {
      AUDITION_COPIES?: Array<{ source: string; target: string }>;
      RUNTIME_RENDERER_ROOT_FILES: Set<string>;
      mapAssetOutput: (rel: string) => string | null;
    };
    const smokeMod = req('../scripts/smoke-ipc.cjs') as {
      resolveSmokeLaunch?: (env: Record<string, string | undefined>, projectRoot?: string) => unknown;
    };

    const tmp = mkdtempSync(join(tmpdir(), 'musicbox-r4-fresh-'));
    try {
      const older = new Date(Date.now() - 20_000);
      const newer = new Date(Date.now() - 10_000);
      const fresher = new Date(Date.now() - 1_000);
      const write = (rel: string, content: string, mtime: Date) => {
        const full = join(tmp, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
        utimesSync(full, mtime, mtime);
        return full;
      };

      const vanillaKeys = [
        'banjo',
        'basedrum',
        'bass',
        'bell',
        'bit',
        'chime',
        'cow_bell',
        'didgeridoo',
        'flute',
        'guitar',
        'harp',
        'hat',
        'iron_xylophone',
        'pling',
        'snare',
        'xylophone',
      ];
      const pianoKeys = ['bass', 'bell', 'flute', 'guitar', 'harp'];

      // Populate all required inputs (older) and built outputs (newer).
      write('src/main/index.ts', 'export const main = true;\n', older);
      write('src/main/service.ts', 'export const ok = true;\n', older);
      write('src/main/songWorker.ts', 'export const worker = true;\n', older);
      write('src/main/editor.ts', 'export const ed = true;\n', older);
      write('src/preload/index.ts', 'export const preload = true;\n', older);
      write('src/core/editor/signal.ts', 'export const sig = true;\n', older);
      write('src/core/sim/redstone.ts', 'export const sim = true;\n', older);
      for (const f of manifest.RUNTIME_RENDERER_ROOT_FILES) {
        write(`src/renderer/${f}`, `// ${f}\n`, older);
        write(`dist/src/renderer/${f}`, `// ${f}\n`, newer);
      }
      write('src/renderer/pitch.js', '// pitch\n', older);
      write('src/renderer/warningText.js', '// warn\n', older);
      write('src/renderer/studio/session.js', '// session\n', older);
      write('web/worker.ts', '// worker\n', older);
      write('web/signal.ts', '// signal\n', older);
      write('scripts/build-workers.mjs', '// build-workers\n', older);
      write('test/fixtures/redstone-overture.mid', 'MThd', older);
      write('assets/icon.png', 'png', older);
      write('assets/icon-brand.png', 'brand', older);
      write('assets/musicboxmc-piano-pack-1.20.4.zip', 'zip', older);
      for (const k of vanillaKeys) {
        write(`assets/audition/vanilla/${k}.mp3`, 'mp3', older);
        write(`dist/src/renderer/audition-vanilla/${k}.mp3`, 'mp3', newer);
      }
      for (const k of pianoKeys) {
        write(`assets/audition/piano/${k}.mp3`, 'mp3', older);
        write(`dist/src/renderer/audition-piano/${k}.mp3`, 'mp3', newer);
      }
      write('dist/src/main/index.js', 'module.exports = {};\n', newer);
      write('dist/src/main/service.js', 'module.exports = {};\n', newer);
      write('dist/src/main/songWorker.js', 'module.exports = {};\n', newer);
      write('dist/src/main/editor.js', 'module.exports = {};\n', newer);
      write('dist/src/preload/index.js', 'module.exports = {};\n', newer);
      write('dist/src/core/editor/signal.js', 'module.exports = {};\n', newer);
      write('dist/src/core/sim/redstone.js', 'module.exports = {};\n', newer);
      write('dist/src/renderer/studio/session.js', '// session\n', newer);
      write('dist/src/renderer/generator.js', '// gen\n', newer);
      write('dist/src/renderer/signal.js', '// sig\n', newer);
      write('dist/src/assets/redstone-overture.mid', 'MThd', newer);
      write('dist/src/assets/icon.png', 'png', newer);
      write('dist/src/renderer/icon.png', 'brand', newer);
      write('dist/src/assets/musicboxmc-piano-pack-1.20.4.zip', 'zip', newer);

      // Baseline fresh + unrelated stray files inside assets/ MUST be ignored!
      write('assets/notes.txt', 'stray text', fresher);
      write('assets/sub/readme.md', 'stray nested doc', fresher);
      write('assets/icon-source.png', 'excluded', fresher);
      expect(manifest.mapAssetOutput('notes.txt')).toBeNull();
      expect(manifest.mapAssetOutput('sub/readme.md')).toBeNull();
      expect(() => freshMod.checkFreshDist(tmp)).not.toThrow();

      // 1) Missing required inputs (while dist outputs remain intact!) MUST report 缺少必需构建输入.
      const requiredInputs = [
        'web/worker.ts',
        'web/signal.ts',
        'src/renderer/warningText.js',
        'assets/audition/vanilla/harp.mp3',
        'assets/audition/piano/bell.mp3',
        'test/fixtures/redstone-overture.mid',
        'assets/icon.png',
        'assets/icon-brand.png',
        'assets/musicboxmc-piano-pack-1.20.4.zip',
      ];
      for (const rel of requiredInputs) {
        const full = join(tmp, rel);
        const backup = readFileSync(full);
        rmSync(full);
        expect(() => freshMod.checkFreshDist(tmp), `missing input ${rel}`).toThrow(/缺少必需构建输入/);
        writeFileSync(full, backup);
        utimesSync(full, older, older);
      }

      // 2) Missing output vs stale output report distinct reasons.
      const genOut = join(tmp, 'dist/src/renderer/generator.js');
      const genBak = readFileSync(genOut);
      rmSync(genOut);
      expect(() => freshMod.checkFreshDist(tmp)).toThrow(/构建产物缺失/);
      writeFileSync(genOut, genBak);
      utimesSync(genOut, newer, newer);

      utimesSync(join(tmp, 'src/renderer/warningText.js'), fresher, fresher);
      expect(() => freshMod.checkFreshDist(tmp)).toThrow(/构建产物过期/);
      utimesSync(join(tmp, 'src/renderer/warningText.js'), older, older);

      // 3) Dev smoke-ipc checks fresh dist before launch; explicit MUSICBOXMC_SMOKE_EXE bypasses dev dist check!
      expect(typeof smokeMod.resolveSmokeLaunch).toBe('function');
      expect(() => smokeMod.resolveSmokeLaunch!({}, tmp)).not.toThrow();
      utimesSync(join(tmp, 'web/worker.ts'), fresher, fresher);
      expect(() => smokeMod.resolveSmokeLaunch!({}, tmp)).toThrow(/构建产物过期/);
      const fakeExe = write('packaged/MusicboxMC.exe', 'MZ', newer);
      const launchPackaged = smokeMod.resolveSmokeLaunch!({ MUSICBOXMC_SMOKE_EXE: fakeExe }, tmp);
      expect(launchPackaged).toBeTruthy();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('6b-unit: detects missing statically-imported renderer and TS source modules even when old dist outputs still exist', async () => {
    const req = createRequire(resolve('test/fourthRoundFixes.test.ts'));
    const fsMod = req('node:fs') as typeof import('node:fs');
    const freshMod = req('../scripts/fresh-dist.cjs') as {
      checkFreshDist: (projectRoot?: string) => void;
    };
    const manifest = req('../scripts/dist-manifest.cjs') as {
      AUDITION_COPIES: Array<{ source: string; target: string }>;
      STATIC_COPIES: Array<{ source: string; target: string }>;
      WORKER_BUNDLES: Array<{ entry: string; target: string }>;
      isRuntimeRendererFile: (rel: string) => boolean;
      extractModuleSpecifiers: (code: string, filePath?: string) => string[];
      validateBuildSources: (projectRoot: string) => unknown;
    };
    const copyAssetsMod = (await import('../scripts/copy-assets.mjs' as string)) as {
      copyAssets: (root?: string) => Promise<void>;
    };

    // Copy the real repository source tree into an isolated temp workspace and synthesize a matching
    // fresh dist/ inside tmp (self-contained even on a clean CI clone before `npm run build`).
    const tmp = mkdtempSync(join(tmpdir(), 'musicbox-r4-graph-'));
    try {
      const older = new Date(Date.now() - 20_000);
      const newer = new Date(Date.now() - 10_000);
      const copyTree = (srcRel: string, dstRel = srcRel) => {
        const from = resolve(srcRel);
        const to = join(tmp, dstRel);
        mkdirSync(dirname(to), { recursive: true });
        cpSync(from, to, { recursive: true });
      };
      copyTree('src');
      copyTree('web');
      copyTree('assets');
      copyTree('scripts/build-workers.mjs');
      copyTree('test/fixtures/redstone-overture.mid');

      const touchAll = (dir: string, mtime: Date) => {
        for (const entry of fsMod.readdirSync(dir, { recursive: true, withFileTypes: true })) {
          if (!entry.isFile()) continue;
          utimesSync(join(entry.parentPath, entry.name), mtime, mtime);
        }
      };
      const synthesizeDist = () => {
        const writeDist = (relTarget: string, content: string) => {
          const full = join(tmp, 'dist', relTarget);
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, content);
          utimesSync(full, newer, newer);
        };
        for (const entry of fsMod.readdirSync(join(tmp, 'src'), { recursive: true, withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const full = join(entry.parentPath, entry.name);
          const relFromSrc = full.slice(join(tmp, 'src').length + 1).replaceAll('\\', '/');
          if (relFromSrc.startsWith('renderer/')) {
            const relRenderer = relFromSrc.slice('renderer/'.length);
            if (manifest.isRuntimeRendererFile(relRenderer)) {
              writeDist(`src/renderer/${relRenderer}`, readFileSync(full, 'utf8'));
            }
          } else if (relFromSrc.endsWith('.ts') && !relFromSrc.endsWith('.d.ts')) {
            writeDist(`src/${relFromSrc.replace(/\.ts$/, '.js')}`, 'module.exports = {};\n');
          }
        }
        for (const copy of [...manifest.STATIC_COPIES, ...manifest.AUDITION_COPIES]) {
          writeDist(copy.target, 'copied');
        }
        for (const worker of manifest.WORKER_BUNDLES) {
          writeDist(worker.target, '// bundled worker\n');
        }
      };

      touchAll(join(tmp, 'src'), older);
      touchAll(join(tmp, 'web'), older);
      touchAll(join(tmp, 'assets'), older);
      utimesSync(join(tmp, 'scripts/build-workers.mjs'), older, older);
      utimesSync(join(tmp, 'test/fixtures/redstone-overture.mid'), older, older);
      synthesizeDist();

      // 1) Intact real repository copy with fresh dist MUST pass both build-source validation and checkFreshDist.
      expect(() => manifest.validateBuildSources(tmp)).not.toThrow();
      expect(() => freshMod.checkFreshDist(tmp)).not.toThrow();

      // 2) Deleting required renderer & TS modules while leaving old dist/ intact MUST fail!
      const missingCases = [
        { rel: 'src/renderer/studio/audio.js', label: 'direct renderer ES module (app.js -> audio.js)' },
        {
          rel: 'src/renderer/studio/samples.js',
          label: 'transitive renderer ES module (audio.js -> samples.js)',
        },
        { rel: 'src/main/pipeline.ts', label: 'transitive main TS module' },
        { rel: 'src/core/litematic/serialize.ts', label: 'deep core TS module' },
        { rel: 'src/preload/index.ts', label: 'top-level preload entry' },
        { rel: 'src/main/index.ts', label: 'top-level main entry' },
      ];
      for (const item of missingCases) {
        const full = join(tmp, item.rel);
        const backup = readFileSync(full);
        rmSync(full);
        expect(() => freshMod.checkFreshDist(tmp), `checkFreshDist ${item.label}`).toThrow(
          /缺少必需构建输入/,
        );
        expect(() => manifest.validateBuildSources(tmp), `validateBuildSources ${item.label}`).toThrow(
          /缺少必需构建输入/,
        );
        writeFileSync(full, backup);
        utimesSync(full, older, older);
      }

      // 3) Build-staging script (`copyAssets`) and source validator also catch missing renderer module
      //    when old dist/ exists or does not exist yet, before modifying dist/.
      const audioFull = join(tmp, 'src/renderer/studio/audio.js');
      const audioBak = readFileSync(audioFull);
      rmSync(audioFull);
      await expect(copyAssetsMod.copyAssets(tmp)).rejects.toThrow(/缺少必需构建输入.*audio\.js/);
      rmSync(join(tmp, 'dist'), { recursive: true, force: true });
      await expect(copyAssetsMod.copyAssets(tmp)).rejects.toThrow(/缺少必需构建输入.*audio\.js/);
      expect(fsMod.existsSync(join(tmp, 'dist'))).toBe(false);
      expect(() => manifest.validateBuildSources(tmp)).toThrow(/缺少必需构建输入.*audio\.js/);
      writeFileSync(audioFull, audioBak);
      utimesSync(audioFull, older, older);
      expect(() => manifest.validateBuildSources(tmp)).not.toThrow();

      // Restore dist for orphan & out-of-manifest checks.
      synthesizeDist();

      // 4) Orphan compiled/copied file left in dist/src/ whose source no longer exists MUST fail!
      const orphan = join(tmp, 'dist/src/renderer/studio/removed-orphan.js');
      writeFileSync(orphan, '// stale orphan\n');
      utimesSync(orphan, newer, newer);
      expect(() => freshMod.checkFreshDist(tmp)).toThrow(/构建产物过期/);
      rmSync(orphan);
      expect(() => freshMod.checkFreshDist(tmp)).not.toThrow();

      // 5) Renderer module importing a file outside the runtime renderer manifest MUST fail!
      const studioSample = join(tmp, 'src/renderer/studio/session.js');
      const sessionBak = readFileSync(studioSample);
      writeFileSync(studioSample, "import '../warningText.js';\n" + sessionBak.toString('utf8'));
      utimesSync(studioSample, older, older);
      expect(() => manifest.validateBuildSources(tmp)).toThrow(/不在运行时渲染清单内/);
      expect(() => freshMod.checkFreshDist(tmp)).toThrow(/不在运行时渲染清单内/);
      writeFileSync(studioSample, sessionBak);
      utimesSync(studioSample, older, older);
      expect(() => freshMod.checkFreshDist(tmp)).not.toThrow();

      // 6) TypeScript 6 AST module-specifier extractor handles dynamic import 2nd arg,
      //    no-substitution template literals, escaped paths, regex after conditionals,
      //    multiline imports, re-exports, and TS import types while ignoring comments/strings/property calls.
      const sampleJs = [
        "// import './from-line-comment.js';",
        "/* export * from './from-block-comment.js'; */",
        'const fake1 = "import x from \'./from-string.js\'";',
        'const fake2 = `import y from "./from-template.js"`;',
        'const prop = { import: 1 };',
        'const re = /[\'"`]/g;',
        'if (cond) /[\'"`]/g;',
        "import './after-if-regex.js';",
        'if (a) /\'/.test(s); else /"/.test(s);',
        "import './after-else-regex.js';",
        'while (cond) /[\'"`]/g;',
        "import './after-while-regex.js';",
        'for (; cond;) /[\'"`]/g',
        "import './after-for-asi-regex.js';",
        "import {\n  alpha,\n  beta,\n} from './real-multi.js';",
        "import './escaped\\x2dpath.js';",
        "import './dir\\u002ffile.js';",
        "import './slash\\/escaped.js';",
        "import('./dyn-with-opts.js', { with: { type: 'json' } });",
        'import(`./no-sub-template.js`);',
        'import(`./tpl\\x2dwith-opts.js`, { with: { type: "json" } });',
        'import(`./interpolated-${name}.js`, { with: { type: "json" } });',
        'require(`./req-no-sub-template.js`);',
        'require(`./req-interpolated-${name}.js`);',
        "export { alpha } from './real-reexport.js';",
        "export * as ns from './real-star.js';",
        'obj.import("./not-an-import.js");',
        'obj.require("./not-a-require.js");',
      ].join('\n');
      expect(manifest.extractModuleSpecifiers(sampleJs, 'sample.js')).toEqual([
        './after-if-regex.js',
        './after-else-regex.js',
        './after-while-regex.js',
        './after-for-asi-regex.js',
        './real-multi.js',
        './escaped-path.js',
        './dir/file.js',
        './slash/escaped.js',
        './dyn-with-opts.js',
        './no-sub-template.js',
        './tpl-with-opts.js',
        './req-no-sub-template.js',
        './real-reexport.js',
        './real-star.js',
      ]);

      const sampleTs = [
        "import type { Foo } from './ts-type-only';",
        "export type * from './ts-reexport-type';",
        "type Imported = import('./ts-import-type').Bar;",
        "import legacy = require('./ts-import-equals');",
      ].join('\n');
      expect(manifest.extractModuleSpecifiers(sampleTs, 'sample.ts')).toEqual([
        './ts-type-only',
        './ts-reexport-type',
        './ts-import-type',
        './ts-import-equals',
      ]);

      // 7) End-to-end graph check: missing targets referenced via dynamic import 2nd arg,
      //    no-substitution template literal, escaped path, or right after conditional regex MUST fail!
      const graphEdgeCases = [
        {
          label: 'dynamic import with 2nd argument',
          snippet: "void import('./missing-dyn-opts.js', { with: { type: 'module' } });\n",
          expectedMissing: /missing-dyn-opts\.js/,
        },
        {
          label: 'no-substitution template literal import',
          snippet: 'void import(`./missing-no-sub-tpl.js`);\n',
          expectedMissing: /missing-no-sub-tpl\.js/,
        },
        {
          label: 'escaped path specifier',
          snippet: "import './missing\\x2descaped.js';\n",
          expectedMissing: /missing-escaped\.js/,
        },
        {
          label: 'import following conditional regex literal',
          snippet: "if (globalThis.__flag) /['\"`]/g;\nimport './missing-after-cond-regex.js';\n",
          expectedMissing: /missing-after-cond-regex\.js/,
        },
      ];
      for (const edge of graphEdgeCases) {
        writeFileSync(studioSample, edge.snippet + sessionBak.toString('utf8'));
        utimesSync(studioSample, older, older);
        expect(() => manifest.validateBuildSources(tmp), `validateBuildSources ${edge.label}`).toThrow(
          /缺少必需构建输入/,
        );
        expect(() => freshMod.checkFreshDist(tmp), `checkFreshDist ${edge.label}`).toThrow(
          edge.expectedMissing,
        );
      }
      // Valid existing targets referenced through all four forms MUST pass!
      const validEdgeSnippet = [
        'if (globalThis.__flag) /[\'"`]/g;',
        "import './palette\\x2ejs';",
        "void import('./audio.js', { with: { type: 'module' } });",
        'void import(`./samples.js`);',
      ].join('\n');
      writeFileSync(studioSample, validEdgeSnippet + '\n' + sessionBak.toString('utf8'));
      utimesSync(studioSample, older, older);
      expect(() => manifest.validateBuildSources(tmp)).not.toThrow();
      expect(() => freshMod.checkFreshDist(tmp)).not.toThrow();
      writeFileSync(studioSample, sessionBak);
      utimesSync(studioSample, older, older);
      expect(() => freshMod.checkFreshDist(tmp)).not.toThrow();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 15000);

  it('7-unit: ordinary Vitest repeater export tests pass without Java in PATH while verify:litematic explicitly fails without JDK', () => {
    const nodeOnlyPath = dirname(process.execPath);
    const envNoJava: Record<string, string | undefined> = {
      ...process.env,
      PATH: nodeOnlyPath,
      Path: nodeOnlyPath,
    };

    const unitRun = spawnSync(
      process.execPath,
      [resolve('node_modules/vitest/vitest.mjs'), 'run', 'test/thirdRoundFixes.test.ts', '-t', '5-unit'],
      { env: envNoJava, encoding: 'utf8', timeout: 30000 },
    );
    expect(unitRun.status, unitRun.stdout + '\n' + unitRun.stderr).toBe(0);

    const javaRun = spawnSync(
      process.execPath,
      [resolve('node_modules/tsx/dist/cli.mjs'), resolve('scripts/verify-litematic-java.ts')],
      { env: envNoJava, encoding: 'utf8', timeout: 30000 },
    );
    expect(javaRun.status).toBe(2);
    expect(javaRun.stderr).toContain('Java is required');
  }, 45000);
});
