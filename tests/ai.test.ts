import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults, isLocal } from '../core/config.js';
import { models } from '../core/ai.js';

test('AI recognizes loopback, private networks, and local hostnames', () => {
  for (const host of [
    'localhost',
    'localhost.',
    '127.0.0.1',
    '127.1.2.3',
    '[::1]',
    '10.0.0.1',
    '10.255.255.255',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '192.168.255.255',
    '169.254.1.2',
    '[fc00::1]',
    '[fd12:3456::1]',
    '[fe80::1]',
    'studio.local',
    'STUDIO.LOCAL.',
  ])
    assert.equal(isLocal(`http://${host}:1234/v1`), true, host);
  for (const host of [
    'example.com',
    'localhost.example.com',
    'studio.local.example.com',
    '10.example.com',
    '11.0.0.1',
    '172.15.255.255',
    '172.32.0.1',
    '192.167.255.255',
    '192.169.0.1',
    '169.253.255.255',
    '8.8.8.8',
    '[2001:4860::1]',
    '[fbff::1]',
    '[fec0::1]',
  ])
    assert.equal(isLocal(`http://${host}:1234/v1`), false, host);
});

test('AI model discovery allows LAN HTTP while public endpoints retain consent and HTTPS requirements', async () => {
  const settings = defaults();
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  try {
    globalThis.fetch = async (url, init) => {
      calls.push(String(url));
      assert.equal(init?.redirect, 'error');
      return Response.json({ data: [{ id: 'local-model' }] });
    };
    for (const baseUrl of [
      'http://127.0.0.1:1234/v1',
      'http://192.168.1.50:1234/v1',
      'http://10.0.0.2:1234/v1',
      'http://172.20.0.2:1234/v1',
      'http://studio.local:1234/v1',
      'http://[fd12::1]:1234/v1',
      'https://192.168.1.50:1234/v1',
    ]) {
      settings.ai.baseUrl = baseUrl;
      assert.deepEqual(await models(settings), ['local-model']);
      assert.equal(calls.at(-1), `${baseUrl}/models`);
    }
    const localCalls = calls.length;
    settings.ai.baseUrl = 'https://ai.example.com/v1';
    await assert.rejects(() => models(settings), /Remote AI is disabled/);
    settings.ai.remoteAllowed = true;
    settings.ai.baseUrl = 'http://ai.example.com/v1';
    await assert.rejects(() => models(settings), /requires HTTPS/);
    assert.equal(calls.length, localCalls);
    settings.ai.baseUrl = 'https://ai.example.com/v1';
    assert.deepEqual(await models(settings), ['local-model']);
    assert.equal(calls.length, localCalls + 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
