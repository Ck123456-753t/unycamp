import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSessionToken, hashSessionToken, parseCookies, serializeClearedCookie, serializeSessionCookie } from './security.js';

describe('session security utilities', () => {
  it('creates random opaque tokens and keyed deterministic digests', () => {
    const first = createSessionToken();
    assert.notEqual(first, createSessionToken());
    assert.match(first, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(hashSessionToken(first).length, 64);
    assert.equal(hashSessionToken(first), hashSessionToken(first));
    assert.notEqual(hashSessionToken(first), first);
  });
  it('parses normal cookies while ignoring malformed encodings', () => {
    assert.deepEqual(parseCookies('one=1; hrms_session=opaque%20token; broken=%E0%A4%A'), { one: '1', hrms_session: 'opaque token' });
  });
  it('sets secure cookie flags and clears cookie on logout', () => {
    const cookie = serializeSessionCookie('session', 'opaque', 3600, true);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Secure/);
    assert.match(serializeClearedCookie('session', true), /Max-Age=0/);
  });
});