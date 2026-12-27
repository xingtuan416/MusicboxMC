const { _electron } = require('playwright-core');
const { mkdirSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');

/**
 * Verify the About version against a real launch.
 *
 * The screen showed 33.4.11 because `app.getVersion()` reports Electron's own version when
 * the application is not packaged. That claim is checked here from both sides: what Electron
 * says, and what the interface then shows.
 *
 * `ELECTRON_RUN_AS_NODE` has to be cleared. When it is set, the Electron binary runs as
 * plain Node, `require('electron')` yields the npm package's path string instead of the API,
 * and `app` is undefined - which is exactly how an earlier probe failed.
 */
(async () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // Its own profile, so the single-instance lock never makes this launch exit early.
  const profile = resolve('out/profiles/verify-about');
  mkdirSync(profile, { recursive: true });
  env.MUSICBOXMC_USER_DATA = profile;

  const problems = [];
  // The screenshots below assume this exists; a fresh clone has no out/ at all.
  mkdirSync(resolve('out/ui-shots'), { recursive: true });
  const electronApp = await _electron.launch({
    args: [resolve('dist/src/main/index.js')],
    env,
  });

  try {
    const raw = await electronApp.evaluate(({ app }) => ({
      getVersion: app.getVersion(),
      getAppPath: app.getAppPath(),
      packaged: app.isPackaged,
    }));
    console.log('main process reports:', JSON.stringify(raw));

    const page = await electronApp.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(600);

    // An <img> with a broken src still exists and still reports a box, so ask the image
    // whether it actually loaded. Then screenshot the title bar and look at it.
    const icon = await page.evaluate(() => {
      const image = document.querySelector('.brand-icon');
      return image ? { width: image.naturalWidth, height: image.naturalHeight } : null;
    });
    if (!icon || icon.width === 0) {
      problems.push('the title bar icon did not load: ' + JSON.stringify(icon));
    } else {
      console.log('title bar icon loaded:', icon.width + 'x' + icon.height);
    }
    await page.screenshot({ path: resolve('out/ui-shots/10-titlebar.png') });

    await page.locator('#btnOpenSettings').click();
    await page.waitForFunction(() => document.getElementById('aboutVersion').textContent !== '—', {
      timeout: 10000,
    });

    const shown = await page.evaluate(() => ({
      version: document.getElementById('aboutVersion').textContent,
      license: document.getElementById('aboutLicense').textContent,
      author: document.getElementById('aboutAuthor').textContent,
    }));
    console.log('About section shows:', JSON.stringify(shown));
    await page.screenshot({ path: resolve('out/ui-shots/9-about.png') });

    // Native drag regions can intercept the mouse even when DOM hit testing succeeds.
    // Check the computed region too, not just Playwright's synthetic click.
    for (const [width, height] of [
      [1280, 860],
      [900, 600],
    ]) {
      await electronApp.evaluate(
        ({ BrowserWindow }, size) => {
          BrowserWindow.getAllWindows()[0].setContentSize(...size);
        },
        [width, height],
      );
      await page.waitForFunction((h) => Math.abs(innerHeight - h) < 3, height, { timeout: 5000 });
      if (height === 600) {
        await page.evaluate((dir) => window.musicbox.setPreferences({ lastOutputDir: dir }), profile);
      }
      if (!(await page.isVisible('#preferences'))) await page.click('#btnOpenSettings');
      await page
        .locator('#preferences')
        .evaluate((panel) => Promise.all(panel.getAnimations().map((animation) => animation.finished)));
      const close = page.locator('#closeSettings');
      if (height === 600) {
        await page.waitForSelector('#lastFolder');
        const withFolder = await close.boundingBox();
        await page.click('#clearFolder');
        await page.locator('#lastFolder').waitFor({ state: 'hidden' });
        const withoutFolder = await close.boundingBox();
        if (!withFolder || !withoutFolder || Math.abs(withFolder.y - withoutFolder.y) > 1) {
          problems.push('Clearing the remembered folder displaced the close button');
        }
      }
      const summary = page.locator('#shortcuts summary');
      await summary.scrollIntoViewIfNeeded();
      const before = await close.boundingBox();
      await summary.click();
      await page.waitForSelector('#shortcuts[open] #keyList');
      await page.locator('#preferences .mixscroll').evaluate((pane) => {
        pane.scrollTop = pane.scrollHeight;
      });
      const after = await close.boundingBox();
      if (!before || !after || Math.abs(before.y - after.y) > 1 || Math.abs(before.x - after.x) > 1) {
        problems.push('Expanding shortcuts displaced the close button at ' + height);
      }
      if ((await page.locator('header').evaluate((el) => getComputedStyle(el).webkitAppRegion)) === 'drag') {
        problems.push('Window drag region still active underneath modal at ' + height);
      }
      await close.click({ timeout: 3000 });
      await page.locator('#preferences').waitFor({ state: 'hidden' });
      if ((await page.locator('header').evaluate((el) => getComputedStyle(el).webkitAppRegion)) !== 'drag') {
        problems.push('Window drag region was not restored at ' + height);
      }
    }

    // Read from the manifest rather than hardcoding it: the last release bumped the
    // version and this check failed for a reason that had nothing to do with the app.
    const expectedVersion = JSON.parse(readFileSync(resolve('package.json'), 'utf8')).version;
    if (shown.version !== expectedVersion) {
      problems.push('About shows version ' + shown.version + ', expected ' + expectedVersion);
    }
    if (shown.version === raw.getVersion) {
      problems.push('About still shows the value app.getVersion() returns, not the manifest');
    }
    if (shown.license !== 'GPL-3.0-only') {
      problems.push('About shows licence ' + shown.license + ', expected GPL-3.0-only');
    }

    if (problems.length) throw new Error(problems.join('\n'));
    console.log('About section, keyboard shortcuts and title bar drag regions are correct');
  } finally {
    await electronApp.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
