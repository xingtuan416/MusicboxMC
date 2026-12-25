import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseMidi } from '../src/core/midi/parse';
import { parseLitematic } from '../src/core/litematic/build';
import { generate } from '../src/main/generate';
import { prepareSong } from '../src/main/pipeline';

const file = 'test/fixtures/redstone-overture.mid';
const source = () => parseMidi(new Uint8Array(readFileSync(file)));

describe('browser and desktop generation', () => {
  it('uses the same projected cells and audition with browser compression', async () => {
    const options = { smartSelection: true, laneSharing: true, laneRide: true, annotateLanes: false };
    const desktop = generate(file, options);
    const web = prepareSong(source(), file, basename(file), options);
    expect(web.result.startWiring?.outputs).toHaveLength(1);
    expect(web.result.startWiring).toEqual(desktop.result.startWiring);
    expect(web.result.audition?.notes).toHaveLength(95);
    expect(web.result.audition).toEqual(desktop.result.audition);
    const stream = new Blob([web.encode!()]).stream().pipeThrough(new CompressionStream('gzip'));
    const bytes = Buffer.from(await new Response(stream).arrayBuffer());
    expect(parseLitematic(bytes).regions).toEqual(parseLitematic(desktop.buffer!).regions);
  });
  it('leaves the command player independent of redstone wiring', () => {
    for (const autoWire of [true, false]) {
      const { result } = generate(file, { commandPlayback: true, autoWire });
      expect(result.success).toBe(true);
      expect(result.startWiring).toBeUndefined();
      expect(result.startInputs).toBeUndefined();
      expect(result.commandPlayback).toBeDefined();
    }
  });
  it.each([true, false])(
    'retains a manual instrument choice with auto routing (commands %s)',
    (commandPlayback) => {
      const options = {
        smartSelection: true,
        commandPlayback,
        instrumentMode: 'native' as const,
        autoInstrument: false,
      };
      const manual = prepareSong(source(), file, basename(file), options);
      const auto = prepareSong(source(), file, basename(file), { ...options, autoInstrument: true });
      expect(manual.result.success).toBe(true);
      expect(manual.result.trackInstruments.map((t) => t.effective)).not.toContain('piano');
      expect(auto.result.trackInstruments.map((t) => t.effective)).toContain('piano');
    },
  );
});
