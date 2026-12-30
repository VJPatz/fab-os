// The signature check, with real keys and a stand-in for Cloudflare's key list. Run: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { visitor } from '../src/access.js';

const TEAM = 'lab.cloudflareaccess.com', env = { ACCESS_TEAM: TEAM, ACCESS_AUD: 'aud-1' };
const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
const good = await crypto.subtle.generateKey(alg, true, ['sign', 'verify']), other = await crypto.subtle.generateKey(alg, true, ['sign', 'verify']);
globalThis.fetch = async url => { assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`); return Response.json({ keys: [{ ...(await crypto.subtle.exportKey('jwk', good.publicKey)), kid: 'k1' }] }); };
const b64 = x => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
const pass = async (over = {}, key = good, head = {}) => {
  const body = `${b64({ alg: 'RS256', kid: 'k1', ...head })}.${b64({ email: 'Asha@Example.com', aud: ['aud-1'], iss: `https://${TEAM}`, exp: Date.now() / 1000 + 600, ...over })}`;
  return `${body}.${Buffer.from(await crypto.subtle.sign(alg.name, key.privateKey, Buffer.from(body))).toString('base64url')}`;
};
const ask = jwt => visitor(new Request('https://x/', { headers: jwt ? { 'cf-access-jwt-assertion': jwt } : {} }), env);

test('a genuine pass gives the email', async () => assert.equal(await ask(await pass()), 'asha@example.com'));
test('everything else is refused', async () => {
  const bad = ['', 'a.b.c', await pass({}, other), await pass({ exp: 1 }), await pass({ aud: ['someone-else'] }), await pass({ iss: 'https://evil.cloudflareaccess.com' }), await pass({ email: '' }), await pass({}, good, { alg: 'none' }), await pass({}, good, { kid: 'unknown' })];
  const real = (await pass()).split('.');
  bad.push([real[0], b64({ email: 'lead@example.com', aud: ['aud-1'], iss: `https://${TEAM}`, exp: 9e9 }), real[2]].join('.'));
  for (const jwt of bad) await assert.rejects(ask(jwt), e => e.status === 401);
});
test('no Access settings means password sign-in, half of them means nobody gets in', async () => {
  const r = new Request('https://x/');
  assert.equal(await visitor(r, {}), '');
  await assert.rejects(visitor(r, { ACCESS_AUD: 'x' }), e => e.status === 500);
});
