'use strict';

const { existsSync, readdirSync, statSync } = require('node:fs');
const { join, relative, resolve } = require('node:path');
const {
  AUDITION_COPIES,
  RUNTIME_RENDERER_ROOT_FILES,
  STATIC_COPIES,
  WORKER_BUNDLES,
  isRuntimeRendererFile,
  validateBuildSources,
} = require('./dist-manifest.cjs');

const root = resolve(__dirname, '..');

function failMissingInput(projectRoot, inputPath) {
  const relIn = relative(projectRoot, inputPath);
  throw new Error(`缺少必需构建输入 ${relIn}。`);
}

function failMissingOutput(projectRoot, inputPath, outputPath) {
  const relIn = relative(projectRoot, inputPath);
  const relOut = relative(projectRoot, outputPath);
  throw new Error(`构建产物缺失：${relOut}（对应输入 ${relIn}）。请先运行 npm run build。`);
}

function failStaleOutput(projectRoot, inputPath, outputPath) {
  const relIn = relative(projectRoot, inputPath);
  const relOut = relative(projectRoot, outputPath);
  throw new Error(`构建产物过期：${relOut} 落后于依赖 ${relIn}。请先运行 npm run build。`);
}

function getCachedStat(stats, full) {
  if (stats.has(full)) return stats.get(full);
  const st = statSync(full, { throwIfNoEntry: false }) ?? null;
  stats.set(full, st);
  return st;
}

function checkFileFresh(projectRoot, inputPath, outputPath, stats, checked) {
  const key = `${inputPath}\0${outputPath}`;
  if (checked.has(key)) return;
  checked.add(key);
  const srcStat = getCachedStat(stats, inputPath);
  if (!srcStat?.isFile()) {
    failMissingInput(projectRoot, inputPath);
  }
  const built = statSync(outputPath, { throwIfNoEntry: false });
  if (!built?.isFile()) {
    failMissingOutput(projectRoot, inputPath, outputPath);
  }
  if (built.mtimeMs < srcStat.mtimeMs) {
    failStaleOutput(projectRoot, inputPath, outputPath);
  }
}

function checkNoOrphanDistOutputs(projectRoot, distDir, distSrc, stats) {
  const workerTargets = new Set(WORKER_BUNDLES.map((w) => w.target));
  const copyTargets = new Set([...STATIC_COPIES, ...AUDITION_COPIES].map((c) => c.target));
  for (const entry of readdirSync(distSrc, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    const relDist = relative(distDir, full).replaceAll('\\', '/');
    if (relDist.endsWith('.js.map') || workerTargets.has(relDist) || copyTargets.has(relDist)) continue;
    if (relDist.startsWith('src/renderer/')) {
      const relRenderer = relDist.slice('src/renderer/'.length);
      const srcPath = join(projectRoot, 'src', 'renderer', relRenderer);
      if (!isRuntimeRendererFile(relRenderer) || !getCachedStat(stats, srcPath)?.isFile()) {
        throw new Error(
          `构建产物过期：${relative(projectRoot, full)} 对应的源文件 ${relative(projectRoot, srcPath)} 已不存在。请先运行 npm run build。`,
        );
      }
    } else if (relDist.endsWith('.js')) {
      const srcPath = join(projectRoot, relDist.replace(/\.js$/, '.ts'));
      if (!getCachedStat(stats, srcPath)?.isFile()) {
        throw new Error(
          `构建产物过期：${relative(projectRoot, full)} 对应的源文件 ${relative(projectRoot, srcPath)} 已不存在。请先运行 npm run build。`,
        );
      }
    }
  }
}

/**
 * Verify that all required build sources exist (including the full static ES module and TS
 * dependency graphs), and that `dist/` contains fresh compiled sources, runtime renderer files,
 * manifest assets (icons, piano pack, 21 audition MP3s), static copies (demo MIDI),
 * and both bundled workers (`generator.js`, `signal.js`) with no orphaned `dist/src` outputs.
 * Unrelated files outside the manifest under `assets/` are ignored.
 */
function checkFreshDist(projectRoot = root) {
  const { rendererModules, workerDeps, srcFiles, stats } = validateBuildSources(projectRoot);
  const distDir = join(projectRoot, 'dist');
  const distSrc = join(distDir, 'src');
  if (!existsSync(distSrc)) {
    throw new Error('构建产物缺失：dist/src 不存在。请先运行 npm run build 再执行验证脚本。');
  }
  const checked = new Set();
  for (const rel of RUNTIME_RENDERER_ROOT_FILES) {
    checkFileFresh(
      projectRoot,
      join(projectRoot, 'src', 'renderer', rel),
      join(distSrc, 'renderer', rel),
      stats,
      checked,
    );
  }
  for (const rel of rendererModules) {
    checkFileFresh(
      projectRoot,
      join(projectRoot, 'src', 'renderer', rel),
      join(distSrc, 'renderer', rel),
      stats,
      checked,
    );
  }
  for (const item of srcFiles) {
    let outName = null;
    if (item.relPosix.startsWith('renderer/')) {
      const rel = item.relPosix.slice('renderer/'.length);
      if (isRuntimeRendererFile(rel)) outName = item.relFromSrc;
    } else if (/(?<!\.d)\.ts$/.test(item.relFromSrc)) {
      outName = item.relFromSrc.replace(/\.ts$/, '.js');
    }
    if (outName !== null) {
      checkFileFresh(projectRoot, item.full, join(distSrc, outName), stats, checked);
    }
  }
  for (const copy of [...STATIC_COPIES, ...AUDITION_COPIES]) {
    checkFileFresh(projectRoot, join(projectRoot, copy.source), join(distDir, copy.target), stats, checked);
  }
  for (const worker of WORKER_BUNDLES) {
    const deps = workerDeps.get(worker.target) || [];
    const targetPath = join(distDir, worker.target);
    const built = statSync(targetPath, { throwIfNoEntry: false });
    if (!built?.isFile()) {
      failMissingOutput(projectRoot, join(projectRoot, worker.entry), targetPath);
    }
    for (const dep of deps) {
      const depStat = getCachedStat(stats, dep);
      if (!depStat?.isFile()) failMissingInput(projectRoot, dep);
      if (built.mtimeMs < depStat.mtimeMs) {
        failStaleOutput(projectRoot, dep, targetPath);
      }
    }
  }
  checkNoOrphanDistOutputs(projectRoot, distDir, distSrc, stats);
}

/**
 * Load the main-process service, refusing to run against a missing or stale `dist/`.
 */
function requireFreshService() {
  checkFreshDist(root);
  return require(join(root, 'dist', 'src', 'main', 'service'));
}

module.exports = { checkFreshDist, requireFreshService };
