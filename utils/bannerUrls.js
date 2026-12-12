// Banner URL healing for Components V2 media galleries.
//
// Discord attachment URLs (cdn.discordapp.com/attachments/...) are SIGNED
// and expire (the ?ex= hex timestamp). A dead gallery URL either blanks
// the image or gets the whole message rejected, so hardcoded signed URLs
// silently rot every few weeks — this is the "banners disappeared again"
// bug. Permanent URLs (i.ibb.co etc.) don't expire and pass straight
// through.
//
// resolveBannerUrl(url, guild):
//   1. URL usable right now            -> return as-is
//   2. else scan the banner channel (DISCORD_BANNER_CHANNEL_ID, default
//      the original upload channel) for an attachment with the same
//      filename and reuse its FRESH signed URL (cached 1h per filename)
//   3. else                            -> null (caller omits the gallery)
//
// Shared by sessionManagement (via its sanitizer), applicationDefinitions
// and applicationWorkflow. utils/infractions.js has its own equivalent
// refresh loop; both use the same banner channel convention.

const usableCache = new Map(); // url -> { ok, at }
const freshCache = new Map(); // filename -> { url, at }
const USABLE_OK_TTL = 3600e3;
const USABLE_BAD_TTL = 600e3;
const FRESH_TTL = 3600e3;
const FRESH_NEGATIVE_TTL = 600e3;

function bannerFilename(url) {
  try {
    const f = new URL(String(url || '')).pathname.split('/').filter(Boolean).pop();
    return f ? decodeURIComponent(f) : null;
  } catch {
    return null;
  }
}

async function bannerUsable(url) {
  const u = String(url || '').trim();
  if (!u) return false;
  const hit = usableCache.get(u);
  if (hit && Date.now() - hit.at < (hit.ok ? USABLE_OK_TTL : USABLE_BAD_TTL)) return hit.ok;
  let ok = false;
  try {
    const r = await fetch(u, {
      headers: { Range: 'bytes=0-1023' },
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
    });
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    ok = r.ok && (ct.startsWith('image/') || ct === 'application/octet-stream');
    // Drain/cancel so sockets don't pile up on the 60s panel tick.
    r.body?.cancel?.().catch(() => {});
  } catch {
    ok = false;
  }
  usableCache.set(u, { ok, at: Date.now() });
  return ok;
}

async function findBannerInChannel(guild, filename) {
  try {
    const chId = process.env.DISCORD_BANNER_CHANNEL_ID || '1459609025254527205';
    const channel = await guild.channels.fetch(chId).catch(() => null);
    if (!channel?.isTextBased()) return null;
    const msgs = await channel.messages.fetch({ limit: 50 }).catch(() => null);
    if (!msgs) return null;
    for (const m of msgs.values()) {
      const att = m.attachments?.find(x => x.name === filename);
      if (att?.url) return att.url;
    }
  } catch {}
  return null;
}

async function resolveBannerUrl(url, guild) {
  const raw = String(url || '').trim();
  if (!raw) return null;
  if (await bannerUsable(raw)) return raw;
  const fname = bannerFilename(raw);
  if (!guild || !fname || !/\.(png|jpe?g|gif|webp)$/i.test(fname)) return null;
  const hit = freshCache.get(fname);
  if (hit && Date.now() - hit.at < (hit.url ? FRESH_TTL : FRESH_NEGATIVE_TTL)) return hit.url;
  const fresh = await findBannerInChannel(guild, fname).catch(() => null);
  freshCache.set(fname, { url: fresh, at: Date.now() });
  return fresh;
}

module.exports = { bannerUsable, resolveBannerUrl, bannerFilename };
