// VC voice dispatch: the bot joins a voice channel, speaks new CAD calls
// aloud (TTS), and - with opusscript (pure JS/WASM, no native compile
// - safe on hosts like Wispbyte with CPU limits) + a transcriber - listens,
// transcribes speech, and acts on ten-codes heard:
//   call-type codes  -> creates a CadCall + AI-assigns least-busy unit
//   10-19            -> latest dispatched call -> enroute
//   10-8 / 10-7      -> named unit in/out of service (callsign in transcript)
// Writes go straight to the same Mongo collections the dashboard CAD uses
// (CadCall / CadCharacter), so bot + web stay in sync.
//
// Transcription chain (first that works wins):
//   1. Grok/xAI  - GROK_API_KEY (or XAI_API_KEY) in the bot .env.
//      POST {STT_BASE_URL}/stt (default https://api.x.ai/v1/stt) with
//      multipart file + language=en. No model field - xAI's STT
//      endpoint is fixed server-side (grok-voice-transcribe).
//   2. OpenAI    - OPENAI_API_KEY (whisper-1).
//   3. Local     - @huggingface/transformers Whisper running in Node
//      (npm i @huggingface/transformers; model WHISPER_MODEL env,
//      default Xenova/whisper-tiny.en). Free + offline after download.
// Speaking needs: npm i @discordjs/voice
// Listening needs: npm i @discordjs/voice opusscript mpg123-decoder
// (all pure JS - nothing compiles) + any transcriber above. If
// @discordjs/opus happens to be installed it is preferred, but it is
// NOT required and must not be installed on CPU-capped hosts.
//
// Everything at module load is defensive: a missing dep or DB hiccup
// disables features with a console warning instead of crashing the bot.
const { Readable } = require('stream');
const fs = require('fs');
const os = require('os');
const path = require('path');

let voice = null;
try { voice = require('@discordjs/voice'); } catch (e) { console.warn('[VcDispatch] @discordjs/voice not installed - VC features unavailable:', e.message); }
let OpusEncoder = null;
try { ({ OpusEncoder } = require('@discordjs/opus')); } catch { OpusEncoder = null; }
let OpusScript = null;
if (!OpusEncoder) { try { OpusScript = require('opusscript'); } catch { OpusScript = null; } }
const hasOpus = () => !!(OpusEncoder || OpusScript);
function makeOpusCodec() {
  if (OpusEncoder) {
    try { const e = new OpusEncoder(48000, 2); return { decode: (b) => e.decode(b), encode: (b) => e.encode(b) }; } catch { return null; }
  }
  if (OpusScript) {
    try {
      const e = new OpusScript(48000, 2);
      return {
        decode: (b) => { const p = e.decode(b); if (!p) return null; return Buffer.isBuffer(p) ? p : Buffer.from(p.buffer, p.byteOffset, p.byteLength); },
        encode: (b) => e.encode(new Int16Array(b.buffer, b.byteOffset, Math.floor(b.byteLength / 2)), 960), // opusscript needs Int16Array + explicit frameSize (20ms @48k)
      };
    } catch { return null; }
  }
  return null;
}
async function mp3ToOpusFrames(mp3buf) {
  const codec = makeOpusCodec();
  if (!codec?.encode) return null;
  const { MPEGDecoder } = require('mpg123-decoder');
  const dec = new MPEGDecoder();
  if (dec.ready) { try { await dec.ready; } catch {} }
  let decoded;
  try { decoded = dec.decode(mp3buf); } finally { try { dec.free?.(); } catch {} }
  const samples = decoded.samples;
  const sampleRate = decoded.sampleRate || 24000;
  const channels = decoded.channelCount || 1;
  if (!samples?.length) return null;
  const mono = new Float32Array(Math.ceil(samples.length / channels));
  for (let i = 0; i < mono.length; i++) {
    let s = 0;
    for (let ch = 0; ch < channels; ch++) s += samples[i * channels + ch] || 0;
    mono[i] = s / channels;
  }
  const ratio = 48000 / sampleRate;
  const outLen = Math.floor(mono.length * ratio);
  const pcm = Buffer.alloc(outLen * 4);
  for (let i = 0; i < outLen; i++) {
    const src = mono[Math.min(mono.length - 1, Math.floor(i / ratio))] || 0;
    const v = Math.max(-32768, Math.min(32767, Math.round(src * 32767)));
    pcm.writeInt16LE(v, i * 4);
    pcm.writeInt16LE(v, i * 4 + 2);
  }
  const FRAME = 3840; // 20ms @ 48kHz stereo int16
  const frames = [];
  for (let off = 0; off < pcm.length; off += FRAME) {
    let chunk = pcm.subarray(off, Math.min(pcm.length, off + FRAME));
    if (chunk.length < FRAME) { const padded = Buffer.alloc(FRAME); chunk.copy(padded); chunk = padded; }
    const opus = codec.encode(chunk);
    if (opus?.length) {
      const f = Buffer.alloc(4 + opus.length);
      f.writeInt32LE(opus.length, 0);
      Buffer.from(opus).copy(f, 4);
      frames.push(f);
    }
  }
  return frames.length ? frames : null;
}
let mongoose = null;
try { mongoose = require('mongoose'); } catch (e) { console.warn('[VcDispatch] mongoose unavailable:', e.message); }

