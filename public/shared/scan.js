// Reads a QR or barcode label. Uses Chrome's built-in detector where it exists (Android, Mac, ChromeOS) and a bundled reader elsewhere (Windows, iPhone).
import { html, useEffect, useRef, useState, Icon, get, go, toast } from './lib.js';
import { openDialog, Btn } from './ui.js';

let jsqr;
const loadReader = () => jsqr ||= new Promise((ok, no) => { const s = document.createElement('script'); s.src = '/shared/vendor/jsqr.js'; s.onload = () => ok(self.jsQR); s.onerror = no; document.head.append(s); });
async function detector() {
  if ('BarcodeDetector' in self) {
    try { const f = await BarcodeDetector.getSupportedFormats(); if (f.includes('qr_code')) { const d = new BarcodeDetector({ formats: f.filter(x => ['qr_code', 'code_128', 'code_39', 'ean_13', 'data_matrix'].includes(x)) }); return async v => (await d.detect(v))[0]?.rawValue; } } catch { /* fall through */ }
  }
  const read = await loadReader(), c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true });
  return async v => { const w = v.videoWidth || v.width, hgt = v.videoHeight || v.height; if (!w) return; const k = Math.min(1, 720 / Math.max(w, hgt)); c.width = w * k; c.height = hgt * k; x.drawImage(v, 0, 0, c.width, c.height); return read(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: 'attemptBoth' })?.data; };
}
export const codeFrom = raw => { const m = /\b((?:CMP|CON|TOL|KIT|MCH|PRJ|SET|LOC)-\d+)\b/i.exec(raw || ''); return m ? m[1].toUpperCase() : null; };

function Scanner({ close }) {
  const video = useRef(), [msg, setMsg] = useState('Point the camera at a label'), [typed, setTyped] = useState('');
  useEffect(() => {
    let stream, stop = false, lock;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setMsg('This browser can’t use the camera here. Type the code instead.');
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } }); }
      catch (e) { return setMsg(e.name === 'NotAllowedError' ? 'Camera access is off. Allow it in the browser’s site settings, or type the code.' : 'No camera found. Type the code instead.'); }
      if (stop) return stream.getTracks().forEach(t => t.stop());
      video.current.srcObject = stream; await video.current.play().catch(() => {});
      navigator.wakeLock?.request('screen').then(l => { lock = l; }).catch(() => {});
      const read = await detector();
      while (!stop) {
        const raw = await read(video.current).catch(() => null);
        if (raw && !stop) { const code = codeFrom(raw); if (code) { navigator.vibrate?.(40); return close(code); } setMsg('That isn’t a Fab OS label'); }
        await new Promise(r => setTimeout(r, 140));
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach(t => t.stop()); lock?.release().catch(() => {}); };
  }, []);
  const use = e => { e.preventDefault(); const c = codeFrom(typed.replace(/^([a-z]{3})[ -]?(\d+)$/i, '$1-$2')); c ? close(c) : setMsg('Codes look like CMP-0042'); };
  return html`<div class="scan"><div class="view"><video ref=${video} playsinline muted></video><i></i></div><p aria-live="polite">${msg}</p>
    <form onSubmit=${use} class="row"><input aria-label="Code" placeholder="or type a code, like CMP-0042" value=${typed} onInput=${e => setTyped(e.target.value)} autocapitalize="characters" /><${Btn} type="submit" kind="main">Open</${Btn}></form></div>`;
}
export const scan = () => openDialog(close => html`<${Scanner} close=${close} />`, { title: 'Scan a label' });
export const LINKS = { item: '/items/', machine: '/machines/', project: '/projects/', kit: '/kits/', location: '/places/' };
export async function scanAndOpen() {
  const code = await scan();
  if (!code) return;
  try { const r = await get('/api/items/code/' + code); go(LINKS[r.type] + r.id); } catch (e) { toast(e.message, { bad: true }); }
}
