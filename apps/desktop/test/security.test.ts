import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allowsRendererPermission, buildCsp, isAppUrl } from '../src/main/security.js';
import { resolveAppFile } from '../src/main/static-server.js';

describe('CSP', () => {
  it('is strict: no eval, no remote origins, no inline scripts', () => {
    const csp = buildCsp();
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(csp).not.toMatch(/https?:|\*/);
  });
});

describe('renderer permissions', () => {
  it('allows clipboard writes only from the main app frame', () => {
    const url = 'bf-app://app/index.html';
    expect(allowsRendererPermission('clipboard-sanitized-write', true, url)).toBe(true);
    expect(allowsRendererPermission('clipboard-sanitized-write', false, url)).toBe(false);
    expect(allowsRendererPermission('clipboard-sanitized-write', true, 'https://other.example/')).toBe(false);
    expect(allowsRendererPermission('clipboard-read', true, url)).toBe(false);
  });
});

describe('navigation / static serving', () => {
  it('only the app origin is trusted', () => {
    expect(isAppUrl('bf-app://app/index.html')).toBe(true);
    expect(isAppUrl('https://evil.example/')).toBe(false);
    expect(isAppUrl('file:///etc/passwd')).toBe(false);
    expect(isAppUrl('bf-app://evil/index.html')).toBe(false);
    expect(isAppUrl('not a url')).toBe(false);
  });

  it('serves inside the root and blocks traversal', () => {
    const root = '/srv/renderer';
    expect(resolveAppFile(root, 'bf-app://app/')).toBe(resolve(root, 'index.html'));
    expect(resolveAppFile(root, 'bf-app://app/main-ABC.js')).toBe(resolve(root, 'main-ABC.js'));
    expect(resolveAppFile(root, 'bf-app://app/..%2F..%2Fetc%2Fpasswd')).toBeNull();
    // A URL já normaliza "%2e%2e/" e o resultado nunca sai da raiz.
    expect(resolveAppFile(root, 'bf-app://app/%2e%2e/secret')).toBe(resolve(root, 'secret'));
  });
});
