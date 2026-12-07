import { cpSync, mkdirSync, existsSync, lstatSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * tsc only compiles .ts, so the renderer's .html/.css/.js, the icon and the bundled
 * resource pack all have to be copied into dist by hand.
 *
 * The destinations must match how src/main/index.ts derives its paths:
 *   dist/src/main/index.js → __dirname/../renderer = dist/src/renderer
 *   dist/src/main/index.js → __dirname/../assets   = dist/src/assets
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, 'dist');

function filesUnder(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name));
}

const expected = new Set(['src/renderer/icon.png']);
const add = (file) => expected.add(file.replaceAll('\\', '/'));
for (const file of filesUnder(join(root, 'src', 'renderer'))) add(relative(root, file));
for (const file of filesUnder(join(root, 'assets'))) add(join('src', relative(root, file)));
for (const directory of ['src', 'scripts']) {
  for (const file of filesUnder(join(root, directory))) {
    if (!file.endsWith('.ts') || file.endsWith('.d.ts')) continue;
    const output = relative(root, file).replace(/\.ts$/, '.js');
    add(output);
    add(output + '.map');
  }
}

if (
  lstatSync(dist, { throwIfNoEntry: false })?.isSymbolicLink() ||
  (existsSync(dist) && realpathSync(dist) !== join(realpathSync(root), 'dist'))
) {
  throw new Error('[copy-assets] dist must be inside the project directory');
}
for (const file of filesUnder(dist)) {
  if (!expected.has(relative(dist, file).replaceAll('\\', '/'))) rmSync(file);
}

function copyIntoDist(from, to, label) {
  if (!existsSync(from)) {
    console.error(`[copy-assets] missing source: ${from}`);
    process.exitCode = 1;
    return;
  }
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true });
  console.log(`[copy-assets] ${label}: ${from} → ${to}`);
}

copyIntoDist(join(root, 'src', 'renderer'), join(root, 'dist', 'src', 'renderer'), 'renderer');

// Bundle the icon and resource pack for the main process.
copyIntoDist(join(root, 'assets'), join(root, 'dist', 'src', 'assets'), 'assets');

// The renderer's app:// root is isolated, so it needs its own copy of the icon.
copyIntoDist(
  join(root, 'assets', 'icon.png'),
  join(root, 'dist', 'src', 'renderer', 'icon.png'),
  'renderer icon',
);
