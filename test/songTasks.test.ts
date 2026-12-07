import { setImmediate } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SongTasks, type SongReply } from '../src/main/songTasks';

vi.mock('node:worker_threads', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    Worker: vi.fn(
      class extends EventEmitter {
        postMessage = vi.fn();
        unref = vi.fn();
        terminate = vi.fn(async () => 0);
      },
    ),
  };
});

const workers = vi.mocked(Worker);

function reply(worker: Worker, message: SongReply): void {
  worker.emit('message', message);
}

describe('song task supersession', () => {
  let tasks: SongTasks;

  beforeEach(() => {
    workers.mockClear();
    tasks = new SongTasks();
  });

  afterEach(() => {
    tasks.close();
    vi.restoreAllMocks();
  });

  it.each([
    ['plan', 'analyze'],
    ['measure', 'analyze'],
    ['measure', 'plan'],
  ] as const)('replaces an active %s when %s arrives', async (oldKind, newKind) => {
    const stale = tasks.run(oldKind, 'old.mid').catch((error: unknown) => error);
    const activeWorker = workers.mock.instances[0]!;
    const next = tasks.run(newKind, 'new.mid').catch((error: unknown) => error);

    expect(activeWorker.terminate).toHaveBeenCalledOnce();
    expect(await stale).toEqual(new Error('已使用较新的请求。'));
    await setImmediate();
    const nextWorker = workers.mock.instances[1]!;
    expect(nextWorker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: newKind, path: 'new.mid' }),
    );
    reply(nextWorker, { error: 'new request ran' });
    expect(await next).toEqual(new Error('new request ran'));
  });

  it('drops queued plan and measure requests while keeping active foreground work', async () => {
    const check = tasks.run('check', 'old.mid').catch((error: unknown) => error);
    const worker = workers.mock.instances[0]!;
    const plan = tasks.run('plan', 'old.mid').catch((error: unknown) => error);
    const measure = tasks.run('measure', 'old.mid').catch((error: unknown) => error);
    const analyze = tasks.run('analyze', 'new.mid').catch((error: unknown) => error);

    expect(worker.terminate).not.toHaveBeenCalled();
    reply(worker, { error: 'check completed' });
    expect(await check).toEqual(new Error('check completed'));
    expect(vi.mocked(worker.postMessage).mock.calls.map(([request]) => request.kind)).toEqual([
      'check',
      'analyze',
    ]);
    expect(await Promise.all([plan, measure])).toEqual([
      new Error('已使用较新的请求。'),
      new Error('已使用较新的请求。'),
    ]);
    reply(worker, { error: 'analysis completed' });
    expect(await analyze).toEqual(new Error('analysis completed'));
  });

  it('does not hold the process open with the background task timeout', () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    void tasks.run('measure', 'song.mid').catch(() => {});
    expect(timer.mock.results[0]?.value.hasRef()).toBe(false);
  });
});
