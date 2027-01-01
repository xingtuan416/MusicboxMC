// The desktop serves ES modules and two fixed workers over app://. The web
// build replaces only the assets with a local, self-contained payload.
import { wrapApi } from '../devmode.js';
export const desktop = window.musicbox ? wrapApi(window.musicbox) : undefined;
export const payload = JSON.parse(document.getElementById('studio-data')?.textContent || '{}');
const revisions = new WeakMap();
const demoName = '红石序曲.mid';
export const demo = new File([], demoName);

export const PACK_FILENAME = 'musicboxmc-piano-pack-1.20.4.zip';
export const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const assetUrl = (bytes, type) => URL.createObjectURL(new Blob([bytes], { type }));
let cachedWorkerUrl = null;
let cachedSimUrl = null;

function getWorkerUrl() {
  if (!cachedWorkerUrl) {
    cachedWorkerUrl = payload.worker ? assetUrl(decode(payload.worker), 'text/javascript') : './generator.js';
  }
  return cachedWorkerUrl;
}

export function getSimUrl() {
  if (!cachedSimUrl) {
    cachedSimUrl = payload.signal ? assetUrl(decode(payload.signal), 'text/javascript') : './signal.js';
  }
  return cachedSimUrl;
}

async function snapshot(file) {
  if (file === demo) {
    if (desktop) {
      const { bytes, token } = await desktop.demoScore();
      return { file: new File([bytes], demoName), token };
    }
    const bytes = payload.demo
      ? decode(payload.demo)
      : await (await fetch('./redstone-overture.mid')).arrayBuffer();
    return { file: new File([bytes], demoName) };
  }
  if (file.size > 50 * 1024 * 1024) throw new Error('MIDI 文件大小超过 50 MiB，请分段后再导入。');
  const token = await desktop?.bindSource(file);
  // A File object can become unreadable if the user changes it on disk. Keep
  // the initial bytes for re-analysis; never reopen a newer file by path.
  const bytes = await file.arrayBuffer();
  if (desktop) await desktop.checkSource(token);
  return { file: new File([bytes], file.name, { lastModified: file.lastModified }), token, original: file };
}

async function verifySource(current) {
  if (desktop && current.token) await desktop.checkSource(current.token);
  else if (current.original) {
    try {
      await current.original.slice(0, 1).arrayBuffer();
    } catch (error) {
      throw new Error('MIDI 文件已变化，请重新导入。', { cause: error });
    }
  }
}

async function source(file) {
  if (!revisions.has(file)) revisions.set(file, snapshot(file));
  try {
    const current = await revisions.get(file);
    await verifySource(current);
    return current;
  } catch (error) {
    if (file === demo) revisions.delete(file);
    if (['NotReadableError', 'NotFoundError'].includes(error.name))
      throw new Error('MIDI 文件已变化，请重新导入。', { cause: error });
    throw error;
  }
}

export function readable(error) {
  return String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

export function projectSource(name, encoded) {
  const bytes = encoded ? decode(encoded) : new Uint8Array();
  if (bytes.length > 50 * 1024 * 1024) throw new Error('工程中的 MIDI 超过 50 MiB。');
  const file = new File([bytes], name);
  // The source lives inside the project and cannot change on disk.
  revisions.set(file, Promise.resolve({ file, token: null }));
  return file;
}

async function cachedSource(file) {
  if (!revisions.has(file)) return source(file);
  return revisions.get(file);
}

export async function readMidiBytes(file) {
  // Use the initial in-memory MIDI snapshot so .musicbox project rescue works even
  // if the original MIDI file on disk was moved, deleted, or modified after import.
  const current = await cachedSource(file);
  const bytes = await current.file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes]));
  });
}

export class GenerationJob {
  #worker = new Worker(getWorkerUrl());
  #closed = false;
  #source;
  constructor() {
    this.#worker.onerror = this.#worker.onmessageerror = (e) => {
      if (!this.#closed) this.onerror?.(e);
    };
    this.#worker.onmessage = async (event) => {
      if (this.#closed) return;
      if (this.#source && !event.data.error) {
        try {
          await verifySource(this.#source);
        } catch (e) {
          return this.#fail(e);
        }
      }
      if (!this.#closed) this.onmessage?.(event);
    };
  }
  #fail(error) {
    if (!this.#closed) this.onmessage?.({ data: { error: readable(error) } });
  }
  async postMessage(data) {
    try {
      if (!data.previewOnly && data.file && (!data.score || data.file === demo || data.file.size)) {
        this.#source = await source(data.file);
        data = { ...data, file: this.#source.file };
      }
      if (this.#closed) return;
      this.#worker.postMessage(data);
    } catch (e) {
      this.#fail(e);
    }
  }
  async verify() {
    if (this.#source) await verifySource(this.#source);
  }
  terminate() {
    this.#closed = true;
    this.#worker.terminate();
  }
}

let latestUrl;
export function revokeDownload() {
  if (latestUrl) URL.revokeObjectURL(latestUrl);
  latestUrl = null;
}

export async function saveFile(file, sketch, blob, name) {
  if (desktop) {
    const token = sketch ? null : (await source(file)).token;
    const target = await desktop.chooseOutput(name);
    if (!target) return null;
    const path = await desktop.saveCircuit(token, target.token, new Uint8Array(await blob.arrayBuffer()));
    return { name: path.split(/[\\/]/).pop(), path };
  }
  downloadBlob(blob, name);
  return { name };
}

export function downloadBlob(blob, name) {
  revokeDownload();
  const a = document.createElement('a');
  latestUrl = a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  const url = latestUrl;
  setTimeout(() => {
    if (latestUrl === url) revokeDownload();
  }, 20000);
}
