import {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  net,
  protocol,
  shell,
  type IpcMainInvokeEvent,
} from 'electron';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyFileSync, existsSync, lstatSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { allowedExternalUrl } from './externalLink';
import type { GenerateOptions, GenerationStage } from './types';
import { SongTasks } from './songTasks';
import { StudioFiles } from './studioFiles';
import { sourceRevision } from './sourceRevision';
import { describeCoreError } from './messages';
import { resolveRendererPath } from './rendererPath';
import {
  grantOutput,
  normalizeFileName,
  OutputSelectionChanged,
  resolveOutput,
  writeSelectedOutput,
} from './outputPaths';
import { handleFatalException } from './fatal';
import { mergePreferences, readPreferences, writePreferences, type Preferences } from './preferences';

/**
 * Where the app keeps its profile (cache, local storage, session data).
 *
 * An unpackaged run (`electron dist/src/main/index.js`) calls itself "Electron", so
 * `userData` defaults to `%APPDATA%\Electron` - the folder every other unpackaged
 * Electron app on the machine uses. Two copies then cannot both own the cache
 * directory: the second one logs "Unable to move the cache: access denied (0x5)" on
 * every start, and both write the same local storage, where a setting changed in one
 * window is invisible in the other. The development build gets a profile of its own;
 * the packaged application keeps `%APPDATA%\MusicboxMC`.
 *
 * `MUSICBOXMC_USER_DATA` overrides both, so a scripted launch (`npm run smoke`,
 * `verify:about`) never fights the window a developer already has open.
 */
const userDataOverride = process.env.MUSICBOXMC_USER_DATA;
if (userDataOverride) {
  app.setPath('userData', userDataOverride);
} else if (!app.isPackaged) {
  app.setPath('userData', join(app.getPath('appData'), 'MusicboxMC-dev'));
}

/**
 * Static asset resolution. The build output layout is dist/src/main/index.js,
 * i.e. __dirname = <root>/dist/src/main, so a single ".." goes back to <root>/dist/src.
 */
const RENDERER_DIR = join(__dirname, '..', 'renderer');
const RENDERER_URL = 'app://musicbox/index.html';
const ASSETS_DIR = join(__dirname, '..', 'assets');

/**
 * The companion resource pack, bundled so the user never has to find it online.
 *
 * It is small (about 50 KB) and the app only copies it out on request; the generator
 * itself does not read it.
 */
const RESOURCE_PACK_FILE = join(ASSETS_DIR, 'musicboxmc-piano-pack-1.20.4.zip');
const PRELOAD_FILE = join(__dirname, '..', 'preload', 'index.js');
const BUNDLED_ICON_FILE = join(ASSETS_DIR, 'icon.png');
const ICON_FILE = existsSync(BUNDLED_ICON_FILE)
  ? BUNDLED_ICON_FILE
  : join(__dirname, '..', '..', '..', 'assets', 'icon.png');

/**
 * Remembered settings, read once and written back on change.
 *
 * The file sits in `userData`, which the block above may have redirected to a
 * development profile, so the path is resolved on first use rather than at import time.
 */
let cachedPreferences: Preferences | null = null;

function preferences(): Preferences {
  cachedPreferences ??= readPreferences(join(app.getPath('userData'), 'preferences.json'));
  return cachedPreferences;
}

function savePreferences(patch: unknown): Preferences & { persisted: boolean } {
  const next = mergePreferences(preferences(), patch);
  cachedPreferences = next;
  const persisted = writePreferences(join(app.getPath('userData'), 'preferences.json'), next);
  return { ...next, persisted };
}

/**
 * The renderer is served over a custom `app://` scheme instead of `file://`.
 *
 * Chromium refuses to load ES module scripts from `file://` because the page has
 * an opaque origin, so a renderer split into modules cannot run that way. Marking
 * the scheme as standard and secure makes module loading work exactly like it does
 * over HTTP, and it keeps the renderer off the file system at the same time.
 *
 * This has to be registered before the app is ready.
 */
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

