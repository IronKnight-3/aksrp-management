// Defensive scam/phishing link detector. Nothing in this file helps build
// or run an attack — it's a blocklist + a couple of heuristics used purely
// to catch and stop the "free Nitro" / fake Steam trade / IP-logger links
// that get spammed or DM-mentioned around Discord, plus lookalike-domain
// (punycode) phishing.

const URL_REGEX = /(https?:\/\/[^\s<>"'\)]+)/gi;

// Domains that are essentially never legitimate in a Discord chat message —
// dedicated phishing kits, IP loggers/grabbers disguised as image or "proof"
// links, or well-documented fake Discord Nitro / Steam trade domains.
// Matched against the hostname only (not path/query), including subdomains.
const BLOCKLISTED_DOMAINS = [
  // IP loggers / grabbers frequently disguised as image, screenshot, or "proof" links
  'grabify.link', 'iplogger.org', 'iplogger.com', 'iplogger.ru', 'ipgrabber.ru',
  '2no.co', 'yip.su', 'blasze.com', 'blasze.io', 'stopmodreposts.download',
  'ps3cfw.com', 'gyazo.pl', 'imguralbum.info', 'spyip.co', 'trackip.net',

  // Well-documented fake Discord Nitro / gift phishing domains
  'discordgift.site', 'discordnitro.gift', 'discord-nitro.com', 'discrod.gg',
  'dlscord.com', 'd1scord.com', 'discordapp.gift', 'discord-gift.net',
  'discordgifts.gift', 'discord-airdrop.com', 'discordpromo.com',

  // Fake Steam trade/community lookalikes
  'steamcommunuity.com', 'steamcommunlty.com', 'steamcomminuty.com',
  'steancommunity.com', 'stearncommunity.com', 'steamcommumity.com',
  'steamcommunity.ru', 'steamcomunnity.com', 'steampowereds.com'
];

// Substrings anywhere in the hostname — catches variants/subdomains of the
// scam patterns above without needing to enumerate every single one.
const BLOCKLISTED_HOST_SUBSTRINGS = [
  'discord-nitro', 'discordnitro', 'freenitro', 'nitro-gift',
  'steam-community', 'steamcommunity.ru', 'steampowered.ru'
];

// URL shorteners aren't malicious on their own, but paired with common
// scam-bait phrasing they're a strong signal — the shortener exists to
// hide the real destination from casual link-checking.
const SHORTENER_DOMAINS = [
  'bit.ly', 'tinyurl.com', 'cutt.ly', 'rebrand.ly', 'is.gd', 't.co',
  'shorte.st', 'shrtco.de', 'clck.ru', 'v.gd'
];

const BAIT_KEYWORDS = [
  'free nitro', 'nitro gift', 'steam gift', 'claim your', 'claim now',
  'airdrop', 'double your', 'verify your account', 'account suspended',
  'account has been limited', 'gift card', 'you have won', 'you won',
  'giveaway winner', 'exclusive leak', 'onlyfans leak', 'leaked video',
  'leaked content'
];

function extractHostname(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Scans message content for known scam/phishing links.
 * Returns { matched: false } or { matched: true, url, host, reason }.
 */
function detectScamLink(content) {
  if (!content) return { matched: false };

  const urls = content.match(URL_REGEX) || [];
  if (urls.length === 0) return { matched: false };

  const lowerContent = content.toLowerCase();

  for (const url of urls) {
    const host = extractHostname(url);
    if (!host) continue;

    // Punycode / homograph domains (xn--) are almost never legitimate in a
    // casual Discord message — this is the classic lookalike-domain trick
    // (e.g. a Cyrillic "a" swapped into "discord.com").
    if (host.includes('xn--')) {
      return {
        matched: true,
        url,
        host,
        reason: `Link uses a punycode/homograph domain (\`${host}\`) — a common lookalike-domain phishing trick.`
      };
    }

    if (BLOCKLISTED_DOMAINS.some(d => host === d || host.endsWith(`.${d}`))) {
      return {
        matched: true,
        url,
        host,
        reason: `Link matches a known phishing/IP-logger domain (\`${host}\`).`
      };
    }

    if (BLOCKLISTED_HOST_SUBSTRINGS.some(s => host.includes(s))) {
      return {
        matched: true,
        url,
        host,
        reason: `Link matches a known scam-domain pattern (\`${host}\`).`
      };
    }

    if (SHORTENER_DOMAINS.some(d => host === d || host.endsWith(`.${d}`))) {
      const matchedKeyword = BAIT_KEYWORDS.find(kw => lowerContent.includes(kw));
      if (matchedKeyword) {
        return {
          matched: true,
          url,
          host,
          reason: `Shortened link (\`${host}\`) paired with scam-bait phrasing ("${matchedKeyword}").`
        };
      }
    }
  }

  return { matched: false };
}

module.exports = {
  detectScamLink,
  BLOCKLISTED_DOMAINS,
  BLOCKLISTED_HOST_SUBSTRINGS,
  SHORTENER_DOMAINS,
  BAIT_KEYWORDS
};
