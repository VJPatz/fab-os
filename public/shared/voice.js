// Voice, kept on this device.
//
// Chrome normally sends speech to Google. Fab OS asks for on-device recognition only
// (processLocally) and refuses to fall back silently. Where a browser has no on-device
// mode, the keyboard's own mic does the job. The lead can allow online speech in Settings.
import { app } from './lib.js';

const SR = self.SpeechRecognition || self.webkitSpeechRecognition;
const LANGS = ['en-IN', 'en-US', 'en-GB'];
let found = null;

export async function voiceMode() {
  if (found && found.mode !== 'none') return found;
  if (SR?.available) {
    for (const lang of LANGS) {
      try {
        const s = await SR.available({ langs: [lang], processLocally: true });
        if (s === 'available') return found = { mode: 'local', lang };
        if ((s === 'downloadable' || s === 'downloading') && !found?.lang) found = { mode: 'install', lang };
      } catch { /* this language isn't offered */ }
    }
    if (found?.mode === 'install') return found;
  }
  if (SR && app.state?.settings?.voice_online === '1') return found = { mode: 'online', lang: 'en-IN' };
  return found = { mode: 'none' };
}
export async function installVoice(lang) {
  const ok = await SR.install({ langs: [lang], processLocally: true });
  found = null;
  return ok;
}
export function listen({ mode, lang }, onText, onEnd) {
  const r = new SR();
  if (mode === 'local') { r.processLocally = true; if (!('processLocally' in SR.prototype)) { onEnd('This browser can’t keep speech on the device.'); return () => {}; } }
  r.lang = lang; r.interimResults = true; r.maxAlternatives = 1; r.continuous = false;
  let last = '', err = '';
  r.onresult = e => { last = [...e.results].map(x => x[0].transcript).join(' '); onText(last, e.results[e.results.length - 1].isFinal); };
  r.onerror = e => { err = { 'not-allowed': 'Microphone access is off. Allow it in the browser’s site settings.', 'no-speech': 'I didn’t hear anything.', 'audio-capture': 'No microphone found.', 'language-not-supported': 'The speech pack isn’t ready yet. Try again in a minute.', network: 'Speech needs the internet here, so it’s off.' }[e.error] || (e.error === 'aborted' ? '' : 'The microphone stopped. Try again.'); };
  r.onend = () => onEnd(err, last);
  try { r.start(); } catch { onEnd('The microphone is busy. Try again.'); }
  return () => { try { r.stop(); } catch { /* already stopped */ } };
}
export function speak(text) {
  try {
    if (!('speechSynthesis' in self) || localStorage.getItem('fabos-speak') !== '1') return;
    const v = speechSynthesis.getVoices().filter(x => x.localService && x.lang.startsWith('en'));   // offline voices only
    if (!v.length) return;
    const u = new SpeechSynthesisUtterance(text.slice(0, 260));
    u.voice = v.find(x => x.lang === 'en-IN') || v[0];
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  } catch { /* silent is fine */ }
}
