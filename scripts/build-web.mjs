import { build } from 'vite';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { create } from 'tar';
import { resolve } from 'node:path';
import { inspectPack, readZipEntries } from './check-piano-pack.mjs';

const read = (path) => readFileSync(path, 'utf8');
const pack = readFileSync('assets/musicboxmc-piano-pack-1.20.4.zip');
const entries = readZipEntries(pack);
const report = inspectPack(entries);
if (!report.complete) throw new Error('Invalid piano pack');

async function bundle(entry) {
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

const [worker, app] = await Promise.all([bundle('web/worker.ts'), bundle('web/app.js')]);
// Include only the browser build inputs. No deploy scripts, personal MIDI files or local settings.
mkdirSync('out', { recursive: true });
const sources = [
  'LICENSE',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'scripts/build-web.mjs',
  'scripts/check-piano-pack.mjs',
  'assets/musicboxmc-piano-pack-1.20.4.zip',
  'test/fixtures/redstone-overture.mid',
  'web/worker.ts',
  'web/app.js',
  'web/index.html',
  'web/style.css',
  ...globSync('src/core/**/*.ts').sort(),
  ...['messages', 'options', 'pipeline', 'preview', 'smartSelection', 'summary', 'types'].map(
    (f) => 'src/main/' + f + '.ts',
  ),
  ...['audition', 'instruments', 'pitch', 'state', 'warningText'].map((f) => 'src/renderer/' + f + '.js'),
];
const archive = 'out/MusicboxMC-web-source.tar.gz';
await create({ file: archive, portable: true, noMtime: true, gzip: true }, sources);
const data = {
  source: readFileSync(archive).toString('base64'),
  worker: Buffer.from(worker).toString('base64'),
  demo: readFileSync('test/fixtures/redstone-overture.mid').toString('base64'),
  pack: pack.toString('base64'),
  piano: Object.fromEntries(
    Object.entries(report.mappings).map(([event, { actual }]) => [
      event.split('.').at(-1),
      'data:audio/ogg;base64,' + entries.get('assets/minecraft/sounds/' + actual + '.ogg').toString('base64'),
    ]),
  ),
};
const notices = ['@tonejs/midi/LICENSE.md', 'midi-file/LICENSE.md', 'array-flatten/LICENSE']
  .map((file) => file.split('/LICENSE')[0] + '\n' + read('node_modules/' + file))
  .join('\n\n');
data.notices = Buffer.from(notices).toString('base64');
const html = read('web/index.html')
  .replace('/* STYLES */', () => read('web/style.css'))
  .replace('<!-- ASSETS -->', () => JSON.stringify(data))
  .replace('/* SCRIPT */', () => app.replace(/<\/script/gi, '<\\/script'));
mkdirSync('out/web', { recursive: true });
writeFileSync('out/web/index.html', html);
console.log('out/web/index.html', Buffer.byteLength(html), 'bytes');
