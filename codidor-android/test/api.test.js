'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeUrl, parsePairLink } = require('../www/api.js');

test('normalizeUrl normalizes host strings and strips trailing slashes', () => {
  assert.equal(normalizeUrl('192.168.1.10:4789/'), 'http://192.168.1.10:4789');
  assert.equal(normalizeUrl('https://pc.tailnet.ts.net:4789///'), 'https://pc.tailnet.ts.net:4789');
  assert.equal(normalizeUrl('not a url :::'), '');
});

test('parsePairLink supports codidor-pair URI, HTTPS #pair hash, and JSON payloads', () => {
  const uri = 'codidor-pair://?url=http%3A%2F%2F192.168.1.42%3A4789&token=secret123&name=WorkPC';
  assert.deepEqual(parsePairLink(uri), {
    url: 'http://192.168.1.42:4789',
    token: 'secret123',
    name: 'WorkPC'
  });

  const hashUrl = 'https://gentle-river-42.trycloudflare.com/#pair=tok_xyz99';
  assert.deepEqual(parsePairLink(hashUrl), {
    url: 'https://gentle-river-42.trycloudflare.com',
    token: 'tok_xyz99',
    name: ''
  });

  const json = JSON.stringify({ url: '100.64.1.2:4789', token: 'tok_abc', name: 'Tailscale' });
  assert.deepEqual(parsePairLink(json), {
    url: 'http://100.64.1.2:4789',
    token: 'tok_abc',
    name: 'Tailscale'
  });

  assert.equal(parsePairLink('invalid'), null);
});
