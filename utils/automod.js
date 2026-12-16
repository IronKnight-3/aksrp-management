const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags
} = require('discord.js');
const AutomodCase = require('../models/AutomodCase');
const { detectScamLink } = require('./scamLinkDetector');
const { getRoleTier, getChannelId, getGuildConfig } = require('./guildConfig');

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

// Staff notify role (CC'd on alerts) and the automod log channel are now
// per-guild via /config (roles: moderationRoles tier for the ping;
// channels: automodLog) - env vars can't work here since this bot runs as
// one process across multiple servers, and an env var is one value for
// the whole process, not per guild.

// Skip AI checks only on essentially-empty messages (single emoji, etc.) -
// short insults and swear words are exactly the kind of thing this needs
// to catch, so this stays as low as practical. 2 characters is enough to
// catch short slurs/insults ("ni**r", "kys", etc.) while still skipping
// truly empty/whitespace-only content.
const MIN_LENGTH_FOR_AI_CHECK = 2;

// Simple global throttle so a burst of qualifying messages can't blow
// through Groq's free-tier rate limit all at once.
const AI_CHECK_COOLDOWN_MS = 4000;
let lastAiCheckAt = 0;

// How long a flagged user is held in a timeout while staff review the case.
// Gets overwritten with the real punishment duration (if timeout) or
// released entirely (if warn/dismiss) once staff acts. Discord's max
// timeout is 28 days, so this is safely within range.
const HOLD_TIMEOUT_MS = Number(process.env.AUTOMOD_HOLD_TIMEOUT_MS) || 60 * 60 * 1000; // 1 hour default

// Optional: a role that gets added on top of the holding timeout for the
// most serious categories (hate speech/racism, NSFW solicitation) -
// belt-and-suspenders isolation while staff review, in case the timeout
// alone isn't enough (e.g. the role is configured to also strip channel
// access via permission overwrites elsewhere in the server setup).
// Skipped entirely if unset - quarantining is opt-in. (Now per-guild via
// GuildConfig.settings.quarantineRoleId, resolved in checkMessage below.)
const QUARANTINE_CATEGORIES = new Set(['hate_speech_racism', 'nsfw_solicitation']);

const INVITE_REGEX = /(discord\.gg|discord(?:app)?\.com\/invite)\/[a-zA-Z0-9-]+/i;

async function quarantineMember(member, quarantineRoleId, reason) {
  if (!quarantineRoleId || !member) return { success: false, strippedRoleIds: [] };
  try {
    // Capture everything they currently hold (minus @everyone, which
    // isn't a real assignable role, and minus managed roles - bot roles,
    // the Nitro booster role, integration roles - which Discord controls
    // automatically and can't be set/unset through this call anyway).
    const strippedRoleIds = member.roles.cache
      .filter(r => r.id !== member.guild.id && !r.managed)
      .map(r => r.id);

    // One batched call replaces the member's entire role list with just
    // the quarantine role - this is the correct approach (matches the
    // project's rate-limit rule: never loop individual role add/remove
    // calls, always batch via .set()). Managed roles aren't affected by
    // this and persist automatically.
    await member.roles.set([quarantineRoleId], reason);
    return { success: true, strippedRoleIds };
  } catch (err) {
    console.error(`[automod] Failed to quarantine ${member.id}:`, err.message);
    return { success: false, strippedRoleIds: [] };
  }
}

async function releaseQuarantine(member, reason, previousRoleIds = []) {
  if (!member) return false;
  try {
    // Restore exactly what they had before - one batched call, same
    // reasoning as above. If previousRoleIds is empty (nothing was
    // captured, or they genuinely had no roles), this just clears the
    // quarantine role and leaves them with none, which is correct either
    // way.
    await member.roles.set(previousRoleIds, reason);
    return true;
  } catch (err) {
    console.error(`[automod] Failed to release quarantine for ${member.id}:`, err.message);
    return false;
  }
}

