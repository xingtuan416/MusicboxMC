import {
  cpSync,
  mkdirSync,
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from './build-workers.mjs';
import { readAuditionAssets } from './audition-assets.mjs';
import distManifest from './dist-manifest.cjs';

const {
  AUDITION_COPIES,
  STATIC_COPIES,
  WORKER_BUNDLES,
  isRuntimeRendererFile,
  mapAssetOutput,
  validateBuildSources,
} = distManifest;

/**
 * tsc only compiles .ts, so the renderer's .html/.css/.js, the icon, the bundled
 * resource pack, the demo MIDI, audition MP3s, and worker bundles are staged via
 * the shared manifest in `scripts/dist-manifest.cjs`.
 *
 * The destinations must match how src/main/index.ts derives its paths:
 *   dist/src/main/index.js → __dirname/../renderer = dist/src/renderer
 *   dist/src/main/index.js → __dirname/../assets   = dist/src/assets
 */
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function filesUnder(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name));
}

function copyIntoDist(from, to, label) {
  if (!existsSync(from)) {
    throw new Error(`[copy-assets] missing source: ${from}`);
  }
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true });
  console.log(`[copy-assets] ${label}: ${from} → ${to}`);
}

export async function copyAssets(root = repoRoot) {
  const dist = join(root, 'dist');

  // Verify all required renderer ES modules, TS entry graphs, and static assets exist before staging.
  validateBuildSources(root);

  const rendererRoot = join(root, 'src', 'renderer');
  const rendererFiles = filesUnder(rendererRoot)
    .map((file) => relative(rendererRoot, file).replaceAll('\\', '/'))
    .filter(isRuntimeRendererFile);

  const expected = new Set();
  const add = (file) => expected.add(file.replaceAll('\\', '/'));

  // Validate bundled piano pack & all 21 MP3 audition samples (size + SHA-1) before staging.
  const { vanilla, piano } = readAuditionAssets();
  const auditionSamples = Object.entries({ vanilla, piano }).flatMap(([bank, samples]) =>
    Object.entries(samples).map(([key, bytes]) => {
      const target = mapAssetOutput(`audition/${bank}/${key}.mp3`);
      if (!target) throw new Error(`[copy-assets] unexpected excluded sample: ${bank}/${key}`);
      return [target, bytes];
    }),
  );
  if (auditionSamples.length !== AUDITION_COPIES.length) {
    throw new Error(
      `[copy-assets] audition manifest mismatch: expected ${AUDITION_COPIES.length}, got ${auditionSamples.length}`,
    );
  }

  for (const rel of rendererFiles) add(`src/renderer/${rel}`);
  for (const entry of STATIC_COPIES) add(entry.target);
  for (const entry of WORKER_BUNDLES) add(entry.target);
  for (const [target] of auditionSamples) add(target);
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
  if (existsSync(dist)) {
    const dirs = readdirSync(dist, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort((a, b) => b.length - a.length);
    for (const dir of dirs) {
      if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
    }
  }

  for (const rel of rendererFiles) {
    copyIntoDist(join(rendererRoot, rel), join(dist, 'src', 'renderer', rel), 'renderer');
  }

  for (const entry of STATIC_COPIES) {
    copyIntoDist(join(root, entry.source), join(dist, entry.target), entry.label);
  }

  for (const [target, sample] of auditionSamples) {
    const fullTarget = join(dist, target);
    mkdirSync(dirname(fullTarget), { recursive: true });
    writeFileSync(fullTarget, sample);
  }

  // Keep the renderer as ES modules. Only the isolated TypeScript workers need a browser bundle.
  const bundledWorkers = await Promise.all(WORKER_BUNDLES.map((w) => bundle(join(root, w.entry))));
  WORKER_BUNDLES.forEach((w, index) => {
    const fullTarget = join(dist, w.target);
    mkdirSync(dirname(fullTarget), { recursive: true });
    writeFileSync(fullTarget, bundledWorkers[index]);
  });
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))
) {
  await copyAssets(repoRoot);
}
