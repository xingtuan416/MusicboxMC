'use strict';

const { existsSync, readdirSync, readFileSync, statSync } = require('node:fs');
const { dirname, join, relative, resolve } = require('node:path');
const ts = require('typescript');

/**
 * Single source of truth for runtime files copied/bundled into `dist/` and verified by `fresh-dist.cjs`.
 * All `target` paths are POSIX paths relative to `dist/`.
 */
const DEMO_MIDI = 'redstone-overture.mid';
const PIANO_PACK_FILE = 'musicboxmc-piano-pack-1.20.4.zip';
const RENDERER_ICON_SOURCE = 'icon-brand.png';
const EXCLUDED_ASSET_FILES = new Set(['icon-source.png']);
const RUNTIME_RENDERER_ROOT_FILES = new Set([
  'index.html',
  'styles.css',
  'app.js',
  'devmode.js',
  'instruments.js',
]);
const REQUIRED_MAIN_ENTRIES = [
  'src/main/index.ts',
  'src/main/service.ts',
  'src/main/songWorker.ts',
  'src/preload/index.ts',
];

const VANILLA_AUDITION_KEYS = [
  'banjo',
  'basedrum',
  'bass',
  'bell',
  'bit',
  'chime',
  'cow_bell',
  'didgeridoo',
  'flute',
  'guitar',
  'harp',
  'hat',
  'iron_xylophone',
  'pling',
  'snare',
  'xylophone',
];

const PIANO_AUDITION_KEYS = ['bass', 'bell', 'flute', 'guitar', 'harp'];

/** Fixed 21 bundled audition MP3 files copied from `assets/audition/` into `dist/src/renderer/`. */
const AUDITION_COPIES = [
  ...VANILLA_AUDITION_KEYS.map((key) => ({
    source: `assets/audition/vanilla/${key}.mp3`,
    target: `src/renderer/audition-vanilla/${key}.mp3`,
    label: 'audition sample',
  })),
  ...PIANO_AUDITION_KEYS.map((key) => ({
    source: `assets/audition/piano/${key}.mp3`,
    target: `src/renderer/audition-piano/${key}.mp3`,
    label: 'audition sample',
  })),
];

/** Explicit non-renderer files copied directly from repository sources into `dist/`. */
const STATIC_COPIES = [
  { source: 'assets/icon.png', target: 'src/assets/icon.png', label: 'assets' },
  {
    source: `assets/${PIANO_PACK_FILE}`,
    target: `src/assets/${PIANO_PACK_FILE}`,
    label: 'assets',
  },
  {
    source: `test/fixtures/${DEMO_MIDI}`,
    target: `src/assets/${DEMO_MIDI}`,
    label: 'demo MIDI',
  },
  {
    source: `assets/${RENDERER_ICON_SOURCE}`,
    target: 'src/renderer/icon.png',
    label: 'renderer icon',
  },
];

/** Explicit allowlist mapping asset paths relative to `assets/` (POSIX) to their `dist/` target. */
const REQUIRED_ASSET_MAP = new Map([
  ['icon.png', 'src/assets/icon.png'],
  [PIANO_PACK_FILE, `src/assets/${PIANO_PACK_FILE}`],
  [RENDERER_ICON_SOURCE, 'src/renderer/icon.png'],
  ...AUDITION_COPIES.map((entry) => [entry.source.slice('assets/'.length), entry.target]),
]);

/** Browser-bundled TypeScript workers and the source files/directories that feed each bundle. */
const WORKER_BUNDLES = [
  {
    entry: 'web/worker.ts',
    target: 'src/renderer/generator.js',
    inputs: [
      'web/worker.ts',
      'src/core',
      'src/main',
      'src/renderer/warningText.js',
      'src/renderer/instruments.js',
      'src/renderer/pitch.js',
      'scripts/build-workers.mjs',
    ],
  },
  {
    entry: 'web/signal.ts',
    target: 'src/renderer/signal.js',
    inputs: ['web/signal.ts', 'src/core/editor/signal.ts', 'src/core/sim', 'scripts/build-workers.mjs'],
  },
];