let _CadCall = null;
let _CadCharacter = null;
let _GuildConfig = null;
function models() {
  if (!mongoose) return null;
  try {
    if (!_CadCall) _CadCall = mongoose.models.CadCallVc || mongoose.model('CadCallVc', new mongoose.Schema({}, { strict: false, collection: 'cadcalls' }));
    if (!_CadCharacter) _CadCharacter = mongoose.models.CadCharacterVc || mongoose.model('CadCharacterVc', new mongoose.Schema({}, { strict: false, collection: 'cadcharacters' }));
    if (!_GuildConfig) _GuildConfig = mongoose.models.GuildConfigVc || mongoose.model('GuildConfigVc', new mongoose.Schema({}, { strict: false, collection: 'guildconfigs' }));
    return { CadCall: _CadCall, CadCharacter: _CadCharacter, GuildConfig: _GuildConfig };
  } catch (e) { console.error('[VcDispatch] model init failed:', e.message); return null; }
}

const CODE_TYPES = [
  { code10: '10-50', type: 'Vehicle Accident', division: 'le', words: ['accident', 'crash', 'collision'] },
  { code10: '10-50', type: 'Vehicle Accident', division: 'fd', words: ['accident', 'crash', 'collision'] },
  { code10: '10-31', type: 'Crime in Progress', division: 'le', words: ['robbery', 'crime', 'breaking', 'in progress'] },
  { code10: '10-32', type: 'Suspicious Person', division: 'le', words: ['suspicious'] },
  { code10: '10-29', type: 'Warrant Check', division: 'le', words: ['warrant'] },
  { code10: '10-60', type: 'Structure Fire', division: 'fd', words: ['fire', 'structure'] },
  { code10: '10-52', type: 'Medical Emergency', division: 'fd', words: ['medical', 'injured', 'unconscious', 'patient'] },
  { code10: '10-56', type: 'Fight', division: 'le', words: ['fight', 'assault'] },
  { code10: '10-70', type: 'Disabled Vehicle', division: 'dot', words: ['disabled', 'tow', 'breakdown'] },
  { code10: '10-71', type: 'Road Hazard', division: 'dot', words: ['hazard', 'debris', 'road block'] },
];