/** Serve the renderer directory over `app://`, refusing anything outside it. */
function serveRenderer(): void {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    const target = url.host === 'musicbox' ? resolveRendererPath(RENDERER_DIR, url.pathname) : null;
    if (target === null) {
      return new Response('forbidden', { status: 403 });
    }
    const response = await net.fetch(pathToFileURL(target).toString());
    const headers = new Headers(response.headers);
    headers.set(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    );
    return new Response(response.body, { status: response.status, headers });
  });
}

let win: BrowserWindow | null = null;
let closeGuardReady = false;
let closingConfirmed = false;
let closePromptOpen = false;
let awaitingCloseReply = false;
let closeGuardTimer: NodeJS.Timeout | null = null;
const CLOSE_REPLY_TIMEOUT_MS = (() => {
  const raw = Number(process.env.MUSICBOXMC_CLOSE_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 50 ? raw : 3000;
})();
const songTasks = new SongTasks();
const generationJobs = new Map<number, { id?: number; controller: AbortController }>();

function clearCloseGuardTimer(): void {
  if (closeGuardTimer) {
    clearTimeout(closeGuardTimer);
    closeGuardTimer = null;
  }
}

async function confirmWindowClose(target: BrowserWindow, options: Electron.MessageBoxOptions): Promise<void> {
  try {
    const res = await dialog.showMessageBox(target, options);
    if (res.response === 1 && win === target && !target.isDestroyed()) {
      closingConfirmed = true;
      closePromptOpen = false;
      target.close();
      return;
    }
  } finally {
    if (!closingConfirmed) closePromptOpen = false;
  }
}

app.on('before-quit', () => songTasks.close());

function logToRenderer(line: string): void {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('app:log', line);
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'MusicboxMC',
    icon: ICON_FILE,
    backgroundColor: '#f5f5f2',
    autoHideMenuBar: true,
    // The renderer draws its own title bar, including the window buttons, so the native
    // frame would be a second one above it. The drag region is declared in its CSS.
    frame: false,
    webPreferences: {
      preload: PRELOAD_FILE,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const senderId = win.webContents.id;
  closeGuardReady = false;
  closingConfirmed = false;
  closePromptOpen = false;
  awaitingCloseReply = false;
  clearCloseGuardTimer();
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('did-start-navigation', (_event, _url, _isInPlace, isMainFrame) => {
    if (isMainFrame) {
      clearCloseGuardTimer();
      closeGuardReady = false;
      closePromptOpen = false;
      awaitingCloseReply = false;
    }
  });
  win.webContents.on('render-process-gone', () => {
    clearCloseGuardTimer();
    closeGuardReady = false;
    closePromptOpen = false;
    awaitingCloseReply = false;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  void win.loadURL(RENDERER_URL);

  win.on('close', (event) => {
    if (
      closingConfirmed ||
      !closeGuardReady ||
      !win ||
      win.isDestroyed() ||
      win.webContents.isDestroyed() ||
      win.webContents.isCrashed()
    ) {
      return;
    }
    event.preventDefault();
    if (closePromptOpen) return;
    closePromptOpen = true;
    awaitingCloseReply = true;
    const target = win;
    closeGuardTimer = setTimeout(() => {
      closeGuardTimer = null;
      if (!awaitingCloseReply || win !== target || target.isDestroyed()) return;
      awaitingCloseReply = false;
      // Never auto-close when the renderer is busy (e.g. reflowing a long song):
      // ask explicitly so unsaved edits cannot be silently discarded.
      void confirmWindowClose(target, {
        type: 'warning',
        title: '页面正在处理或暂时无响应',
        message: '暂时无法确认是否存在未保存的修改',
        detail: '强行关闭可能会丢失未保存的编辑。建议先点击「继续等待」，待处理完成后再保存或关闭。',
        buttons: ['继续等待', '强行关闭'],
        defaultId: 0,
        cancelId: 0,
      });
    }, CLOSE_REPLY_TIMEOUT_MS);
    win.webContents.send('window:close-request');
  });

  win.on('closed', () => {
    clearCloseGuardTimer();
    closeGuardReady = false;
    closePromptOpen = false;
    awaitingCloseReply = false;
    closingConfirmed = false;
    generationJobs.get(senderId)?.controller.abort();
    win = null;
  });
}

/** Paths from the renderer process must be real files, not arbitrary path strings. */
function assertFile(path: unknown): string {
  if (typeof path !== 'string' || path.length === 0) throw new Error('缺少文件路径');
  const absolute = resolve(path);
  const stat = statSync(absolute, { throwIfNoEntry: false });
  if (!stat) throw new Error(`文件不存在：${path}`);
  if (!stat.isFile()) throw new Error('请选择 MIDI 文件，当前路径是文件夹或其它类型。');
  return absolute;
}

function localShellPath(path: unknown): path is string {
  return typeof path === 'string' && isAbsolute(path) && !/^[\\/]{2}/.test(path);
}

function registerIpc(): void {
  const studio = new StudioFiles();
  const savedPaths = new Set<string>();
  const rememberSavedPath = (path: string): void => {
    savedPaths.add(path);
    if (savedPaths.size > 64) savedPaths.delete(savedPaths.values().next().value!);
  };
  const isSavedLocalFile = (path: unknown): path is string =>
    localShellPath(path) &&
    savedPaths.has(path) &&
    lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;

  const isMainSender = (event: { sender: Electron.WebContents; senderFrame: Electron.WebFrameMain | null }) =>
    Boolean(
      win &&
      !win.isDestroyed() &&
      event.sender === win.webContents &&
      event.senderFrame === event.sender.mainFrame &&
      event.senderFrame?.url === RENDERER_URL,
    );

  ipcMain.on('window:guard-ready', (event) => {
    if (isMainSender(event)) closeGuardReady = true;
  });

  ipcMain.on('window:close-reply', async (event, decision: unknown) => {
    if (!isMainSender(event) || !awaitingCloseReply || !win || win.isDestroyed()) return;
    awaitingCloseReply = false;
    clearCloseGuardTimer();
    if (decision === 'close') {
      closingConfirmed = true;
      closePromptOpen = false;
      win.close();
      return;
    }
    if (decision === 'ask') {
      await confirmWindowClose(win, {
        type: 'warning',
        title: '未保存的修改',
        message: '当前乐谱有未保存的修改',
        detail: '关闭窗口会丢失未保存的编辑。你可以先取消，然后按 Ctrl+S 保存 .musicbox 工程。',
        buttons: ['取消', '放弃修改并关闭'],
        defaultId: 0,
        cancelId: 0,
      });
      return;
    }
    closePromptOpen = false;
  });

  const handle = <Args extends unknown[], Result>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: Args) => Result,
  ): void => {
    ipcMain.handle(channel, (event, ...args: Args) => {
      if (!isMainSender(event)) {
        throw new Error('无法验证此应用请求的来源。');
      }
      return listener(event, ...args);
    });
  };

  handle('dialog:choose-midi', async () => {
    if (!win || win.isDestroyed()) return null;
    const res = await dialog.showOpenDialog(win, {
      title: '选择 MIDI 文件',
      properties: ['openFile'],
      filters: [
        { name: 'MIDI', extensions: ['mid', 'midi'] },
        { name: '全部文件', extensions: ['*'] },
      ],
    });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0]!;
  });

  // The same revision checks apply to the built-in score as to a chosen file.
  // The revision guard needs real, stable filesystem metadata across main and worker threads.
  const demoPath = () =>
    assertFile(join(app.isPackaged ? process.resourcesPath : ASSETS_DIR, 'redstone-overture.mid'));
  handle('song:demo-path', demoPath);
  handle('studio:demo', () => {
    const path = demoPath();
    const token = studio.register(path);
    const bytes = Uint8Array.from(readFileSync(path));
    studio.verify(token);
    return { token, bytes };
  });
  handle('studio:bind', (_event, path: unknown) => studio.register(assertFile(path)));
  handle('studio:check', (_event, token: unknown) => studio.verify(token));
  handle('studio:project', async (_event, name: unknown, bytes: unknown) => {
    if (!win || win.isDestroyed()) return null;
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.length > 80 * 1024 * 1024 ||
      bytes.length < 32 ||
      !Buffer.from(bytes.subarray(0, 48)).toString().startsWith('{"format":"MusicboxMC","version":')
    ) {
      throw new Error('工程数据无效。');
    }
    const label =
      typeof name === 'string'
        ? basename(name)
            .replace(/\.musicbox$/i, '')
            .slice(0, 150)
        : '未命名乐谱';
    const picked = await dialog.showSaveDialog(win, {
      title: '另存为 MusicboxMC 工程',
      defaultPath: label + '.musicbox',
      filters: [{ name: 'MusicboxMC 工程', extensions: ['musicbox'] }],
    });
    if (picked.canceled || !picked.filePath) return null;
    if (!picked.filePath.toLowerCase().endsWith('.musicbox'))
      throw new Error('请选择 .musicbox 工程文件名。');
    const grant = grantOutput(picked.filePath);
    writeSelectedOutput(resolveOutput(grant.token)!, bytes);
    return grant.path;
  });
  handle('studio:save', (_event, token: unknown, grant: unknown, bytes: unknown) => {
    const path = studio.save(token, grant, bytes);
    rememberSavedPath(path);
    return path;
  });

  // Hand the user a copy of the bundled resource pack. Nothing else reads it.
  handle('dialog:save-resource-pack', async () => {
    if (!existsSync(RESOURCE_PACK_FILE)) {
      throw new Error('安装包内的资源包缺失，请重新安装或从 Release 下载');
    }
    if (!win || win.isDestroyed()) return null;
    const res = await dialog.showSaveDialog(win, {
      title: '保存配套资源包',
      defaultPath: basename(RESOURCE_PACK_FILE),
      filters: [{ name: 'Minecraft 资源包', extensions: ['zip'] }],
    });
    if (res.canceled || !res.filePath) return null;
    copyFileSync(RESOURCE_PACK_FILE, res.filePath);
    rememberSavedPath(res.filePath);
    return res.filePath;
  });

  handle('song:analyze', async (_e, path: unknown) => {
    try {
      return await songTasks.run('analyze', assertFile(path));
    } catch (error) {
      throw new Error('解析失败：' + describeCoreError(error), { cause: error });
    }
  });

  handle(
    'song:generate',
    async (event, path: unknown, options: unknown, target: unknown, id: unknown, revision: unknown) => {
      const senderId = event.sender.id;
      if (generationJobs.has(senderId)) throw new Error('已有生成任务正在运行');
      const job = {
        id: typeof id === 'number' && Number.isSafeInteger(id) ? id : undefined,
        controller: new AbortController(),
      };
      const { signal } = job.controller;
      const progress = (stage: GenerationStage): void => {
        if (job.id !== undefined && !event.sender.isDestroyed()) {
          event.sender.send('song:progress', job.id, stage);
        }
      };
      generationJobs.set(senderId, job);
      try {
        const file = assertFile(path);
        const rawOptions = (options ?? {}) as GenerateOptions;
        const expected = typeof revision === 'string' ? revision : undefined;
        if (target === undefined || target === null) {
          return await songTasks.run('check', file, rawOptions, signal, progress, expected);
        }
        const output = resolveOutput(target);
        if (!output) throw new Error('保存位置授权无效或已过期，请重新选择保存位置。');
        const { result, buffer } = await songTasks.run(
          'export',
          file,
          rawOptions,
          signal,
          progress,
          expected,
        );
        if (!result.success || buffer === null) return result;

        signal.throwIfAborted();
        sourceRevision(file, result.sourceRevision);
        progress('write');
        try {
          writeSelectedOutput(output, buffer);
          rememberSavedPath(output.path);
        } catch (error) {
          if (!(error instanceof OutputSelectionChanged)) throw error;
          return { ...result, success: false, chooseOutputAgain: true, error: error.message };
        }
        return { ...result, outputPath: output.path };
      } catch (error) {
        if (signal.aborted) throw new Error('任务已取消', { cause: error });
        throw new Error('生成失败：' + describeCoreError(error), { cause: error });
      } finally {
        generationJobs.delete(senderId);
      }
    },
  );

  handle('song:cancel', (event, id: unknown) => {
    const job = generationJobs.get(event.sender.id);
    if (job && typeof id === 'number' && job.id === id) job.controller.abort();
  });

  handle('song:measure', async (_e, path: unknown, options: unknown, revision: unknown) => {
    try {
      return await songTasks.run(
        'measure',
        assertFile(path),
        (options ?? {}) as GenerateOptions,
        undefined,
        undefined,
        typeof revision === 'string' ? revision : undefined,
      );
    } catch (error) {
      throw new Error('测量失败：' + describeCoreError(error), { cause: error });
    }
  });

  handle('song:plan', async (_e, path: unknown, options: unknown, revision: unknown) => {
    try {
      return await songTasks.run(
        'plan',
        assertFile(path),
        (options ?? {}) as GenerateOptions,
        undefined,
        undefined,
        typeof revision === 'string' ? revision : undefined,
      );
    } catch (error) {
      throw new Error('智能推荐失败：' + describeCoreError(error), { cause: error });
    }
  });

  handle('dialog:choose-output', async (_e, suggestion: unknown) => {
    if (!win || win.isDestroyed()) return null;
    const name = (typeof suggestion === 'string' && normalizeFileName(suggestion)) || 'Musicbox.litematic';
    const remembered = preferences().lastOutputDir;
    const picked = await dialog.showSaveDialog(win, {
      title: '保存投影',
      defaultPath: remembered ? join(remembered, name) : name,
      filters: [{ name: 'Litematica 投影', extensions: ['litematic'] }],
      properties: ['showOverwriteConfirmation'],
    });
    if (picked.canceled || !picked.filePath) return null;
    const grant = grantOutput(picked.filePath);
    const { persisted } = savePreferences({ lastOutputDir: dirname(grant.path) });
    return { ...grant, preferencesPersisted: persisted };
  });

  /**
   * The two remembered settings.
   *
   * Kept out of the window's local storage because the main process needs the folder
   * before the renderer exists, and because the resource-pack reminder has to survive a
   * reinstall of the window's storage.
   */
  handle('prefs:get', () => preferences());
  handle('prefs:set', (_e, patch: unknown) => savePreferences(patch));

  /**
   * The application's own version.
   *
   * `app.getVersion()` falls back to Electron's version when the app is not packaged, which
   * is how the About section ended up reporting 33.4.11. The manifest is readable at
   * `app.getAppPath()` in both cases, so the version is taken from there.
   */
  function appVersion(): string {
    // Two candidates: the app path Electron works out, and the project root relative to this
    // compiled file. Running `electron dist/src/main/index.js` does not always give the first
    // one the right answer, because the manifest's `main` points at a different entry.
    const candidates = [
      join(app.getAppPath(), 'package.json'),
      join(__dirname, '..', '..', '..', 'package.json'),
    ];
    for (const candidate of candidates) {
      try {
        const manifest = JSON.parse(readFileSync(candidate, 'utf8'));
        if (typeof manifest.version === 'string' && manifest.version) return manifest.version;
      } catch {
        // Try the next candidate.
      }
    }
    return app.getVersion();
  }

  /**
   * What the About section shows.
   *
   * The version comes from the app itself, so a packaged build cannot disagree with it.
   * The rest is constant: these are the values a GPL project has to state. `package.json`
   * is included in the packaged app, but only `appVersion()` reads it.
   */
  handle('app:info', () => ({
    name: 'MusicboxMC',
    version: appVersion(),
    license: 'GPL-3.0-only',
    repository: 'https://github.com/xingtuan416/MusicboxMC',
    author: 'xingtuan416',
  }));

  /**
   * Runtime versions and paths, for the developer panel.
   *
   * The packaged app bundles its own runtime, so these numbers are the only place the
   * difference between "works here" and "works on the user's machine" can be seen.
   */
  handle('app:versions', () => ({
    app: appVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node,
    v8: process.versions.v8 ?? '',
    appPath: app.getAppPath(),
    packaged: app.isPackaged,
  }));

  /**
   * Write a diagnostics report the developer built in the renderer.
   *
   * It is a text file the user chose the location for, capped in size, and nothing in the
   * generator reads it back. The path never becomes an authorized output directory.
   */
  handle('dev:save-report', async (_e, content: unknown, suggested: unknown) => {
    if (typeof content !== 'string' || content.length === 0) throw new Error('诊断内容为空');
    if (content.length > 8_000_000) throw new Error('诊断内容过大（超过 8 MB）');
    if (!win || win.isDestroyed()) return null;
    const res = await dialog.showSaveDialog(win, {
      title: '保存诊断报告',
      defaultPath:
        typeof suggested === 'string' && suggested.length > 0
          ? basename(suggested)
          : 'musicboxmc-diagnostics.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return null;
    writeFileSync(res.filePath, content, 'utf8');
    return res.filePath;
  });

  // The window is frameless, so the renderer's own buttons drive these.
  handle('window:control', (_e, action: unknown) => {
    if (!win || win.isDestroyed()) return;
    if (action === 'minimize') {
      win.minimize();
    } else if (action === 'maximize') {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else if (action === 'close') {
      win.close();
    }
  });

  handle('shell:reveal', (_e, path: unknown) => {
    if (isSavedLocalFile(path)) shell.showItemInFolder(path);
  });

  handle('shell:open', async (_e, path: unknown) => {
    if (typeof path !== 'string') return;
    // A URL is not a path: `openPath` would refuse it and the click would do nothing, which
    // is exactly what the repository link in the About section did.
    if (/^https?:\/\//i.test(path)) {
      const target = allowedExternalUrl(path);
      if (target) await shell.openExternal(target);
      return;
    }
    // The renderer only needs to open generated schematics. Do not turn an arbitrary
    // renderer-supplied path into "run this with the system handler".
    if (!isSavedLocalFile(path) || !path.toLowerCase().endsWith('.litematic')) return;
    const err = await shell.openPath(path);
    if (err) throw new Error(err);
  });
}

/**
 * One window per profile.
 *
 * Starting the app twice used to start two copies against one profile - the cache
 * warnings above, plus two windows whose local storage silently overwrote each
 * other. The second launch now focuses the window that is already open.
 */
const ownsProfile = app.requestSingleInstanceLock();
// `app.quit()` before ready exits with a Windows breakpoint status; `app.exit(0)` is the
// documented way to stop a second instance that never created a window.
if (!ownsProfile) app.exit(0);

app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  // Another copy owns this profile and already shows the window: stay out of its way.
  if (!ownsProfile) return;
  // The renderer owns the application chrome; keep Electron's native File/Edit menu hidden.
  Menu.setApplicationMenu(null);
  serveRenderer();
  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

process.on('uncaughtException', (error) => {
  handleFatalException(error, {
    notify: logToRenderer,
    showError: (title, content) => dialog.showErrorBox(title, content),
    exit: (code) => app.exit(code),
  });
});
