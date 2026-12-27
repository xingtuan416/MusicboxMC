import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { StudioFiles } from '../src/main/studioFiles';
import { grantOutput } from '../src/main/outputPaths';

describe('desktop editor file revisions', () => {
  let dir: string, midi: string, dest: string, files: StudioFiles;
  const bytes = gzipSync('schematic payload');
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'musicbox-studio-'));
    files = new StudioFiles();
    midi = join(dir, '音符.mid');
    dest = join(dir, '作品.litematic');
    writeFileSync(midi, 'MThd');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it('never publishes from an older selection after an edit or a replacement', () => {
    const original = files.register(midi);
    const target = grantOutput(dest);
    writeFileSync(midi, 'Other');
    const current = files.register(midi);
    expect(() => files.verify(original)).toThrow(/已变化/);
    expect(() => files.save(original, target.token, bytes)).toThrow(/已变化/);
    expect(existsSync(dest)).toBe(false);
    expect(files.save(current, target.token, bytes)).toBe(dest);
    expect(readFileSync(dest)).toEqual(bytes);
    expect(() => files.save(current, target.token, bytes)).toThrow(/保存位置/);
    unlinkSync(midi);
    expect(() => files.verify(current)).toThrow(/已变化/);
  });
  it('keeps two concurrent import tokens independent', () => {
    const first = files.register(midi);
    const second = files.register(midi);
    files.verify(first);
    files.verify(second);
    expect(() => files.register(dest)).toThrow(/MIDI/);
    expect(() => files.verify(null)).toThrow(/已过期/);
    expect(() => files.verify(midi)).toThrow(/已过期/);
  });
  it('does not overwrite a newly replaced target even for a new blank score', () => {
    writeFileSync(dest, 'existing');
    const { token } = grantOutput(dest);
    writeFileSync(dest, 'updated externally');
    expect(() => files.save(null, token, bytes)).toThrow(/已变化/);
    expect(readFileSync(dest, 'utf8')).toBe('updated externally');
    const next = grantOutput(dest);
    files.save(null, next.token, bytes);
    expect(readFileSync(dest)).toEqual(bytes);
  });
  it('allows neither arbitrary paths nor a spoofed extension nor uncompressed bytes', () => {
    const { token } = grantOutput(dest);
    const wrong = grantOutput(join(dir, 'other.txt'));
    expect(() => files.save(null, wrong.token, bytes)).toThrow(/保存位置/);
    expect(() => files.save(null, dest, bytes)).toThrow(/保存位置/);
    expect(() => files.save(undefined, token, bytes)).toThrow(/已过期/);
    for (const bad of [null, {}, [1, 2, 3], new Uint8Array(45), bytes.slice(0, 6)]) {
      expect(() => files.save(null, token, bad)).toThrow(/不完整/);
    }
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(wrong.path)).toBe(false);
  });
});