// Arkansas State Police 10-code meanings (mirrors CAD_CODES in the API) so
// voice read-backs + logs can say "10-8 - In service" instead of the raw
// transcript ("despatch show me teneight").
const TEN_MEANINGS = {
  '10-1': 'Receiving poorly', '10-2': 'Receiving well', '10-3': 'Negative / No',
  '10-4': 'Affirmative / Yes - acknowledged', '10-6': 'Busy', '10-7': 'Out of service',
  '10-8': 'In service', '10-9': 'Repeat last transmission', '10-11': 'Send wrecker',
  '10-13': 'Weather / road report', '10-14': 'Escort / convoy', '10-15': 'Prisoner in custody',
  '10-16': 'Send ambulance', '10-19': 'Enroute to (location)', '10-20': 'What is your location?',
  '10-22': 'Disregard last information', '10-23': 'Stand by', '10-24': 'Traffic stop',
  '10-25': 'Intoxicated driver (DWI)', '10-26': 'Reckless driver', '10-27': 'Armed person',
  '10-28': 'Vehicle registration check (plate)', '10-29': 'Local warrant check (person)',
  '10-30': 'Driver license check', '10-33': 'Emergency traffic - officer needs help',
  '10-37': 'Pursuit in progress', '10-38': 'Accident - property damage, road NOT blocked',
  '10-39': 'Accident - property damage, road IS blocked', '10-41': 'Beginning tour of duty',
  '10-42': 'Ending tour of duty', '10-53': 'Road blocked / hazard', '10-57': 'Fight in progress',
  '10-65': 'Hit and run - no injury', '10-98': 'Finished with last assignment',
};
function codeLabel(code) { return TEN_MEANINGS[code] ? `${code} - ${TEN_MEANINGS[code]}` : code; }

