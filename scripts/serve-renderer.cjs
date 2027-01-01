const { createServer } = require('node:http');
const { existsSync, readFileSync, statSync } = require('node:fs');
const { extname, isAbsolute, join, relative, resolve } = require('node:path');

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.mp3': 'audio/mpeg',
};

/**
 * Serve src/renderer over HTTP for the UI verification scripts.
 *
 * The renderer is split into ES modules, and Chromium refuses to load module
 * scripts from `file://`. The application itself serves them from a custom
 * `app://` scheme (see src/main/index.ts); a plain HTTP server has the same
 * effect and is far easier to drive from Playwright.
 */
function serveRenderer() {
  const root = resolve('src/renderer');
  // Files the build generates into the renderer directory - the application icon is one -
  // are not in the source tree. Serve the source first so the code under test is the code
  // being edited, and fall back to the built copy for generated assets only.
  const builtRoot = resolve('dist/src/renderer');
  const assetsRoot = resolve('dist/src/assets');
  const assetAliases = {
    'redstone-overture.mid': join(assetsRoot, 'redstone-overture.mid'),
    'piano.zip': join(assetsRoot, 'musicboxmc-piano-pack-1.20.4.zip'),
  };
  const server = createServer((request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    } catch {
      response.writeHead(400).end('bad request');
      return;
    }
    const requested = resolve(root, pathname === '/' ? 'index.html' : `.${pathname}`);
    const inside = relative(root, requested);
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) {
      response.writeHead(404).end('not found');
      return;
    }
    const generated =
      ['icon.png', 'generator.js', 'signal.js'].includes(inside) ||
      /^audition-(piano|vanilla)[/\\][a-z_]+\.mp3$/.test(inside);
    const target = Object.hasOwn(assetAliases, inside)
      ? assetAliases[inside]
      : generated && !existsSync(requested)
        ? join(builtRoot, inside)
        : requested;
    if (!statSync(target, { throwIfNoEntry: false })?.isFile()) {
      response.writeHead(404).end('not found');
      return;
    }
    response.writeHead(200, {
      'Content-Type': CONTENT_TYPES[extname(target)] ?? 'application/octet-stream',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    });
    response.end(readFileSync(target));
  });

  return new Promise((ready) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      ready({
        url: `http://127.0.0.1:${port}/index.html`,
        close: () => server.close(),
      });
    });
  });
}

module.exports = { serveRenderer };
