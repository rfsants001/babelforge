import { describe, expect, it } from 'vitest';
import { newMember, pack, readText } from '../src/archive.js';
import { guiLocations, mirrorCaptions } from '../src/gui.js';

function menu(s: string, ext = 'int') {
  return newMember('Gui.' + ext, Buffer.from('\ufeff' + s, 'utf16le'), true);
}

describe('localized host menu aliases', () => {
  it('copies only a unique changed caption confirmed by independent layouts, preserving target keys', () => {
    const ref = '[Menu]\r\nTitle=Reference\r\nTwice=Reference\r\nExit=Reference\r\n';
    const a = guiLocations(pack([menu(ref + 'Other=Foreign\r\n', 'fra')]), false);
    const b = guiLocations(pack([menu(ref, 'ita')]), false);
    const source = '[Menu]\r\nExit=End\r\n[Child]\r\nTitle=Start\r\nTwice=One\r\nTwice=Two\r\nOther=More\r\n';
    const rendered = '[Menu]\r\nExit=Fim\r\n[Child]\r\nTitle=Começar\r\nTwice=Um\r\nTwice=Dois\r\nOther=Mais\r\n';
    const out = menu(rendered);
    mirrorCaptions(menu(source), out, [a]);
    expect(readText(out.data).text).toBe(rendered);
    mirrorCaptions(menu(source), out, [a, b]);
    expect(readText(out.data).text).toBe(rendered.replace('Exit=Fim', 'Title=Começar\r\nExit=Fim'));
    const untouched = menu(source);
    mirrorCaptions(menu(source), untouched, [a, b]);
    expect(readText(untouched.data).text).toBe(source);
  });
});