const _ONES = { ZERO: '0', OH: '0', ONE: '1', TWO: '2', THREE: '3', FOUR: '4', FIVE: '5', SIX: '6', SEVEN: '7', EIGHT: '8', NINE: '9' };
const _TEENS = { TEN: '10', ELEVEN: '11', TWELVE: '12', THIRTEEN: '13', FOURTEEN: '14', FIFTEEN: '15', SIXTEEN: '16', SEVENTEEN: '17', EIGHTEEN: '18', NINETEEN: '19' };
const _TENS = { TWENTY: '2', THIRTY: '3', FORTY: '4', FIFTY: '5', SIXTY: '6', SEVENTY: '7', EIGHTY: '8', NINETY: '9' };
// STT often glues spoken numbers together ("teneight", "twentynine",
// "ninetynine") and mishears the wake word ("despatch"). Unglue first so
// the digit conversion below can see the individual number words.
function unglueNumberWords(s) {
  return String(s)
    .replace(/\bTEN(ZERO|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|ELEVEN|TWELVE|THIRTEEN|FOURTEEN|FIFTEEN|SIXTEEN|SEVENTEEN|EIGHTEEN|NINETEEN)\b/g, 'TEN $1')
    .replace(/\b(TWENTY|THIRTY|FORTY|FIFTY|SIXTY|SEVENTY|EIGHTY|NINETY)(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE)\b/g, '$1 $2');
}
function spokenToDigits(text) {
  let s = unglueNumberWords(String(text || '').toUpperCase());
  s = s.replace(/\b(TWENTY|THIRTY|FORTY|FIFTY|SIXTY|SEVENTY|EIGHTY|NINETY)[-\s]+(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE)\b/g, (m, t, o) => _TENS[t] + _ONES[o]);
  s = s.replace(/\b(TWENTY|THIRTY|FORTY|FIFTY|SIXTY|SEVENTY|EIGHTY|NINETY)\b/g, (m, t) => _TENS[t] + '0');
  s = s.replace(/\b(ZERO|OH|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE)\b/g, (m, w) => _ONES[w]);
  s = s.replace(/\b(TEN|ELEVEN|TWELVE|THIRTEEN|FOURTEEN|FIFTEEN|SIXTEEN|SEVENTEEN|EIGHTEEN|NINETEEN)\b/g, (m, w) => _TEENS[w]);
  return s;
}
// Wake-word detection: "Dispatch, show me ten-eight" (incl. common STT
// mishearings of "dispatch"). `wake` means the speaker addressed Dispatch,
// so non-actionable codes get their meaning read back instead of ignored.
function hasDispatchWake(digitsUpper) {
  return /\b(DISPATCH|DESPATCH|DISPACH|DIS\s+PATCH)\b/.test(digitsUpper);
}
// Pull every ten-code out of a transcript however it was spoken:
// "10-8", "10 8", "108", "ten eight", "teneight", "ten-nineteen",
// "one zero eight", "ten oh eight". Returns [{ code, wake }] deduped.
function extractTenCodes(text) {
  const digits = spokenToDigits(text);
  const wake = hasDispatchWake(digits);
  let s = digits;
  s = s.replace(/\b10\s+0\s+(\d)\b/g, '10-$1');
  s = s.replace(/\b1\s+0\s+(\d)\s+(\d)\b/g, '10-$1$2');
  s = s.replace(/\b1\s+0\s+(\d)\b/g, '10-$1');
  const out = [];
  for (const m of s.matchAll(/\b10[-\s]?(\d{1,2})\b/g)) {
    const code = `10-${parseInt(m[1], 10)}`;
    if (!out.some((f) => f.code === code)) out.push({ code, wake });
  }
  return out;
}
// Clean a raw transcript for display/logs: fix the wake word, turn spoken
// or glued codes into canonical "10-8" form, comma after Dispatch,
// capitalise the first letter. "despatch show me teneight" ->
// "Dispatch, show me 10-8".
function prettifyHeard(text) {
  let t = String(text || '').trim().replace(/\s+/g, ' ');
  t = t.replace(/\bdespatch\b/gi, 'Dispatch').replace(/\bdispach\b/gi, 'Dispatch').replace(/\bdis\s+patch\b/gi, 'Dispatch').replace(/\bdispatch\b/gi, 'Dispatch');
  t = t.replace(/\bten[\s-](?:oh|zero)[\s-](one|two|three|four|five|six|seven|eight|nine)\b/gi, (m, w) => `10-${parseInt(_ONES[String(w).toUpperCase()], 10)}`);
  t = t.replace(/\bone[\s-]zero[\s-](one|two|three|four|five|six|seven|eight|nine)[\s-](one|two|three|four|five|six|seven|eight|nine)\b/gi, (m, a, b) => `10-${parseInt(_ONES[String(a).toUpperCase()] + _ONES[String(b).toUpperCase()], 10)}`);
  t = t.replace(/\bone[\s-]zero[\s-](one|two|three|four|five|six|seven|eight|nine)\b/gi, (m, w) => `10-${parseInt(_ONES[String(w).toUpperCase()], 10)}`);
  t = t.replace(/\bten[\s-]?(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\s-](one|two|three|four|five|six|seven|eight|nine))?\b/gi, (m, tn, on) => {
    const base = _TENS[String(tn).toUpperCase()] + (on ? _ONES[String(on).toUpperCase()] : '0');
    return `10-${parseInt(base, 10)}`;
  });
  t = t.replace(/\bten[\s-]?(zero|one|two|three|four|five|six|seven|eight|nine|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)\b/gi, (m, w) => {
    const key = String(w).toUpperCase();
    return `10-${parseInt(_ONES[key] ?? _TEENS[key], 10)}`;
  });
  t = t.replace(/\b10[\s-]0[\s-](\d)\b/g, '10-$1');
  t = t.replace(/\b1[\s-]0[\s-](\d)[\s-](\d)\b/g, '10-$1$2');
  t = t.replace(/\b1[\s-]0[\s-](\d)\b/g, '10-$1');
  t = t.replace(/\b10[\s-](\d{1,2})\b/g, (m, n) => `10-${parseInt(n, 10)}`);
  t = t.replace(/\b10(\d{1,2})\b/g, (m, n) => `10-${parseInt(n, 10)}`);
  t = t.replace(/^Dispatch\s+(?=[A-Za-z])/, 'Dispatch, ');
  t = t.replace(/^[a-z]/, (c) => c.toUpperCase());
  return t;
}

const sessions = new Map(); // guildId -> session
let speakChain = Promise.resolve();

