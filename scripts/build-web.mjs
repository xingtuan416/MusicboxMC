import { bundle, buildWorkers } from './build-workers.mjs';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { create } from 'tar';

import { inspectPack, readZipEntries } from './check-piano-pack.mjs';

const read = (path) => readFileSync(path, 'utf8');
const pack = readFileSync('assets/musicboxmc-piano-pack-1.20.4.zip');
const entries = readZipEntries(pack);
const report = inspectPack(entries);
if (!report.complete) throw new Error('Invalid piano pack');

const [[worker, signal], app] = await Promise.all([buildWorkers(), bundle('src/renderer/app.js')]);
// Include only the browser build inputs. No deploy scripts, personal MIDI files or local settings.
mkdirSync('out', { recursive: true });
const sources = [
  'LICENSE',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'scripts/build-web.mjs',
  'scripts/check-piano-pack.mjs',
  'scripts/build-workers.mjs',
  'assets/musicboxmc-piano-pack-1.20.4.zip',
  'test/fixtures/redstone-overture.mid',
  'web/worker.ts',
  'web/signal.ts',
  'src/renderer/app.js',
  'src/renderer/devmode.js',
  'src/renderer/index.html',
  'src/renderer/styles.css',
  ...globSync('src/renderer/studio/*.js').sort(),
  ...globSync('src/core/**/*.ts').sort(),
  ...['editor', 'messages', 'options', 'pipeline', 'preview', 'smartSelection', 'summary', 'types'].map(
    (f) => 'src/main/' + f + '.ts',
  ),
  ...['instruments', 'pitch', 'warningText'].map((f) => 'src/renderer/' + f + '.js'),
];
const archive = 'out/MusicboxMC-web-source.tar.gz';
await create({ file: archive, portable: true, noMtime: true, gzip: true }, sources);
const data = {
  version: JSON.parse(read('package.json')).version,
  signal: Buffer.from(signal).toString('base64'),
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
const policy =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; worker-src blob:; connect-src data:; base-uri 'none'; form-action 'none'";
const html = read('src/renderer/index.html')
  .replace(
    /<link rel="icon"[^>]*>/,
    () => '<meta http-equiv="Content-Security-Policy" content="' + policy + '">',
  )
  .replace(/<link rel="stylesheet"[^>]*>/, () => '<style>' + read('src/renderer/styles.css') + '</style>')
  .replace(/<img class="brand-icon"[^>]*>/, '')
  .replace(
    '<!-- STUDIO_ASSETS -->',
    () =>
      '<script type="application/json" id="studio-data">' +
      JSON.stringify(data).replaceAll('<', '\\u003c') +
      '</script>',
  )
  .replace(
    /<script type="module" src="\.\/app\.js"><\/script>/,
    () => '<script>' + app.replace(/<\/script/gi, '<\\/script') + '</script>',
  );
if (
  !html.includes('id="studio-data"') ||
  html.includes('src="./app.js"') ||
  !html.includes('<style>') ||
  !html.includes(policy) ||
  !html.includes('<script>')
)
  throw new Error('Incomplete web bundle');
mkdirSync('out/web', { recursive: true });
writeFileSync('out/web/index.html', html);
console.log('out/web/index.html', Buffer.byteLength(html), 'bytes');
