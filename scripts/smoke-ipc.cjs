const { _electron } = require('playwright-core');
const { verifySamples } = require('./verify-samples.cjs');
const { checkFreshDist } = require('./fresh-dist.cjs');
const { Midi } = require('@tonejs/midi');
const {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

/**
 * Drive the real application through the real bridge.
 *
 * `verify-ui.cjs` walks the interface with `window.musicbox` replaced by a stub, which
 * proves the interface renders and reacts but says nothing about the main process. This is
 * the other half: it launches the built application, calls through the actual preload
 * bridge into the actual IPC handlers, and checks that a file appears on disk with the size
 * the result claims.
 *
 * The one thing it cannot do is click a native file dialog, so `chooseMidi` is skipped and
 * a path is passed directly. That is deliberate rather than a gap: every other call -
 * `analyze`, `generate`, `saveResourcePack`, `windowControl` - runs exactly as the
 * interface runs it.
 *
 *   node scripts/smoke-ipc.cjs [song.mid]
 */
function resolveSmokeLaunch(env, projectRoot = resolve(__dirname, '..')) {
  const executable = env.MUSICBOXMC_SMOKE_EXE;
  if (executable) {
    const resolvedExe = resolve(executable);
    if (!existsSync(resolvedExe)) {
      throw new Error(`指定的成品可执行文件不存在：${resolvedExe}`);
    }
    return { executablePath: resolvedExe, env };
  }
  checkFreshDist(projectRoot);
  return { args: [join(projectRoot, 'dist', 'src', 'main', 'index.js')], env };
}

async function runSmoke() {
  const song = process.argv[2] ? resolve(process.argv[2]) : resolve('test/fixtures/delayed-tempo.mid');
  if (!existsSync(song)) throw new Error('no such MIDI: ' + song);

  const work = join(tmpdir(), 'musicboxmc-smoke-' + Date.now());
  mkdirSync(work, { recursive: true });
  const output = join(work, 'smoke.litematic');

  const problems = [];
  const check = (ok, message) => {
    console.log((ok ? 'ok    ' : 'FAIL  ') + message);
    if (!ok) problems.push(message);
  };

  // The Electron binary runs as plain Node when this is set, and `require('electron')`
  // then yields a path string instead of the API. It cost an hour once.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // Its own profile: the app holds a single-instance lock per profile, so a smoke run
  // would otherwise exit immediately when a developer already has the window open.
  const profile = join(work, 'profile');
  env.MUSICBOXMC_USER_DATA = profile;
  env.MUSICBOXMC_CLOSE_TIMEOUT_MS = '350';

  const executable = env.MUSICBOXMC_SMOKE_EXE;
  const launchOpts = resolveSmokeLaunch(env);
  const app = await _electron.launch(launchOpts);
  try {
    const usedProfile = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
    check(usedProfile === profile, 'runs on the profile the script asked for: ' + usedProfile);
    const page = await app.firstWindow({ timeout: 10000 });
    // Registered before anything is driven, so an error thrown by an early call is caught
    // rather than happening before the listener exists.
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('crash', () => errors.push('renderer crashed'));

    await page.waitForLoadState('domcontentloaded', { timeout: 10000 });
    if (executable) {
      const details = await app.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        version: app.getVersion(),
        sandboxDisabled: app.commandLine.hasSwitch('no-sandbox'),
      }));
      const { version } = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
      check(
        details.packaged && details.version === version && !details.sandboxDisabled,
        'launches the packaged executable with default sandboxing and version ' + details.version,
      );
    }
    await page.waitForTimeout(500);

    // 1. The bridge exists and exposes the documented surface.
    const surface = await page.evaluate(() => {
      const api = window.musicbox || {};
      return Object.keys(api).sort();
    });
    check(surface.length >= 8, 'bridge exposes ' + surface.length + ' methods: ' + surface.join(', '));
    check(!surface.includes('auditionSamples'), 'no game-directory or download bridge for audition');
    await verifySamples(page, () => page.reload());

    // 2. analyze: real parsing in the real main process.
    const analyzed = await page.evaluate((path) => window.musicbox.analyze(path), song);
    check(
      typeof analyzed?.song?.noteCount === 'number' && analyzed.song.noteCount >= 0,
      'analyze returned ' +
        analyzed?.song?.noteCount +
        ' notes across ' +
        analyzed?.tracks?.length +
        ' tracks',
    );
    check(
      Array.isArray(analyzed?.tracks) && analyzed.tracks.length > 0,
      'analyze returned track summaries with names: ' +
        (analyzed?.tracks || []).map((t) => t.name || '(unnamed)').join(', '),
    );

    // Stub the native result while exercising the real Save As bridge and publication path.
    async function chooseOutput(filePath, expectedDefaultPath = 'suggested.litematic') {
      await app.evaluate(
        ({ dialog }, [selected, expected]) => {
          dialog.showSaveDialog = async (_window, options) => {
            if (!options.filters?.[0]?.extensions.includes('litematic')) throw new Error('wrong save dialog');
            if (!options.defaultPath?.endsWith(expected))
              throw new Error(
                'missing default filename: ' +
                  String(options.defaultPath).split(/[\\/]/).pop() +
                  ' (expected suffix ' +
                  expected +
                  ')',
              );
            return { canceled: selected === null, filePath: selected ?? '' };
          };
          dialog.showMessageBox = async () => {
            throw new Error('export displayed a second overwrite dialog');
          };
        },
        [filePath, expectedDefaultPath],
      );
      return page.evaluate(() => window.musicbox.chooseOutput('suggested.litematic'));
    }
    const grant = await chooseOutput(output);
    check(grant?.path === output && !!grant?.token, 'Save As granted the exact filename chosen');

    const forged = await page.evaluate(
      async ([path, token]) => {
        try {
          await window.musicbox.generate(path, {}, { token, fileName: '../escape.litematic' });
          return false;
        } catch {
          return true;
        }
      },
      [song, grant?.token ?? 'missing'],
    );
    check(forged, 'generate cannot change the path granted by Save As');

    const rejectedDirectory = await page.evaluate(async (path) => {
      try {
        await window.musicbox.analyze(path);
        return false;
      } catch (error) {
        return error.message.includes('当前路径是文件夹');
      }
    }, work);
    check(rejectedDirectory, 'analyze reports directories as invalid MIDI inputs');

    const stages = await page.evaluate(async (path) => {
      const seen = [];
      window.musicbox.onGenerationProgress((id, stage) => seen.push([id, stage]));
      const read = await window.musicbox.generate(path, {}, undefined, 1);
      window.__generationStages = seen;
      return { bytes: read.bytes, success: read.success, seen };
    }, song);
    check(
      stages.success && stages.bytes === 0 && !stages.seen.some(([, stage]) => stage === 'encode'),
      'check prepares a preview without encoding',
    );

    // 4. generate: the file has to exist afterwards, and its size has to match the result.
    const generated = await page.evaluate(
      ([path, target]) => window.musicbox.generate(path, {}, target, 2),
      [song, grant.token],
    );
    check(generated?.success === true, 'generate reported success: ' + (generated?.error || 'no error'));
    check(existsSync(output), 'generate wrote ' + output);
    if (existsSync(output)) {
      const onDisk = statSync(output).size;
      check(
        onDisk === generated.bytes,
        'file on disk is ' + onDisk + ' bytes, result claimed ' + generated.bytes,
      );
      check(onDisk > 0, 'the written file is not empty');
    }
    check(
      (generated?.stats?.noteBlockCount ?? 0) + (generated?.stats?.circuitBlocks ?? 0) > 0,
      'the result reports actual blocks: ' +
        ((generated?.stats?.noteBlockCount ?? 0) + (generated?.stats?.circuitBlocks ?? 0)),
    );

    const exportStages = await page.evaluate(() =>
      window.__generationStages.filter(([id]) => id === 2).map(([, stage]) => stage),
    );
    check(
      exportStages.join(',') === 'encode,write',
      'export reused the checked layout and reported encode/write',
    );

    writeFileSync(output, 'previous export');
    const declined = await chooseOutput(null);
    check(
      declined === null && readFileSync(output, 'utf8') === 'previous export',
      'cancelling Save As leaves an existing file untouched',
    );
    const replacement = await chooseOutput(output);
    const replaced = await page.evaluate(
      ([path, token]) => window.musicbox.generate(path, {}, token),
      [song, replacement.token],
    );
    check(
      replaced?.success === true && statSync(output).size === replaced.bytes,
      'native confirmation authorizes replacement without a second dialog',
    );

    const competingPath = join(work, 'competing.litematic');
    const competing = await chooseOutput(competingPath);
    writeFileSync(competingPath, 'created after the dialog');
    const collision = await page.evaluate(
      ([path, token]) => window.musicbox.generate(path, {}, token),
      [song, competing.token],
    );
    check(
      collision?.chooseOutputAgain === true &&
        readFileSync(competingPath, 'utf8') === 'created after the dialog',
      'a file created after Save As requires a new selection and remains untouched',
    );

    const long = new Midi();
    for (let t = 0; t < 8; t++) {
      const track = long.addTrack();
      for (let i = 0; i < 4000; i++) track.addNote({ midi: 60, ticks: i * 120, duration: 60 });
    }
    const longFile = join(work, 'cancel.mid');
    writeFileSync(longFile, long.toArray());
    const cancelGrant = await chooseOutput(join(work, 'cancel.litematic'));
    const cancelled = await page.evaluate(
      async ([path, token]) => {
        window.musicbox.onGenerationProgress((id, stage) => {
          if (id === 3 && stage === 'layout') void window.musicbox.cancelGeneration(id);
        });
        try {
          await window.musicbox.generate(path, {}, token, 3);
          return false;
        } catch (error) {
          return error.message.includes('任务已取消');
        }
      },
      [longFile, cancelGrant.token],
    );
    check(
      cancelled && !existsSync(join(work, 'cancel.litematic')),
      'cancelling the worker before commit leaves no output',
    );
    const afterCancel = await page.evaluate((path) => window.musicbox.generate(path, {}), song);
    check(afterCancel.success, 'the next check starts a fresh worker after cancellation');

    const mutable = join(work, 'mutable.mid');
    copyFileSync(song, mutable);
    const imported = await page.evaluate((path) => window.musicbox.analyze(path), mutable);
    const beforeChange = await page.evaluate(
      ([path, revision]) => window.musicbox.generate(path, {}, undefined, 4, revision),
      [mutable, imported.sourceRevision],
    );
    check(beforeChange.success && !!imported.sourceRevision, 'check uses the imported MIDI revision');
    writeFileSync(mutable, long.toArray());
    const staleGrant = await chooseOutput(join(work, 'stale.litematic'));
    const stale = await page.evaluate(
      async ([path, token, revision]) => {
        try {
          await window.musicbox.generate(path, {}, token, 5, revision);
          return false;
        } catch (error) {
          return error.message.includes('重新导入');
        }
      },
      [mutable, staleGrant.token, imported.sourceRevision],
    );
    check(stale && !existsSync(join(work, 'stale.litematic')), 'MIDI changed after check cannot be exported');
    const reimported = await page.evaluate((path) => window.musicbox.analyze(path), mutable);
    check(reimported.sourceRevision !== imported.sourceRevision, 'reimport receives the new MIDI revision');

    // 5. Saving the resource pack copies the ZIP bundled by the build.
    const packPath = join(work, 'piano-pack.zip');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, packPath);
    const savedPack = await page.evaluate(() => window.musicbox.saveResourcePack());
    check(
      savedPack === packPath &&
        existsSync(packPath) &&
        readFileSync(packPath).equals(readFileSync(resolve('assets/musicboxmc-piano-pack-1.20.4.zip'))),
      'saveResourcePack copies the verified bundled resource pack',
    );

    // Exercise the current quick-play, editor, review and settings surfaces in the packaged app.
    await page.click('#demo');
    await page.waitForFunction(
      () => {
        const status = document.getElementById('stats')?.textContent || '';
        return status.startsWith('95 音符盒') && !document.getElementById('advanced')?.disabled;
      },
      null,
      { timeout: 15000 },
    );
    check(
      (await page.textContent('#stats')).startsWith('95 音符盒'),
      'the bundled sample imports all 95 note blocks',
    );
    await page.click('#advanced');
    await page.waitForSelector('#pulseInfo[data-verified="true"]', { timeout: 15000 });
    await page.click('#sideReport');
    await page.waitForSelector('#review[open]');
    check(await page.locator('#reviewSave').isEnabled(), 'the current editor reaches the pre-export review');
    await page.click('#reviewCancel');
    await page.click('#mixTop');
    await page.waitForSelector('#mixer[open]');
    await page.click('#tabPrefs');
    check(await page.locator('#autoWire').isChecked(), 'the packaged editor loads generation settings');
    await page.click('#dismiss');

    // 6. windowControl: the frameless title bar's buttons reach the real window.
    await page.evaluate(() => window.musicbox.windowControl('maximize'));
    await page.waitForTimeout(400);
    const maximized = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      return window ? window.isMaximized() : null;
    });
    check(maximized === true, 'windowControl("maximize") maximized the real window');
    await page.evaluate(() => window.musicbox.windowControl('maximize'));
    await page.waitForTimeout(300);

    // 7. Desktop Studio project rescue after deleting original MIDI + sourceRevision enforcement on formal export.
    const rescueMidi = join(work, 'rescue-song.mid');
    const rescueProject = join(work, 'rescued.musicbox');
    const rescueLitematic = join(work, 'rescued.litematic');
    copyFileSync(resolve('test/fixtures/redstone-overture.mid'), rescueMidi);
    await page.click('#return');
    await page.setInputFiles('#file', rescueMidi);
    await page.waitForFunction(
      () =>
        document.getElementById('songLabel')?.textContent === 'rescue-song' &&
        !document.getElementById('advanced')?.hasAttribute('disabled'),
      null,
      { timeout: 15000 },
    );
    await page.click('#advanced');
    await page.waitForSelector('#pulseInfo[data-verified="true"]', { timeout: 15000 });
    await page.locator('#trackList .laneItem').first().click();
    await page.click('#up');
    await page.keyboard.press('Escape');
    check(
      ((await page.textContent('#dirty')) || '').includes('已改 1 音'),
      'desktop studio records note edit before rescue test',
    );

    rmSync(rescueMidi, { force: true });
    await app.evaluate(
      ({ dialog }, [projTarget, litTarget]) => {
        dialog.showSaveDialog = async (_w, opts) => {
          const isProject = opts.filters?.[0]?.extensions?.includes('musicbox');
          return { canceled: false, filePath: isProject ? projTarget : litTarget };
        };
      },
      [rescueProject, rescueLitematic],
    );
    await page.click('#saveProject');
    for (let i = 0; i < 40 && !existsSync(rescueProject); i++) await page.waitForTimeout(100);
    const rescuedOk =
      existsSync(rescueProject) && JSON.parse(readFileSync(rescueProject, 'utf8')).midi?.startsWith('TVRoZA');
    check(rescuedOk, 'desktop .musicbox rescue succeeds after original MIDI is deleted on disk');

    // Formal .litematic export must still enforce sourceRevision and refuse exporting stale source.
    await page.click('#export');
    const reviewVisible = await page.locator('#review[open]').isVisible();
    if (reviewVisible) await page.click('#reviewSave');
    await page.waitForFunction(
      () => {
        const text = document.getElementById('notice')?.textContent || '';
        return text.includes('已变化') || text.includes('重新导入');
      },
      null,
      { timeout: 8000 },
    );
    check(
      !existsSync(rescueLitematic),
      'desktop formal .litematic export still refuses deleted/changed source MIDI',
    );

    // 8. Electron close guard: slow renderer timeout asks explicitly (never force-closes),
    // dirty close prompts once, and saved close exits cleanly with 0 extra prompts.
    if (await page.locator('#back').isVisible()) await page.click('#back');
    await page.locator('#trackList .laneItem').first().click();
    await page.click('#up');
    await page.keyboard.press('Escape');

    await app.evaluate(({ dialog }) => {
      global.__closeDialogs = [];
      dialog.showMessageBox = async (_w, opts) => {
        global.__closeDialogs.push({ title: opts.title, message: opts.message, buttons: opts.buttons });
        return { response: 0, checkboxChecked: false };
      };
    });
    // Simulate a stalled renderer (>350ms) during close request: main must prompt instead of force-closing.
    await Promise.all([
      page.evaluate(() => {
        const until = performance.now() + 550;
        while (performance.now() < until) {
          /* simulate busy long-song layout thread */
        }
      }),
      page.waitForTimeout(30).then(() =>
        app.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0]?.close();
        }),
      ),
    ]);
    await page.waitForTimeout(250);
    const timeoutCheck = await app.evaluate(({ BrowserWindow }) => ({
      dialogs: global.__closeDialogs,
      openWindows: BrowserWindow.getAllWindows().length,
    }));
    check(
      timeoutCheck.openWindows === 1 &&
        timeoutCheck.dialogs.length === 1 &&
        timeoutCheck.dialogs[0].title.includes('无响应'),
      'slow renderer close timeout shows explicit wait/force dialog instead of silently closing',
    );

    // Normal dirty close -> single native unsaved prompt; Cancel keeps window open.
    await app.evaluate(() => {
      global.__closeDialogs = [];
    });
    await page.click('[data-window="close"]');
    await page.waitForTimeout(350);
    const dirtyCheck = await app.evaluate(({ BrowserWindow }) => ({
      dialogs: global.__closeDialogs,
      openWindows: BrowserWindow.getAllWindows().length,
    }));
    check(
      dirtyCheck.openWindows === 1 &&
        dirtyCheck.dialogs.length === 1 &&
        dirtyCheck.dialogs[0].title === '未保存的修改',
      'dirty desktop close prompts once and Cancel keeps window open',
    );

    // 9. No uncaught renderer errors before clean exit.
    await page.waitForTimeout(150);
    check(
      errors.length === 0,
      'no uncaught errors in the renderer' + (errors.length ? ': ' + errors[0] : ''),
    );

    // Save project, then close -> exits immediately with 0 extra prompts.
    const finalProject = join(work, 'final-saved.musicbox');
    await app.evaluate(({ dialog }, target) => {
      global.__closeDialogs = [];
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    }, finalProject);
    await page.click('#saveProject');
    for (let i = 0; i < 40 && !existsSync(finalProject); i++) await page.waitForTimeout(100);
    await Promise.all([page.waitForEvent('close', { timeout: 5000 }), page.click('[data-window="close"]')]);
    const cleanDialogs = await app.evaluate(() => global.__closeDialogs.length);
    check(cleanDialogs === 0, 'saved desktop close exits immediately with 0 extra prompts');
  } finally {
    await app.close();
    rmSync(work, { recursive: true, force: true });
  }

  console.log(problems.length ? '\n' + problems.length + ' checks failed' : '\nall checks passed');
  process.exitCode = problems.length ? 1 : 0;
}

module.exports = { resolveSmokeLaunch, runSmoke };

if (require.main === module) {
  runSmoke().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
