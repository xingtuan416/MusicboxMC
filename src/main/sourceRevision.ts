import { statSync } from 'node:fs';

export const MAX_MIDI_BYTES = 50 * 1024 * 1024;

export function sourceRevision(path: string, expected?: string): string {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) throw new Error(expected ? 'MIDI 文件已变化，可先保存工程再重新导入。' : 'MIDI 文件不存在。');
  if (!stat.isFile()) throw new Error('请选择 MIDI 文件，当前路径是文件夹或其它类型。');
  if (stat.size > MAX_MIDI_BYTES) throw new Error('MIDI 文件大小超过 50 MiB，请分段后再导入。');
  const { dev, ino, size, mtimeNs, ctimeNs } = stat;
  const revision = [dev, ino, size, mtimeNs, ctimeNs].join(':');
  if (expected !== undefined && revision !== expected) {
    throw new Error('MIDI 文件已变化，可先保存工程再重新导入。');
  }
  return revision;
}
