'use strict';

const { existsSync, readdirSync, statSync } = require('node:fs');
const { join, relative, resolve, sep } = require('node:path');

const root = resolve(__dirname, '..');

function checkOutputs(source, target, outputName = (name) => name) {
  for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const input = join(entry.parentPath, entry.name);
    const name = outputName(relative(source, input));
    if (name === null) continue;
    const built = statSync(join(target, name), { throwIfNoEntry: false });
    if (!built?.isFile() || built.mtimeMs < statSync(input).mtimeMs) {
      throw new Error(`${relative(root, input)} 的构建产物缺失或过期。请先运行 npm run build。`);
    }
  }
}

/**
 * Load the main-process service, but refuse to run against a stale dist.
 *
 * These verification scripts used to `require('../dist/...')` without ever building,
 * so it happened that src had been rewritten to the frame-table implementation while
 * dist still held the per-note one, and the verification was all green - the old build
 * produced a 348KB / 46k-command-block schematic and nobody noticed. This compares the
 * mtimes of src and dist first and fails loudly when dist is older, instead of silently
 * verifying old code.
 */
function requireFreshService() {
  const distSrc = join(root, 'dist', 'src');
  if (!existsSync(distSrc)) {
    throw new Error('dist 不存在，请先运行 npm run build 再执行验证脚本。');
  }
  checkOutputs(join(root, 'src'), distSrc, (name) =>
    name.startsWith('renderer' + sep)
      ? name
      : /(?<!\.d)\.ts$/.test(name)
        ? name.replace(/\.ts$/, '.js')
        : null,
  );
  checkOutputs(join(root, 'assets'), join(distSrc, 'assets'));
  return require(join(distSrc, 'main', 'service'));
}

module.exports = { requireFreshService };
