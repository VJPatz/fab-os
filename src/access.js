// Cloudflare Access puts an email-code sign-in in front of Fab OS and attaches a signed note saying who passed.
// Fab OS checks that signature itself, so nobody can skip the sign-in by reaching the Worker another way.
let keys = null, keysAt = 0, keysFor = '';
const fail = (status, message) => Object.assign(new Error(message), { status });
const bytes = s => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
const json = s => JSON.parse(new TextDecoder().decode(bytes(s)));

async function signingKey(team, kid) {
  const fresh = keysFor === team && Date.now() - keysAt < 36e5;
  if (!fresh || !keys?.[kid]) {
    if (fresh && Date.now() - keysAt < 3e4) return null;             // an unknown key id can't make us refetch in a loop
    const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
    if (!r.ok) throw fail(503, "Couldn't check your sign-in. Try again in a minute.");
    keys = Object.fromEntries((await r.json()).keys.map(k => [k.kid, k]));
    [keysAt, keysFor] = [Date.now(), team];
  }
  return keys[kid] || null;
}

/** The signed-in email, or '' when this lab uses passwords. Throws when Access is on and the visitor hasn't passed it. */
export async function visitor(request, env) {
  const team = (env.ACCESS_TEAM || '').replace(/^https?:\/\//, '').replace(/\/+$/, ''), aud = env.ACCESS_AUD || '';
  if (!team && !aud) return '';
  if (!team || !aud) throw fail(500, 'Email sign-in is only half set up. ACCESS_TEAM and ACCESS_AUD are both needed.');
  const out = fail(401, 'Please sign in with your email.');
  const jwt = request.headers.get('cf-access-jwt-assertion') || '';
  const part = jwt.split('.');
  if (part.length !== 3) throw out;
  let head, body, sig;
  try { [head, body, sig] = [json(part[0]), json(part[1]), bytes(part[2])]; } catch { throw out; }
  if (head.alg !== 'RS256') throw out;
  const jwk = await signingKey(team, head.kid);
  if (!jwk) throw out;
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, new TextEncoder().encode(`${part[0]}.${part[1]}`));
  const t = Date.now() / 1000;
  if (!ok || !(body.exp > t) || (body.nbf && body.nbf > t + 60) || body.iss !== `https://${team}` || ![].concat(body.aud).includes(aud) || typeof body.email !== 'string' || !body.email) throw out;
  return body.email.toLowerCase();
}
