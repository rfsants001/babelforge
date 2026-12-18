import type { RetroFileKind } from './ipc/retro-workspace.js';
import { join } from 'node:path';
import { IpcEventChannels } from '@babelforge/contracts';
import { BrowserWindow, app, dialog, ipcMain, protocol, safeStorage, session } from 'electron';
import { WIRE_EVENT_PREFIX, WIRE_INVOKE } from '../shared/allowlist.js';
import { MockCoreService } from './ipc/mock-core.js';
import { RealCore } from './ipc/real-core.js';
import { createRouter, type HandlerMap } from './ipc/router.js';
import { offerProfileUpgrade, reportStartupFailure } from './profile-upgrade.js';
import { createProviderFactory, type ProviderConfig } from '@babelforge/runtime';
import { AiSettings } from './ai-settings.js';
import { openAppRuntime } from './real-runtime.js';
import { APP_ORIGIN, APP_SCHEME, allowsRendererPermission, buildCsp, isAppUrl } from './security.js';
import { SecretStore } from './secrets.js';
import { serveAppFile } from './static-server.js';
import { mockReviewFixIds, packagedTools, shouldMockProvider, shouldUseMockCore } from './tools.js';

const BACKGROUND = '#0f1115';
const rendererRoot = join(__dirname, '..', 'renderer');

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let mainWindow: BrowserWindow | null = null;

function emitToRenderer(event: string, payload: unknown): void {
  // Só eventos do contrato, com payload válido, chegam ao renderer.
  const spec = Object.hasOwn(IpcEventChannels, event) ? IpcEventChannels[event as keyof typeof IpcEventChannels] : undefined;
  if (!spec?.safeParse(payload).success) return;
  mainWindow?.webContents.send(WIRE_EVENT_PREFIX + event, payload);
}

function hardenSession(): void {
  const ses = session.defaultSession;
  // Cinto e suspensório: CSP também por header em qualquer resposta que passe pela sessão.
  ses.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [buildCsp()] } });
  });
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(wc === mainWindow?.webContents && allowsRendererPermission(permission, details.isMainFrame, details.requestingUrl));
  });
  ses.setPermissionCheckHandler((wc, permission, origin, details) =>
    wc === mainWindow?.webContents && allowsRendererPermission(permission, details.isMainFrame, details.requestingUrl ?? origin));
  ses.protocol.handle(APP_SCHEME, (req) => serveAppFile(rendererRoot, req.url));
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: BACKGROUND,
    title: 'Babelforge',
    webPreferences: {
      preload: join(__dirname, '..', 'preload', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    },
  });

  win.once('ready-to-show', () => win.show());
  win.setMenuBarVisibility(false);

  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  wc.on('will-redirect', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  wc.on('will-attach-webview', (event) => event.preventDefault());

  void win.loadURL(`${APP_ORIGIN}/index.html`);
  return win;
}

app.enableSandbox();

async function pickFolder(title?: string): Promise<string | null> {
  const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'], ...(title ? { title } : {}) };
  const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
  return res.canceled || res.filePaths[0] === undefined ? null : res.filePaths[0];
}

async function pickRetroFile(kind: RetroFileKind): Promise<string | null> {
  const filters: Electron.FileFilter[] = kind === 'image'
    ? [{ name: 'ROM / Disc image', extensions: ['nes', 'sfc', 'smc', 'md', 'gen', 'bin', 'z64', 'v64', 'n64', 'iso', 'img', 'cue', 'gb', 'gbc', 'gba'] }]
    : kind === 'profile' ? [{ name: 'Babelforge profile', extensions: ['json'] }]
      : process.platform === 'win32' ? [{ name: 'Emulator executable', extensions: ['exe'] }] : [];
  const opts: Electron.OpenDialogOptions = { properties: ['openFile'], filters };
  const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
  return res.canceled ? null : res.filePaths[0] ?? null;
}

/** Core real (pipeline + SQLite); o mock só existe em dev/teste com BF_MOCK_CORE=1. */
async function createCore(): Promise<{ handlers: HandlerMap; dispose(): void | Promise<void> }> {
  if (shouldUseMockCore(process.env, app.isPackaged)) return new MockCoreService(emitToRenderer);

  const dataDir = app.getPath('userData');
  const secrets = SecretStore.inDir(dataDir, safeStorage);
  const mock = { reviewFixIds: mockReviewFixIds(process.env, app.isPackaged) };
  // A factory é trocada quando a pessoa salva outra IA na tela de configurações; vale a partir do próximo job.
  let factory = createProviderFactory({ mock });
  const ai = new AiSettings({
    dataDir,
    secrets,
    env: process.env,
    onChange: (config: ProviderConfig) => {
      factory = createProviderFactory({ ...config, mock });
    },
  });
  // Sem cofre (ou sem key salva) o provider simplesmente roda sem key (ex.: Ollama local).
  factory = createProviderFactory({ ...(await ai.providerConfig()), mock });
  const { runtime, tools } = openAppRuntime({
    dataDir,
    tools: packagedTools(process.resourcesPath, app.isPackaged),
    providerFactory: (id) => factory(id),
    mockProvider: shouldMockProvider(process.env, app.isPackaged),
  });
  return new RealCore({ runtime, tools, dataDir, emit: emitToRenderer, pickFolder, pickRetroFile, ai });
}

app.whenReady().then(async () => {
  hardenSession();

  let core: Awaited<ReturnType<typeof createCore>>;
  try {
    if (!shouldUseMockCore(process.env, app.isPackaged) && !await offerProfileUpgrade(pickFolder)) {
      app.quit();
      return;
    }
    core = await createCore();
  } catch (error) {
    await reportStartupFailure(error);
    app.quit();
    return;
  }
  const dispatch = createRouter(core.handlers);

  ipcMain.handle(WIRE_INVOKE, (event, channel: unknown, payload: unknown) => {
    const url = event.senderFrame?.url ?? '';
    if (!isAppUrl(url)) throw new Error('IPC rejected: untrusted sender');
    return dispatch(channel, payload);
  });

  let shutdown: 'idle' | 'stopping' | 'done' = 'idle';
  app.on('before-quit', (event) => {
    if (shutdown === 'done') return;
    event.preventDefault();
    if (shutdown === 'stopping') return;
    shutdown = 'stopping';
    void Promise.resolve().then(() => core.dispose()).catch(() => undefined).finally(() => {
      shutdown = 'done';
      app.quit();
    });
  });

  mainWindow = createWindow();
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Defesa extra: nenhuma webContents criada depois pode abrir janelas ou navegar para fora.
app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});