function scriptKindForPath(filePath) {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function unwrapStaticString(node) {
  let current = node;
  while (current && ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current && ts.isStringLiteralLike(current) ? current.text : null;
}

/**
 * Extract static ESM import/export specifiers, TS import-equals / import-type specifiers,
 * literal dynamic import(...) (including options as 2nd arg and no-substitution template literals),
 * and literal require(...) using the installed TypeScript 6 Compiler API.
 */
function extractModuleSpecifiers(code, filePath = 'module.ts') {
  const sourceFile = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    false,
    scriptKindForPath(filePath),
  );
  const specs = [];
  const seen = new Set();
  const add = (spec) => {
    if (spec !== null && !seen.has(spec)) {
      seen.add(spec);
      specs.push(spec);
    }
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(unwrapStaticString(node.moduleSpecifier));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(unwrapStaticString(node.moduleReference.expression));
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(unwrapStaticString(node.argument.literal));
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport =
        node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length >= 1;
      const isRequire =
        ts.isIdentifier(node.expression) && node.expression.text === 'require' && node.arguments.length === 1;
      if (isDynamicImport || isRequire) {
        add(unwrapStaticString(node.arguments[0]));
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return specs;
}

/** Return true when a path relative to `src/renderer` (POSIX slashes) belongs in the runtime build. */
function isRuntimeRendererFile(relPosix) {
  return (
    RUNTIME_RENDERER_ROOT_FILES.has(relPosix) || (relPosix.startsWith('studio/') && relPosix.endsWith('.js'))
  );
}

/**
 * Map a path relative to `assets/` (POSIX slashes) to its destination under `dist/`,
 * or return null when the file is excluded or not part of the explicit runtime manifest.
 */
function mapAssetOutput(relPosix) {
  if (EXCLUDED_ASSET_FILES.has(relPosix)) return null;
  return REQUIRED_ASSET_MAP.get(relPosix) ?? null;
}

function createScanContext() {
  const stats = new Map();
  const specs = new Map();
  return {
    stats,
    getStat(full) {
      if (stats.has(full)) return stats.get(full);
      const st = statSync(full, { throwIfNoEntry: false }) ?? null;
      stats.set(full, st);
      return st;
    },
    getSpecs(full) {
      if (specs.has(full)) return specs.get(full);
      const extracted = extractModuleSpecifiers(readFileSync(full, 'utf8'), full);
      specs.set(full, extracted);
      return extracted;
    },
  };
}

function resolveTsTarget(fromFile, spec, ctx) {
  const base = resolve(dirname(fromFile), spec);
  const candidates = [
    base,
    base + '.ts',
    base + '.mts',
    base + '.js',
    base + '.mjs',
    base + '.cjs',
    base + '.json',
    join(base, 'index.ts'),
    join(base, 'index.js'),
  ];
  if (spec.endsWith('.js')) candidates.push(base.slice(0, -3) + '.ts');
  for (const candidate of candidates) {
    if (ctx.getStat(candidate)?.isFile()) return candidate;
  }
  return null;
}

function extractHtmlLocalDeps(html) {
  const deps = [];
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  const scriptRe = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = scriptRe.exec(clean))) deps.push(m[1]);
  const linkRe = /<link\b[^>]*>/gi;
  while ((m = linkRe.exec(clean))) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']stylesheet["']/i.test(tag)) continue;
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (href) deps.push(href[1]);
  }
  return deps
    .filter((d) => !/^(?:[a-z]+:|\/\/|#)/i.test(d))
    .map((d) => d.split(/[?#]/, 1)[0])
    .filter(Boolean);
}

function formatMissingInput(projectRoot, missingPath, referrerPath = null) {
  const relMissing = relative(projectRoot, missingPath);
  if (referrerPath) {
    const relFrom = relative(projectRoot, referrerPath);
    return `缺少必需构建输入 ${relMissing}（由 ${relFrom} 引用）。`;
  }
  return `缺少必需构建输入 ${relMissing}。`;
}

/**
 * Walk the static ES module dependency graph for the browser renderer starting from
 * `RUNTIME_RENDERER_ROOT_FILES` (`index.html`, `app.js`, etc.). Fails immediately if any
 * statically imported module is missing on disk or resolves outside the runtime renderer manifest.
 */
function collectRendererModuleGraph(projectRoot, ctx = createScanContext()) {
  const rendererRoot = join(projectRoot, 'src', 'renderer');
  const visited = new Set();
  const queue = [];

  for (const rel of RUNTIME_RENDERER_ROOT_FILES) {
    const full = join(rendererRoot, rel);
    if (!ctx.getStat(full)?.isFile()) {
      throw new Error(formatMissingInput(projectRoot, full));
    }
    if (rel.endsWith('.js')) queue.push(full);
  }

  const indexHtmlPath = join(rendererRoot, 'index.html');
  for (const dep of extractHtmlLocalDeps(readFileSync(indexHtmlPath, 'utf8'))) {
    const target = resolve(rendererRoot, dep);
    if (!ctx.getStat(target)?.isFile()) {
      throw new Error(formatMissingInput(projectRoot, target, indexHtmlPath));
    }
    const relPosix = relative(rendererRoot, target).replaceAll('\\', '/');
    if (relPosix.startsWith('..') || !isRuntimeRendererFile(relPosix)) {
      throw new Error(
        `构建输入越界：${relative(projectRoot, target)}（由 ${relative(projectRoot, indexHtmlPath)} 引用）不在运行时渲染清单内。`,
      );
    }
    if (target.endsWith('.js')) queue.push(target);
  }

  while (queue.length) {
    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);
    for (const spec of ctx.getSpecs(current)) {
      if (!spec.startsWith('.')) continue;
      const cleanSpec = spec.split(/[?#]/, 1)[0];
      if (!cleanSpec) continue;
      const target = resolve(dirname(current), cleanSpec);
      if (!ctx.getStat(target)?.isFile()) {
        throw new Error(formatMissingInput(projectRoot, target, current));
      }
      const relPosix = relative(rendererRoot, target).replaceAll('\\', '/');
      if (relPosix.startsWith('..') || !isRuntimeRendererFile(relPosix)) {
        throw new Error(
          `构建输入越界：${relative(projectRoot, target)}（由 ${relative(projectRoot, current)} 引用）不在运行时渲染清单内。`,
        );
      }
      queue.push(target);
    }
  }

  return [...visited].map((full) => relative(rendererRoot, full).replaceAll('\\', '/')).sort();
}

/**
 * Walk static relative imports starting from `entryPaths` (TS/JS files) and return all resolved
 * source files. Fails immediately if any entry or transitively imported local module is missing.
 */
function collectTsGraphFromEntries(projectRoot, entryPaths, ctx = createScanContext()) {
  const visited = new Set();
  const queue = [];
  for (const full of entryPaths) {
    if (!ctx.getStat(full)?.isFile()) {
      throw new Error(formatMissingInput(projectRoot, full));
    }
    queue.push(full);
  }
  while (queue.length) {
    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);
    if (!/\.(?:[cm]?js|[cm]?ts)$/.test(current)) continue;
    for (const spec of ctx.getSpecs(current)) {
      if (!spec.startsWith('.')) continue;
      const target = resolveTsTarget(current, spec, ctx);
      if (!target) {
        const expectedPath = resolve(dirname(current), spec);
        throw new Error(formatMissingInput(projectRoot, expectedPath, current));
      }
      queue.push(target);
    }
  }
  return [...visited];
}

/**
 * Validate all required build sources for `projectRoot`:
 * - Runtime renderer root files and the complete static ES module graph from `app.js` / `index.html`
 * - Required Electron main/preload/worker entry points and their complete static TS/JS import graph
 * - Static copies (icons, piano pack, demo MIDI) and all 21 audition MP3 sources
 * - Worker bundle entries and declared inputs
 */
function validateBuildSources(projectRoot) {
  const ctx = createScanContext();
  const rendererModules = collectRendererModuleGraph(projectRoot, ctx);

  for (const copy of [...STATIC_COPIES, ...AUDITION_COPIES]) {
    const full = join(projectRoot, copy.source);
    if (!ctx.getStat(full)?.isFile()) {
      throw new Error(formatMissingInput(projectRoot, full));
    }
  }

  const tsEntryPaths = REQUIRED_MAIN_ENTRIES.map((rel) => join(projectRoot, rel));
  const srcRoot = join(projectRoot, 'src');
  const srcFiles = [];
  if (existsSync(srcRoot)) {
    for (const entry of readdirSync(srcRoot, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = join(entry.parentPath, entry.name);
      const relFromSrc = relative(srcRoot, full);
      const relPosix = relFromSrc.replaceAll('\\', '/');
      srcFiles.push({ full, name: entry.name, relFromSrc, relPosix });
      if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
        tsEntryPaths.push(full);
      }
    }
  }
  const tsModules = collectTsGraphFromEntries(projectRoot, tsEntryPaths, ctx);

  const workerDeps = new Map();
  for (const worker of WORKER_BUNDLES) {
    const entryFull = join(projectRoot, worker.entry);
    const graphFiles = collectTsGraphFromEntries(projectRoot, [entryFull], ctx);
    const depSet = new Set(graphFiles);
    for (const rel of worker.inputs) {
      const full = join(projectRoot, rel);
      const st = ctx.getStat(full);
      if (!st) throw new Error(formatMissingInput(projectRoot, full));
      if (st.isFile()) {
        depSet.add(full);
      } else if (st.isDirectory()) {
        let dirFiles = 0;
        const normalizedRel = rel.replaceAll('\\', '/').replace(/\/+$/, '');
        if (normalizedRel === 'src' || normalizedRel.startsWith('src/')) {
          const prefix = normalizedRel === 'src' ? '' : normalizedRel.slice('src/'.length) + '/';
          for (const item of srcFiles) {
            if (prefix && !item.relPosix.startsWith(prefix)) continue;
            if (/\.(?:[cm]?js|ts|json)$/.test(item.name) && !item.name.endsWith('.d.ts')) {
              depSet.add(item.full);
              dirFiles++;
            }
          }
        } else {
          for (const entry of readdirSync(full, { recursive: true, withFileTypes: true })) {
            if (!entry.isFile()) continue;
            if (/\.(?:[cm]?js|ts|json)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
              depSet.add(join(entry.parentPath, entry.name));
              dirFiles++;
            }
          }
        }
        if (dirFiles === 0) throw new Error(formatMissingInput(projectRoot, full));
      }
    }
    workerDeps.set(worker.target, [...depSet]);
  }

  return { rendererModules, tsModules, workerDeps, srcFiles, stats: ctx.stats };
}

module.exports = {
  AUDITION_COPIES,
  DEMO_MIDI,
  EXCLUDED_ASSET_FILES,
  PIANO_AUDITION_KEYS,
  PIANO_PACK_FILE,
  RENDERER_ICON_SOURCE,
  REQUIRED_ASSET_MAP,
  REQUIRED_MAIN_ENTRIES,
  RUNTIME_RENDERER_ROOT_FILES,
  STATIC_COPIES,
  VANILLA_AUDITION_KEYS,
  WORKER_BUNDLES,
  collectRendererModuleGraph,
  collectTsGraphFromEntries,
  extractModuleSpecifiers,
  isRuntimeRendererFile,
  mapAssetOutput,
  validateBuildSources,
};