function speak(session, text) {
  if (!voice || !session?.player) return;
  speakChain = speakChain.then(async () => {
    try {
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=en&q=${encodeURIComponent(String(text).slice(0, 180))}`;
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!res.ok) return;
      const buf = Buffer.from(await res.arrayBuffer());
      const frames = await mp3ToOpusFrames(buf).catch(() => null);
      const resource = frames
        ? voice.createAudioResource(Readable.from(frames), { inputType: voice.StreamType.Raw })
        : voice.createAudioResource(Readable.from([buf]), { inputType: voice.StreamType.Arbitrary });
      session.player.play(resource);
      await new Promise((r) => { session.player.once(voice.AudioPlayerStatus.Idle, r); setTimeout(r, 12000); });
    } catch (e) { console.error('[VcDispatch] speak failed:', e.message); }
  }).catch(() => null);
}

// ER:LC in-game check for auto-assign: "available" is Discord-side duty
// only, so VC-created calls must not be assigned while the server is
// down/empty or to units who aren't in-game. Returns null when the
// status can't be determined (keep old behaviour then).
async function erlcInGameSets() {
  try {
    const m = models(); if (!m) return null;
    let key = process.env.ERLC_API_KEY || null;
    if (!key && m.GuildConfig) {
      const cfg = await m.GuildConfig.findOne({}).lean().catch(() => null);
      key = cfg?.settings?.erlcApiKey || null;
    }
    if (!key) return null;
    const r = await fetch('https://api.erlc.gg/v2/server?Players=true', { headers: { 'server-key': key } });
    if (!r.ok) return null;
    const d = await r.json().catch(() => null);
    const arr = Array.isArray(d?.Players) ? d.Players : (Array.isArray(d) ? d : []);
    if (!arr.length) return { down: true };
    const byDiscord = new Set(); const byCallsign = new Set(); const byName = new Set();
    for (const p of arr) {
      if (p && typeof p === 'object') {
        const did = p.DiscordId || p.discordId; if (did) byDiscord.add(String(did));
        const cs = p.Callsign || p.callsign; if (cs) byCallsign.add(String(cs).trim().toUpperCase());
        const nm = p.Player || p.player || p.Username || p.username || p.Name || p.name; if (nm) byName.add(String(nm).trim().toLowerCase());
      } else {
        const [u, i] = String(p || '').split(':');
        if (u) byName.add(u.trim().toLowerCase());
        if (i) byName.add(String(i));
      }
    }
    return { byDiscord, byCallsign, byName };
  } catch { return null; }
}
async function leastBusyUnit(division) {
  const m = models(); if (!m) return null;
  const units = await m.CadCharacter.find({ division, available: true }).lean().catch(() => []);
  if (!units.length) return null;
  let pool = units;
  const sets = await erlcInGameSets().catch(() => null);
  if (sets) {
    if (sets.down) return null; // ER:LC down/empty: nobody to dispatch in-game
    pool = units.filter((u) => sets.byDiscord.has(String(u.discordId || '')) || (u.callsign && sets.byCallsign.has(String(u.callsign).trim().toUpperCase())) || (u.robloxUsername && sets.byName.has(String(u.robloxUsername).trim().toLowerCase())) || (u.name && sets.byName.has(String(u.name).trim().toLowerCase())));
    if (!pool.length) return null; // on duty in Discord, but none in-game right now
  }
  let best = null; let bestCount = Infinity;
  for (const u of pool) {
    const active = await m.CadCall.countDocuments({ assignedCharacterId: String(u._id), status: { $ne: 'closed' } }).catch(() => 0);
    if (active < bestCount) { best = u; bestCount = active; }
  }
  return best;
}

async function handleTranscript(guildId, transcript, meta = {}) {
  const session = sessions.get(guildId);
  const m = models();
  if (!session || !m) return;
  const text = String(transcript || '').trim();
  if (!text) return;
  // Store every heard line for the dashboard's searchable VC transcripts
  // (Staff page). Best-effort - never blocks dispatch handling.
  try { require('./vcTranscripts').logVcTranscript({ guildId, channelId: session.channelId, channelName: session.channelName || '', userId: meta.userId || null, kind: 'speech', text }); } catch {}
  const upper = text.toUpperCase();
  const pretty = prettifyHeard(text);
  const found = extractTenCodes(text);
  for (const { code, wake } of found) {
    const meaning = TEN_MEANINGS[code] || '';
    if (code === '10-19') {
      const call = await m.CadCall.findOne({ guildId, status: 'dispatched' }).sort({ createdAt: -1 }).lean().catch(() => null);
      if (call) {
        await m.CadCall.updateOne({ _id: call._id }, { $set: { status: 'enroute', updatedAt: new Date() } }).catch(() => null);
        await m.CadCall.updateOne({ _id: call._id }, { $push: { timeline: { at: new Date(), by: 'VC Dispatch', text: '10-19 - Enroute to location (VC voice)' } } }).catch(() => null);
        speak(session, `10-19 received. ${call.type} marked enroute.`);
      }
      continue;
    }
    if (code === '10-8' || code === '10-7') {
      const chars = await m.CadCharacter.find({ guildId }).lean().catch(() => []);
      const hit = chars.find((c) => c.callsign && upper.includes(String(c.callsign).toUpperCase()));
      if (hit && hit.division !== 'civ') {
        await m.CadCharacter.updateOne({ _id: hit._id }, { $set: { available: code === '10-8', availableSince: code === '10-8' ? new Date() : null } }).catch(() => null);
        speak(session, `${code} received. ${hit.callsign} is ${code === '10-8' ? 'in service' : 'out of service'}.`);
      } else {
        speak(session, `${code} received. Name the unit callsign so I can update their status.`);
      }
      continue;
    }
    const guess = CODE_TYPES.find((t) => t.code10 === code && t.words.some((w) => text.toLowerCase().includes(w)))
      || CODE_TYPES.find((t) => t.code10 === code);
    if (!guess) {
      // Addressed to Dispatch ("Dispatch, show me ten-four") but not an
      // actionable code - read the meaning back so the unit hears it.
      if (wake && meaning) speak(session, `${code}. ${meaning}.`);
      continue;
    }
    const unit = await leastBusyUnit(guess.division).catch(() => null);
    const call = await m.CadCall.create({
      guildId, division: guess.division, type: guess.type, code10: code,
      location: 'Heard on VC radio', description: `Created from VC voice: "${pretty.slice(0, 200)}"`,
      priority: 2, status: unit ? 'dispatched' : 'pending', source: 'manual',
      ...(unit ? { assignedCharacterId: String(unit._id), assignedCallsign: unit.callsign, assignedName: unit.name } : {}),
      createdByCharacterId: null, createdByName: 'VC Dispatch (voice)',
      timeline: [{ at: new Date(), by: 'VC Dispatch', text: `VC voice call created - ${codeLabel(code)}${unit ? ` · auto-assigned ${unit.callsign}` : ''}` }],
      createdAt: new Date(), updatedAt: new Date(),
    }).catch((e) => { console.error('[VcDispatch] call create failed:', e.message); return null; });
    if (call) speak(session, `New call created. ${guess.type} for ${guess.division.toUpperCase()}${unit ? `. Assigned to ${unit.callsign}.` : '. No unit available.'}`);
  }
}

// ── Transcription: Grok/xAI → OpenAI/Groq Whisper → local transformers.js Whisper ──
let _tfPipelinePromise = null;
let _tfFailed = false;
function hasTranscriber() {
  return !!(process.env.GROK_API_KEY || process.env.XAI_API_KEY || process.env.OPENAI_API_KEY || process.env.GROQ_API_KEY) || !_tfFailed;
}
async function transcribeRemote(wavBuf) {
  const grokKey = process.env.GROK_API_KEY || process.env.XAI_API_KEY;
  if (grokKey) {
    try {
      const base = (process.env.STT_BASE_URL || 'https://api.x.ai/v1').replace(/\/$/, '').replace(/\/stt$/, '');
      const form = new FormData();
      form.append('file', new Blob([wavBuf], { type: 'audio/wav' }), 'vc.wav');
      form.append('language', 'en');
      const r = await fetch(`${base}/stt`, { method: 'POST', headers: { Authorization: `Bearer ${grokKey}` }, body: form });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.text) return j.text;
      console.error('[VcDispatch] grok STT failed:', r.status, JSON.stringify(j).slice(0, 250));
    } catch (e) { console.error('[VcDispatch] grok STT error:', e.message); }
  }
  const compatKey = process.env.OPENAI_API_KEY || process.env.GROQ_API_KEY;
  if (compatKey) {
    try {
      const useGroq = !process.env.OPENAI_API_KEY && !!process.env.GROQ_API_KEY;
      const base = (process.env.STT_API_BASE_URL || (useGroq ? 'https://api.groq.com/openai/v1' : 'https://api.openai.com/v1')).replace(/\/$/, '');
      const form = new FormData();
      form.append('file', new Blob([wavBuf], { type: 'audio/wav' }), 'vc.wav');
      form.append('model', process.env.STT_MODEL || (useGroq ? 'whisper-large-v3-turbo' : 'whisper-1'));
      const r = await fetch(`${base}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${compatKey}` }, body: form });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.text) return j.text;
      console.error('[VcDispatch] whisper STT failed:', r.status, JSON.stringify(j).slice(0, 250));
    } catch (e) { console.error('[VcDispatch] whisper STT error:', e.message); }
  }
  return '';
}
async function transcribeLocal(wavPath) {
  if (_tfFailed) return null;
  try {
    if (!_tfPipelinePromise) {
      _tfPipelinePromise = (async () => {
        const tf = await import('@huggingface/transformers');
        return tf.pipeline('automatic-speech-recognition', process.env.WHISPER_MODEL || 'Xenova/whisper-tiny.en', { dtype: 'q8' });
      })();
    }
    const pipe = await _tfPipelinePromise;
    const out = await pipe(wavPath, { chunk_length_s: 30, stride_length_s: 5 });
    return out?.text || '';
  } catch (e) {
    console.error('[VcDispatch] local STT unavailable (install @huggingface/transformers for free offline Whisper):', e.message);
    _tfFailed = true;
    return null;
  }
}
async function transcribeWav(wavBuf) {
  const remote = await transcribeRemote(wavBuf);
  if (remote) return remote;
  const tmp = path.join(os.tmpdir(), `vc-${Date.now()}-${Math.floor(Math.random() * 1e6)}.wav`);
  try {
    fs.writeFileSync(tmp, wavBuf);
    return (await transcribeLocal(tmp)) || '';
  } catch { return ''; }
  finally { try { fs.unlinkSync(tmp); } catch {} }
}

function attachReceiver(session) {
  if (!voice || !hasOpus() || !hasTranscriber() || !session.connection?.receiver) return;
  const buffers = new Map();
  const sub = (userId) => {
    if (buffers.has(userId)) return; // already recording this user - don't reset their buffer
    try {
      const stream = session.connection.receiver.subscribe(userId, { mode: voice.EndBehaviorType.AfterSilence, end: { duration: 1200 } });
      buffers.set(userId, []);
      stream.on('data', (chunk) => { buffers.get(userId)?.push(chunk); });
      stream.on('end', async () => {
        const chunks = buffers.get(userId) || []; buffers.delete(userId);
        if (!chunks.length) return;
        try {
          const codec = makeOpusCodec();
          if (!codec) return;
          const pcmParts = chunks.map((c) => { try { return codec.decode(c); } catch { return null; } }).filter(Boolean);
          if (!pcmParts.length) return;
          const pcm = Buffer.concat(pcmParts);
          const header = Buffer.alloc(44);
          header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
          header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22);
          header.writeUInt32LE(48000, 24); header.writeUInt32LE(48000 * 4, 28); header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34);
          header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
          const text = await transcribeWav(Buffer.concat([header, pcm]));
          if (text) {
            const det = extractTenCodes(text);
            console.log('[VcDispatch] heard:', prettifyHeard(text).slice(0, 160), det.length ? `→ ${det.map((d) => codeLabel(d.code)).join(', ')}` : '(no ten-code matched)');
            handleTranscript(session.guildId, text, { userId }).catch(() => null);
          }
        } catch (e) { console.error('[VcDispatch] transcribe failed:', e.message); }
      });
    } catch {}
  };
  try { session.connection.receiver.speaking?.on('start', sub); } catch {}
}

async function pollCalls(session) {
  const m = models(); if (!m) return;
  try {
    const fresh = await m.CadCall.find({ guildId: session.guildId, createdAt: { $gt: session.since } }).sort({ createdAt: 1 }).limit(10).lean().catch(() => []);
    for (const c of fresh || []) {
      speak(session, `New call. ${c.code10 ? `${c.code10}. ` : ''}${c.type} at ${c.location || 'unknown location'}. ${c.assignedCallsign ? `Assigned to ${c.assignedCallsign}.` : 'Unassigned.'}`);
    }
    if (fresh?.length) session.since = fresh[fresh.length - 1].createdAt > session.since ? fresh[fresh.length - 1].createdAt : session.since;
  } catch {}
}

async function joinVc(guild, channel) {
  if (!voice) throw new Error('Missing dependency: run `npm i @discordjs/voice opusscript mpg123-decoder` on the bot host (pure JS, nothing compiles - do NOT install @discordjs/opus on CPU-capped hosts). Also set GROK_API_KEY for voice-to-text (or npm i @huggingface/transformers for free local Whisper).');
  const existing = sessions.get(guild.id);
  if (existing) leaveVc(guild.id);
  const connection = voice.joinVoiceChannel({ channelId: channel.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator, selfDeaf: false });
  const player = voice.createAudioPlayer();
  connection.subscribe(player);
  const session = { guildId: guild.id, channelId: channel.id, channelName: channel.name || '', connection, player, since: new Date(), timer: null };
  sessions.set(guild.id, session);
  session.timer = setInterval(() => pollCalls(session), 4000);
  if (!hasOpus()) console.warn('[VcDispatch] opusscript missing - cannot decode VC audio for ten-codes. Run on the bot host: npm i opusscript mpg123-decoder');
  if (!hasTranscriber()) console.warn('[VcDispatch] No transcriber available - spoken ten-codes will NOT be understood. Set GROQ_API_KEY (free Groq Whisper), GROK_API_KEY/XAI_API_KEY, or OPENAI_API_KEY in the bot .env, or npm i @huggingface/transformers.');
  else if (!process.env.GROK_API_KEY && !process.env.XAI_API_KEY && !process.env.OPENAI_API_KEY && !process.env.GROQ_API_KEY) console.warn('[VcDispatch] No STT API key set - falling back to local Whisper (@huggingface/transformers). If that package is not installed on this host, spoken ten-codes will not work.');
  attachReceiver(session);
  connection.on(voice.VoiceConnectionStatus.Disconnected, () => { if (sessions.get(guild.id) === session) leaveVc(guild.id); });
  return session;
}

function leaveVc(guildId) {
  const s = sessions.get(guildId);
  if (!s) return false;
  if (s.timer) clearInterval(s.timer);
  try { s.connection.destroy(); } catch {}
  sessions.delete(guildId);
  return true;
}

module.exports = {
  joinVc, leaveVc, handleTranscript, extractTenCodes, prettifyHeard, codeLabel,
  hasVoiceLib: () => !!voice,
  hasListening: () => !!(voice && hasOpus() && hasTranscriber()),
  transcriberName: () => (process.env.GROK_API_KEY || process.env.XAI_API_KEY) ? 'grok' : process.env.OPENAI_API_KEY ? 'openai' : process.env.GROQ_API_KEY ? 'groq-whisper' : 'local-whisper',
  getSession: (guildId) => sessions.get(guildId) || null,
};
