import { join } from 'node:path';
import { BrowserWindow, app, ipcMain, protocol, safeStorage, session } from 'electron';
import { WIRE_EVENT_PREFIX, WIRE_INVOKE } from '../shared/allowlist.js';
import { MockCoreService } from './ipc/mock-core.js';
import { createRouter } from './ipc/router.js';
import { APP_ORIGIN, APP_SCHEME, buildCsp, isAppUrl } from './security.js';
import { SecretStore } from './secrets.js';
import { serveAppFile } from './static-server.js';

const BACKGROUND = '#0f1115';
const rendererRoot = join(__dirname, '..', 'renderer');

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let mainWindow: BrowserWindow | null = null;

function emitToRenderer(event: string, payload: unknown): void {
  mainWindow?.webContents.send(WIRE_EVENT_PREFIX + event, payload);
}

function hardenSession(): void {
  const ses = session.defaultSession;
  // Cinto e suspensório: CSP também por header em qualquer resposta que passe pela sessão.
  ses.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [buildCsp()] } });
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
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

app.whenReady().then(() => {
  hardenSession();

  // Cofre pronto para as keys dos providers (consumido pelo core real na T-035b).
  void SecretStore.inDir(app.getPath('userData'), safeStorage);

  const core = new MockCoreService(emitToRenderer);
  const dispatch = createRouter(core.handlers);

  ipcMain.handle(WIRE_INVOKE, (event, channel: unknown, payload: unknown) => {
    const url = event.senderFrame?.url ?? '';
    if (!isAppUrl(url)) throw new Error('IPC rejected: untrusted sender');
    return dispatch(channel, payload);
  });

  app.on('before-quit', () => core.dispose());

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