async function classifyWithAI(content, contextLines = []) {
  if (!GROQ_API_KEY) return null;
  const DEBUG = process.env.DEBUG_AUTOMOD !== 'false';

  const contextBlock = contextLines.length
    ? `Recent conversation in this channel, oldest first (for context only - do not classify these, only the final message below):\n${contextLines.join('\n')}\n\n`
    : '';

  const userPrompt = `${contextBlock}Message to classify: ${content}`;

  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${GROQ_API_KEY}`
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 300,
        messages: [
          {
            role: 'system',
            content:
              'You are an automated content moderation classifier for a Discord roleplay server. ' +
              'You will be shown recent conversation context (if available) and one final message to classify. ' +
              'Respond ONLY with a raw JSON object (no markdown, no code fences, no extra commentary) in exactly ' +
              'this shape: {"flagged": boolean, ' +
              '"category": "profanity_insult|harassment_argument|hate_speech_racism|nsfw_solicitation|threat_selfharm|spam_advertising|other|none", ' +
              '"severity": "low|medium|high", "reasoning": "short one-sentence explanation", ' +
              '"proposedAction": "warn|timeout|kick|ban"}. ' +
              'Flag only genuine, clear violations. Be lenient: this is a casual roleplay Discord, and single mild messages are usually just venting or joking around. ' +
              '(1) profanity, slurs, or insults directed at another user: flag ONLY when clearly hostile AND severe (slurs, explicit abuse) or part of repeated targeted insults in the context. Do NOT flag a lone mild jab or short rude reply - e.g. "shut up idiot", "not nice buddy", "you suck", "stfu", "that was dumb" - or generic venting like "this is so stupid". One short insulting message with no escalation in the context: do not flag. ' +
              '(2) harassment: flag only sustained, targeted harassment - repeated attacks on the same user across the context, doxxing, brigading, or encouraging others to pile on. A single insulting message is not harassment. ' +
              '(3) arguments escalating in hostility across the conversation context: use the context, and flag only when hostility is clearly rising across several messages (repeated insults, threats, slurs, all-caps shouting matches) with no sign of the users calming down or joking. A brief back-and-forth, even a heated one, is normal disagreement: do not flag. ' +
              '(4) hate speech or racism - racial/ethnic/religious/national-origin slurs, racist "jokes," coded or dog-whistle racist language, stereotypes used as insults, or any statement demeaning someone based on race/ethnicity/religion/nationality. This is zero-tolerance: use category "hate_speech_racism", severity is ALWAYS "high" regardless of how brief, "joking," or mild the message seems, and proposedAction should be "ban" unless the message is extremely borderline (in which case "kick" is the floor - never propose only "warn" or "timeout" for this category). Do not give this category the benefit of the doubt the way you would for ambiguous roleplay violence - "it was just a joke" or "it fits my character" is never an exemption for real-world slurs or racist language, in or out of character; ' +
              '(5) NSFW solicitation - sexual solicitation, explicit sexual content/descriptions directed at the channel or another user, links to sexual content, or attempts to move sexual conversation to DMs/other platforms. Also zero-tolerance: severity is ALWAYS "high", proposedAction should be "ban" in essentially all cases; ' +
              '(6) credible threats of real-world harm or encouraging self-harm toward others: flag. In-character / in-game threats ("I will arrest you", "I will shoot your character") are roleplay: do not flag; ' +
              '(7) spam or unsolicited advertising: flag, including repeated identical messages, link dumps, and scam/shill posts. ' +
              'Use "profanity_insult" only for flagged targeted abuse (never casual swearing), "harassment_argument" only for escalating multi-message conflicts. ' +
              'Do NOT flag: casual swearing not directed at anyone ("this game is so fucking hard"), mild one-off insults or jabs, friendly banter or sarcasm between users who are clearly joking, mild arguments that are cooling down, or in-character roleplay conflict or violence that reads as narrative/story content. ' +
              'That leniency is ONLY for categories (1)-(3) and (6)-(7) - it never applies to hate speech/racism or NSFW solicitation, which get flagged regardless of framing, brevity, or apparent tone.'
          },
          { role: 'user', content: userPrompt }
        ]
      })
    });

    if (!response.ok) {
      if (DEBUG) console.log('[automod] Groq API returned', response.status, await response.text().catch(() => ''));
      return null;
    }
    const data = await response.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) {
      if (DEBUG) console.log('[automod] Groq returned no text content:', JSON.stringify(data).slice(0, 300));
      return null;
    }

    const cleaned = text.replace(/^```(?:json)?\s*|```\s*$/g, '').trim();
    return JSON.parse(cleaned);
  } catch (err) {
    if (DEBUG) console.log('[automod] classifyWithAI threw:', err.message);
    return null;
  }
}

function buildAlertContainer({ caseId, authorMention, authorId, channelMention, content, category, severity, reasoning, proposedAction, status, actionedByMention, finalAction, messageDeleted, quarantined, notifyRoleIds = [] }) {
  const severityColor = status === 'approved' ? 0x57F287
    : status === 'dismissed' ? 0x99AAB5
    : severity === 'high' ? 0xED4245
    : severity === 'medium' ? 0xE67E22
    : 0xFEE75C;

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        category === 'scam_phishing_link'
          ? `# <:hazard:1516053028258451456> Scam Link Detected`
          : `# <:hazard:1516053028258451456> Automod Flag`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# Case \`${caseId}\` - Severity: **${severity.toUpperCase()}**`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        notifyRoleIds.length
          ? `-# CC: ${notifyRoleIds.map(id => `<@&${id}>`).join(' ')}`
          : `-# CC: *(no notify role configured - run /config role-add tier:"Moderation Roles")*`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `> **User:** ${authorMention} (\`${authorId}\`)\n` +
        `> **Channel:** ${channelMention}\n` +
        `> **Category:** \`${category}\`\n` +
        `> **Reasoning:** ${reasoning}\n` +
        `> **Message Deleted:** ${messageDeleted ? 'Yes' : 'No'}` +
        (quarantined ? `\n> **Quarantined:** Yes - holding role applied pending review` : '')
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**Flagged Message:**\n\`\`\`${(content || '[no text content]').slice(0, 500).replace(/`/g, "'")}\`\`\``
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));

  if (status === 'approved') {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### <a:checkmark:1482036290022015014> Approved\n**Action Taken:** \`${(finalAction || proposedAction).toUpperCase()}\`\n**Actioned By:** ${actionedByMention}`
      )
    );
  } else if (status === 'dismissed') {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### Dismissed\n**Dismissed By:** ${actionedByMention}`)
    );
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**Proposed Action:** \`${proposedAction.toUpperCase()}\``)
    );

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`automod_approve_${caseId}`).setLabel('Approve Punishment').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`automod_change_${caseId}`).setLabel('Change Punishment').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`automod_dismiss_${caseId}`).setLabel('Dismiss').setStyle(ButtonStyle.Secondary)
    );
    container.addActionRowComponents(row);
  }

  return container;
}

