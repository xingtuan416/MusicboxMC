import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INSTRUMENT_ORDER } from '../src/core/palette/instruments';
import { INSTRUMENT_KEYS, loadSamples, PIANO_KEYS } from '../src/renderer/studio/samples.js';

describe('offline audition', () => {
  it('ships MP3s for all original and piano slots without a game installation', async () => {
    const { readAuditionAssets } = await import('../scripts/audition-assets.mjs');
    const { vanilla, piano, files } = readAuditionAssets();
    expect(INSTRUMENT_KEYS).toEqual(INSTRUMENT_ORDER);
    expect(Object.keys(vanilla).sort()).toEqual([...INSTRUMENT_ORDER].sort());
    expect(Object.keys(piano).sort()).toEqual([...PIANO_KEYS].sort());
    expect(files).toHaveLength(21);
    for (const file of files) {
      expect(file).toMatch(/^assets\/audition\/(vanilla|piano)\/[a-z_]+\.mp3$/);
      expect(readFileSync(file).readUInt16BE() & 0xfffe).toBe(0xfffa);
    }
  });

  it('shares an unfinished decode, retries failures and reuses the decoded buffer', async () => {
    const sample = { duration: 1 };
    let attempts = 0;
    const decoder = {
      async decodeAudioData(bytes: ArrayBuffer) {
        if (new Uint8Array(bytes)[0] === 1 && ++attempts === 1) throw new Error('first decode');
        return sample;
      },
    };
    const embedded = { vanilla: { harp: 1 }, piano: {} };
    const { vanilla } = loadSamples(decoder, embedded, (value: number) => Uint8Array.of(value));
    const first = vanilla.get('harp');
    expect(vanilla.get('harp')).toBe(first);
    expect(await first).toBeNull();
    expect(await vanilla.get('harp')).toBe(sample);
    expect(vanilla.get('harp')).toBe(sample);
    expect(vanilla.get('../app')).toBeNull();
    expect(attempts).toBe(2);
  });
});

async function loadBundledPack() {
  const { inspectPack, readZipEntries } = await import('../scripts/check-piano-pack.mjs');
  const entries = readZipEntries(readFileSync('assets/musicboxmc-piano-pack-1.20.4.zip'));
  return { inspectPack, entries };
}

describe('bundled piano pack', () => {
  it('replaces only the five piano slots and rejects extra note-block events', async () => {
    const { inspectPack, entries } = await loadBundledPack();
    const result = inspectPack(entries);
    expect(result.complete).toBe(true);
    expect(result.unexpectedNoteBlockEvents).toEqual([]);
    const path = 'assets/minecraft/sounds.json';
    const sounds = JSON.parse(entries.get(path).toString('utf8'));
    sounds['block.note_block.bit'] = sounds['block.note_block.harp'];
    entries.set(path, Buffer.from(JSON.stringify(sounds)));
    expect(inspectPack(entries)).toMatchObject({
      complete: false,
      unexpectedNoteBlockEvents: ['block.note_block.bit'],
    });
  });

  it('fails when the pack format does not match the target', async () => {
    const { inspectPack, entries } = await loadBundledPack();
    entries.set('pack.mcmeta', Buffer.from(JSON.stringify({ pack: { pack_format: 1 } })));
    expect(inspectPack(entries)).toMatchObject({
      complete: false,
      versionCompatibleWithProject: false,
    });
  });
});
