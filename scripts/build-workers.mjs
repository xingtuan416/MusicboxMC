import { build } from 'vite';
import { resolve } from 'node:path';

export async function bundle(entry) {
  const output = await build({
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    build: {
      target: 'es2022',
      write: false,
      lib: { entry: resolve(entry), formats: ['iife'], name: 'MusicboxWeb' },
    },
  });
  const files = [output].flat().flatMap((part) => part.output);
  if (files.length !== 1 || files[0].type !== 'chunk' || files[0].imports.length) {
    throw new Error('Expected a self-contained script: ' + entry);
  }
  return files[0].code;
}

export async function buildWorkers() {
  return Promise.all([bundle('web/worker.ts'), bundle('web/signal.ts')]);
}
