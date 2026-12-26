import test from 'node:test';
import assert from 'node:assert/strict';
import { sharedCookie, sharedToken } from '../src/shared-login.js';

test('de gedeelde cookie geldt voor het hele domein en is niet leesbaar voor de pagina', () => {
  assert.equal(sharedCookie('klaasnicolay.nl', 'abc', 60), '__Secure-apps=abc; Domain=klaasnicolay.nl; Max-Age=60; Path=/; HttpOnly; Secure; SameSite=Lax');
});

test('alleen een net token wordt uit de cookie gelezen', () => {
  const token = 'a'.repeat(43);
  assert.equal(sharedToken('x=1; __Secure-apps=' + token + '; y=2'), token);
  assert.equal(sharedToken('__Host-trainen=' + token), '');
  assert.equal(sharedToken('__Secure-apps=kort'), '');
  assert.equal(sharedToken('__Secure-apps=' + 'a b'.repeat(15)), '');
  assert.equal(sharedToken(null), '');
});
