import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const { serveRenderer } = createRequire(resolve('test/serveRenderer.test.ts'))(
  '../scripts/serve-renderer.cjs',
) as {
  serveRenderer: () => Promise<{ url: string; close: () => void }>;
};

it('serves successful renderer responses with the main process CSP', async () => {
  const main = readFileSync('src/main/index.ts', 'utf8');
  const policy = main.match(/'Content-Security-Policy',\s*"([^"]+)"/)?.[1];
  expect(policy).toBeTruthy();

  const server = await serveRenderer();
  try {
    for (const asset of ['index.html', 'app.js']) {
      const response = await fetch(new URL(asset, server.url));
      await response.arrayBuffer();
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Security-Policy')).toBe(policy);
    }
  } finally {
    server.close();
  }
});
