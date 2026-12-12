/** Esquema e host do protocolo privilegiado que serve o renderer empacotado. */
export const APP_SCHEME = 'bf-app';
export const APP_ORIGIN = `${APP_SCHEME}://app`;

/**
 * CSP estrita. `style-src 'unsafe-inline'` é necessário porque o Angular injeta
 * estilos de componente via <style>; scripts continuam restritos a 'self' (sem eval, sem inline).
 */
export function buildCsp(): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join('; ');
}

/** Só o próprio app pode ser navegado/ser origem de IPC. */
export function isAppUrl(url: string): boolean {
  try {
    // `origin` é "null" para esquemas não-especiais no Node: compara protocolo + host.
    const u = new URL(url);
    return u.protocol === `${APP_SCHEME}:` && u.host === 'app';
  } catch {
    return false;
  }
}

/** Permite escrita sanitizada na área de transferência somente pela página principal do app. */
export function allowsRendererPermission(permission: string, isMainFrame: boolean, url: string): boolean {
  return permission === 'clipboard-sanitized-write' && isMainFrame && isAppUrl(url);
}
