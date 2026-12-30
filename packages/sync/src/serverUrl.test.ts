import { describe, it, expect } from 'vitest';
import { androidUrlProblem } from './serverUrl.js';

// The same addresses as in SyncRulesTest.kt.
describe('androidUrlProblem', () => {
  it.each([
    'https://notes.example.com',
    'http://10.0.0.2:8080',
    ' HTTP://10.0.0.2:8080 ',
    'http://192.168.1.5',
    'http://172.16.0.1',
    'http://172.31.255.1',
    'http://100.64.0.7:8080',
    'http://[fd00::2]:8080',
    'http://[fe80::1]',
    'http://nas.lan:8080',
    'http://server.home.arpa',
    'http://localhost:8080',
  ])('accepts %s', (url) => {
    expect(androidUrlProblem(url)).toBeNull();
  });

  it.each([
    'http://notes.example.com',
    'http://8.8.8.8',
    'http://172.32.0.1',
    'http://100.128.0.1',
    'http://192.169.1.1',
    'http://10.0.0.2.example.com',
    'http://10.0.0.2@example.com',
    'http://evil-lan',
    'http://fd00.example.com',
    'http://[2001:db8::1]',
    'ftp://10.0.0.2',
    '10.0.0.2:8080',
    '',
  ])('refuses %j', (url) => {
    expect(androidUrlProblem(url)).toContain('https://');
  });
});
