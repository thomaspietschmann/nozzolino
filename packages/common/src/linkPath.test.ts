import { describe, it, expect } from 'vitest';
import {
  decodeLinkPath,
  encodeLinkPath,
  isAndroidFileLink,
  resolveLinkTarget,
  rewriteLinkDestinations,
} from './linkPath.js';

describe('encodeLinkPath', () => {
  it('encodes only what breaks a Markdown destination and round-trips', () => {
    const path = 'Über mich (alt)/100% #1?.png';
    expect(encodeLinkPath(path)).toBe('Über%20mich%20%28alt%29/100%25%20%231%3F.png');
    expect(decodeLinkPath(encodeLinkPath(path))).toBe(path);
  });

  it('keeps malformed escapes instead of throwing', () => {
    expect(decodeLinkPath('100%.png')).toBe('100%.png');
  });
});

describe('resolveLinkTarget', () => {
  it.each([
    ['Note.md', 'files/a%20b.pdf', { kind: 'vault', path: 'files/a b.pdf' }],
    ['sub/Note.md', 'Note/x.png', { kind: 'vault', path: 'sub/Note/x.png' }],
    ['sub/Note.md', '../x.png#page=2', { kind: 'vault', path: 'x.png' }],
    ['sub/Note.md', '../../x.pdf', { kind: 'outside', path: '../x.pdf' }],
    ['Note.md', '..\\..\\x.pdf', { kind: 'outside', path: '../../x.pdf' }],
    ['Note.md', '%2e%2e/x.pdf', { kind: 'outside', path: '../x.pdf' }],
    ['Note.md', '/etc/passwd', { kind: 'outside', path: '/etc/passwd' }],
    ['Note.md', 'file:///tmp/a%20b.pdf', { kind: 'outside', path: '/tmp/a b.pdf' }],
    ['Note.md', 'file:///C:/a.pdf', { kind: 'outside', path: 'C:/a.pdf' }],
    ['Note.md', 'file://host/share', { kind: 'blocked' }],
    ['Note.md', 'https://example.org/a', { kind: 'external', url: 'https://example.org/a' }],
    ['Note.md', 'javascript:alert(1)', { kind: 'blocked' }],
    ['Note.md', '//host/share', { kind: 'blocked' }],
    ['Note.md', '#heading', { kind: 'blocked' }],
  ])('%s -> %s', (note, href, expected) => {
    expect(resolveLinkTarget(note, href)).toEqual(expected);
  });
});

it('links to files of an Android device are recognised and never rewritten', () => {
  const href = 'content://com.android.externalstorage.documents/document/primary%3Aa%281%29.pdf';
  expect(isAndroidFileLink(href)).toBe(true);
  expect(isAndroidFileLink('content/a.pdf')).toBe(false);
  expect(resolveLinkTarget('a/b.md', href)).toEqual({ kind: 'blocked' });
});

describe('rewriteLinkDestinations', () => {
  it('visits inline, angle-bracket and reference destinations', () => {
    const seen: string[] = [];
    const out = rewriteLinkDestinations(
      '![a](x/1.png) [b](<x/2 3.png> "t")\n\n[c]: x/4.png\n\n[d](y(1).png)',
      (href) => {
        seen.push(href);
        return href.startsWith('x/') ? 'new' : null;
      },
    );
    expect(seen).toEqual(['x/1.png', 'x/2 3.png', 'x/4.png', 'y(1).png']);
    expect(out).toBe('![a](new) [b](new "t")\n\n[c]: new\n\n[d](y(1).png)');
  });
});
