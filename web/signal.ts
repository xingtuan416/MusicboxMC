import { runSignals, type SignalInput } from '../src/core/editor/signal';

self.onmessage = ({ data }: MessageEvent<SignalInput>) => {
  try {
    const hits = runSignals(data, (tick, pack) =>
      self.postMessage({ tick, pack }, { transfer: [pack.buffer] }),
    );
    self.postMessage({ done: true, tick: data.end, hits });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
