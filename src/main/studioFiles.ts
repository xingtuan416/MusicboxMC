import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { sourceRevision } from './sourceRevision';
import { resolveOutput, writeSelectedOutput } from './outputPaths';

/** Keep paths and revisions in the main process. A stale job can never rebind the active input. */
export class StudioFiles {
  private readonly sources = new Map<string, { path: string; revision: string }>();

  register(path: string): string {
    if (!/\.midi?$/i.test(path)) throw new Error('请选择 MIDI 乐谱。');
    const token = randomUUID();
    this.sources.set(token, { path, revision: sourceRevision(path) });
    if (this.sources.size > 128) this.sources.delete(this.sources.keys().next().value!);
    return token;
  }

  verify(token: unknown): void {
    const source = typeof token === 'string' ? this.sources.get(token) : undefined;
    if (!source) throw new Error('乐谱已过期，请重新导入。');
    sourceRevision(source.path, source.revision);
  }

  /** Only publish the schematic the user confirmed in the native Save As dialog. */
  save(token: unknown, grant: unknown, data: unknown): string {
    const output = resolveOutput(grant);
    if (!output || extname(output.path).toLowerCase() !== '.litematic') {
      throw new Error('请重新选择 .litematic 保存位置。');
    }
    if (
      !(data instanceof Uint8Array) ||
      data.length < 18 ||
      data[0] !== 31 ||
      data[1] !== 139 ||
      data[2] !== 8
    ) {
      throw new Error('投影数据不完整，请重新生成。');
    }
    // Only a score created in an empty workspace has no external source.
    if (token !== null) this.verify(token);
    writeSelectedOutput(output, data);
    return output.path;
  }
}
