// Front door: decides who may talk to the lab, then hands the request to it.
import { Lab } from './lab.js';
import { visitor } from './access.js';
export { Lab };

const HEAD = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin', 'Strict-Transport-Security': 'max-age=31536000',
};
const no = (status, error) => Response.json({ error }, { status, headers: { ...HEAD, 'Cache-Control': 'no-store' } });
const MAX = 11 * 2 ** 20;

export default {
  async fetch(request, env) {
    const url = new URL(request.url), path = url.pathname;
    if (path === '/') {
      // phones get the mobile app; ?desktop=1 stays on the desktop one
      if (/Android|iPhone|iPad|Mobile/.test(request.headers.get('user-agent') || '') && !url.searchParams.has('desktop')) return new Response(null, { status: 302, headers: { ...HEAD, Location: '/m/', Vary: 'User-Agent', 'Cache-Control': 'no-store' } });
      return env.ASSETS.fetch(request);
    }
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (request.method !== 'GET') {
      // A form on another site can't add this header, so it can't act as a signed-in person.
      const origin = request.headers.get('origin');
      if (request.headers.get('x-fabos') !== '1' || (origin && origin !== url.origin)) return no(403, "This request didn't come from Fab OS.");
      if (+(request.headers.get('content-length') || 0) > MAX) return no(413, "That's too large. The limit is 10 MB.");
    }
    let email = '';
    try { email = await visitor(request, env); }
    catch (e) { return no(e.status || 500, e.message); }
    if (path === '/api/enter') return new Response(null, { status: 302, headers: { ...HEAD, Location: url.searchParams.has('m') ? '/m/' : '/?desktop=1', 'Cache-Control': 'no-store' } });
    const head = new Headers(request.headers);
    head.set('x-visitor', email);                                    // always overwritten: a caller can't claim to be someone
    head.set('x-ip', request.headers.get('cf-connecting-ip') || '');
    const lab = env.LAB.get(env.LAB.idFromName('lab'), { locationHint: 'apac' });
    const res = await lab.fetch(new Request(request, { headers: head }));
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(HEAD)) out.headers.set(k, v);
    return out;
  },
};