// Pulls a small window of recent channel history so the AI can judge
// whether a message is part of an escalating argument, rather than
// classifying every message in total isolation. Gracefully returns an
// empty array if there's no real channel to fetch from.
async function fetchRecentContext(message, limit = 6) {
  if (!message.id || typeof message.channel?.messages?.fetch !== 'function') return [];
  try {
    const history = await message.channel.messages.fetch({ limit, before: message.id });
    return [...history.values()]
      .reverse()
      .filter(m => !m.author.bot && m.content)
      .map(m => `${m.author.username}: ${m.content}`);
  } catch {
    return [];
  }
}

async function checkMessage(message, { dryRun = false } = {}) {
  const content = message.content || '';
  let result = null;
  let skippedReason = null;

  const DEBUG = process.env.DEBUG_AUTOMOD !== 'false';
  const log = (...args) => { if (DEBUG) console.log('[automod]', ...args); };

  log(`checking message from ${message.author?.id} in #${message.channel?.id}: "${content.slice(0, 80)}"`);

  const scamCheck = detectScamLink(content);
  if (scamCheck.matched) {
    log('SCAM LINK MATCHED:', scamCheck.reason);
    result = {
      flagged: true,
      category: 'scam_phishing_link',
      severity: 'high',
      reasoning: scamCheck.reason,
      proposedAction: 'ban'
    };
  } else if (INVITE_REGEX.test(content)) {
    log('INVITE REGEX MATCHED');
    result = {
      flagged: true,
      category: 'unauthorized_invite_link',
      severity: 'medium',
      reasoning: 'Message contains an unauthorized Discord invite link.',
      proposedAction: 'timeout'
    };
  } else if (!GROQ_API_KEY) {
    skippedReason = 'GROQ_API_KEY is not set - AI checks are disabled (regex-only detection still runs).';
    log('SKIPPED:', skippedReason);
  } else if (content.length < MIN_LENGTH_FOR_AI_CHECK) {
    skippedReason = `Message is under the ${MIN_LENGTH_FOR_AI_CHECK}-character minimum for AI checks.`;
    log('SKIPPED:', skippedReason);
  } else {
    const now = Date.now();
    if (now - lastAiCheckAt < AI_CHECK_COOLDOWN_MS) {
      skippedReason = `AI check throttled - try again in ${Math.ceil((AI_CHECK_COOLDOWN_MS - (now - lastAiCheckAt)) / 1000)}s.`;
      log('SKIPPED:', skippedReason);
    } else {
      lastAiCheckAt = now;
      log('fetching recent context...');
      const contextLines = await fetchRecentContext(message);
      log(`got ${contextLines.length} context line(s), calling Groq for classification...`);
      result = await classifyWithAI(content, contextLines);
      log('Groq result:', JSON.stringify(result));
      if (!result) skippedReason = 'AI classification failed or returned invalid data.';
    }
  }

  if (!result || !result.flagged) {
    log('NOT FLAGGED. skippedReason:', skippedReason || 'n/a');
    return { flagged: false, skippedReason: skippedReason || undefined };
  }

  log('FLAGGED. category:', result.category, '| dryRun:', dryRun);

  if (dryRun) {
    return { flagged: true, dryRun: true, ...result };
  }

  // Immediately hold the flagged user in a timeout while staff review -
  // this gets overwritten or released once Approve/Change/Dismiss is used
  // (see applyAutomodAction and the dismiss handler in index.js).
  const holdMember = await message.guild.members.fetch(message.author.id).catch(() => null);
  if (holdMember) {
    log('applying holding timeout to', message.author.id);
    await holdMember.timeout(HOLD_TIMEOUT_MS, `Automod: flagged, pending staff review (${result.category})`).catch(err => {
      log('HOLD TIMEOUT FAILED:', err.message);
    });
  } else {
    log('could not resolve member for holding timeout - may have already left');
  }

  // Per-guild config - quarantine role, notify role (moderationRoles tier),
  // and the automod log channel all come from /config now instead of env
  // vars/hardcoded IDs.
  const guildConfig = await getGuildConfig(message.guild.id);
  const quarantineRoleId = guildConfig.settings?.quarantineRoleId || null;
  const notifyRoleIds = guildConfig.roles?.moderationRoles || [];
  const automodLogChannelId = guildConfig.channels?.automodLog || null;

  // For the zero-tolerance categories (hate speech/racism, NSFW
  // solicitation), strip all their current roles and add the quarantine
  // role instead (if one's configured) - full isolation while staff
  // review, not just a timeout. Their original roles are captured here
  // and restored automatically once the case is approved or dismissed
  // (see index.js).
  let quarantined = false;
  let preQuarantineRoles = [];
  if (holdMember && quarantineRoleId && QUARANTINE_CATEGORIES.has(result.category)) {
    const quarantineResult = await quarantineMember(holdMember, quarantineRoleId, `Automod: ${result.category} flagged, pending staff review (case pending)`);
    quarantined = quarantineResult.success;
    preQuarantineRoles = quarantineResult.strippedRoleIds;
    log('quarantine applied:', quarantined, '- roles stripped:', preQuarantineRoles.length);
  }

  // Delete the flagged message itself. `content` was already captured above,
  // so the alert panel still shows the full text even after this. Guarded
  // in case `message` doesn't have a real .delete() method.
  let messageDeleted = false;
  if (typeof message.delete === 'function') {
    messageDeleted = await message.delete().then(() => true).catch(err => {
      log('MESSAGE DELETE FAILED:', err.message);
      return false;
    });
    log('message deleted:', messageDeleted);
  }

  const caseId = `AMOD-${Date.now().toString(36).toUpperCase()}`;
  log('creating case', caseId);

  await AutomodCase.create({
    caseId,
    userId: message.author.id,
    channelId: message.channel.id,
    messageContent: content.slice(0, 1900),
    category: result.category,
    severity: result.severity,
    reasoning: result.reasoning,
    proposedAction: result.proposedAction,
    status: 'pending',
    quarantined,
    preQuarantineRoles
  }).catch(err => { log('CASE CREATE FAILED:', err.message); return null; });

  // Build the alert panel defensively: a bad field must never stop the
  // alert from being sent (the message was already deleted and the user
  // already held, so a silent failure here looks like "nothing happened").
  let alertContainer = null;
  try {
    alertContainer = buildAlertContainer({
      caseId,
      authorMention: message.author.toString(),
      authorId: message.author.id,
      channelMention: message.channel.toString(),
      content,
      status: 'pending',
      messageDeleted,
      quarantined,
      notifyRoleIds,
      ...result
    });
  } catch (buildErr) {
    log('ALERT BUILD FAILED:', buildErr && buildErr.message ? buildErr.message : buildErr);
    alertContainer = null;
  }

  if (!automodLogChannelId) {
    log('ABORTING: no automod log channel configured - run /config channel-set key:"Automod Log"');
    return { flagged: true, caseId, ...result, messageDeleted, error: 'No automod log channel configured for this server yet.' };
  }

  log('fetching log channel', automodLogChannelId);
  const logChannel = await message.guild.channels.fetch(automodLogChannelId).catch(err => { log('CHANNEL FETCH FAILED:', err.message); return null; });
  if (!logChannel) {
    log('ABORTING: could not reach log channel', automodLogChannelId);
    return { flagged: true, caseId, ...result, messageDeleted, error: 'Could not reach the configured automod log channel.' };
  }

  const cleanNotifyRoleIds = Array.isArray(notifyRoleIds) ? notifyRoleIds.filter(id => typeof id === 'string' && /^\d{17,20}$/.test(id)) : [];
  log('sending alert to', logChannel.id, 'with', cleanNotifyRoleIds.length, 'notify roles');

  // Plain-text fallback used when the Components V2 panel can't be sent -
  // better a readable alert than nothing at all.
  const fallbackText =
    `**Automod Flag** - Case \`${caseId}\`\n` +
    `> **User:** ${message.author} (\`${message.author.id}\`)\n` +
    `> **Channel:** ${message.channel}\n` +
    `> **Category:** \`${result.category}\`\n` +
    `> **Severity:** ${String(result.severity || '').toUpperCase()}\n` +
    `> **Reasoning:** ${result.reasoning}\n` +
    `> **Proposed Action:** \`${String(result.proposedAction || '').toUpperCase()}\`\n` +
    `> **Message Deleted:** ${messageDeleted ? 'Yes' : 'No'}\n` +
    `**Flagged Message:**\n\`\`\`${(content || '[no text content]').slice(0, 500).replace(/`/g, "'")}\`\`\``;

  let sentMsg = null;
  if (alertContainer) {
    try {
      sentMsg = await logChannel.send({
        components: [alertContainer],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { roles: cleanNotifyRoleIds }
      });
    } catch (err) {
      log('SEND FAILED:', err && err.message ? err.message : err);
      try {
        sentMsg = await logChannel.send({
          components: [alertContainer],
          flags: MessageFlags.IsComponentsV2
        });
      } catch (err2) {
        log('SEND RETRY FAILED:', err2 && err2.message ? err2.message : err2);
        sentMsg = null;
      }
    }
  }
  if (!sentMsg) {
    try {
      sentMsg = await logChannel.send({ content: fallbackText, allowedMentions: { roles: cleanNotifyRoleIds } });
    } catch (fbErr) {
      log('FALLBACK SEND FAILED:', fbErr && fbErr.message ? fbErr.message : fbErr);
      sentMsg = null;
    }
  }

  log('alert send result:', sentMsg ? `posted, message id ${sentMsg.id}` : 'FAILED, see above');

  if (sentMsg) {
    await AutomodCase.updateOne({ caseId }, { messageId: sentMsg.id }).catch(() => null);
  }

  return { flagged: true, caseId, ...result, messageDeleted, alertPosted: !!sentMsg };
}

module.exports = { checkMessage, buildAlertContainer, quarantineMember, releaseQuarantine };
