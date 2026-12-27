import { studio } from './session.js';

// Only the two sides of the most recent structural command can be swapped.
// Keep one warm circuit for short undo/redo bursts, never a worker per history row.
let recent = null;
let expires;
const cacheLimit = 450000;
export function discardRecent() {
  clearTimeout(expires);
  recent?.worker.terminate();
  recent = null;
}

export function takeRecent(op, direction) {
  if (recent?.op !== op || recent.direction !== direction || recent.file !== studio.file) return null;
  const result = recent;
  clearTimeout(expires);
  recent = null;
  return result;
}

export function rememberCircuit(op, direction) {
  discardRecent();
  if (!studio.worker || !studio.events.length || studio.model.total > cacheLimit) {
    studio.worker?.terminate();
    return;
  }
  recent = {
    file: studio.file,
    op,
    direction: 3 - direction,
    worker: studio.worker,
    model: studio.model,
    columns: studio.columns,
    groups: studio.groups,
    trail: studio.trail,
    journey: studio.journey,
    log: studio.verified ? studio.log : null,
    penRows: studio.penRows,
    repeaterEdits: new Map(studio.repeaterEdits),
    customWires: [...(studio.customWires || [])],
  };
  expires = setTimeout(discardRecent, 60000);
}
