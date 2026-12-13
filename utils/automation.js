const mongoose = require('mongoose');
const { ContainerBuilder, MessageFlags, TextDisplayBuilder, client } = require('./shared');
const AutomationRule = require('../models/AutomationRule');
const AutomationRun = require('../models/AutomationRun');
const Ticket = require('../models/Ticket');
const PlayerReport = require('../models/PlayerReport');
const LeaveOfAbsence = require('../models/LeaveOfAbsence');
const Verification = require('../models/Verification');
const Shift = require('../models/Shift');
const WatchdogAlert = require('../models/WatchdogAlert');
const CourtCase = require('../models/CourtCase');

// Automation engine (Administration → Automations). Every minute the
// timers loop calls evaluateAutomations(): each enabled rule's trigger
// collector returns candidate events (already filtered by params), and
// each candidate fires once — guarded by an AutomationRun dedupe doc
// plus the rule's optional cooldown. Actions run here in the bot so
// Discord permissions/roles always work. Message content supports
// {{variables}} from the trigger context (see TRIGGERS in the dashboard).

const WINDOW_MS = 6 * 60 * 60 * 1000; // lookback for "created" style triggers
const MAX_FIRES_PER_RULE_PER_TICK = 10;

function renderTemplate(content, ctx) {
  return String(content || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (m, k) => (k in ctx ? String(ctx[k] ?? '') : m));
}

function oidSince(date) {
  const hex = Math.floor(date.getTime() / 1000).toString(16).padStart(8, '0') + '0000000000000000';
  return new mongoose.Types.ObjectId(hex);
}

const iso = (d) => (d ? new Date(d).toISOString() : '');

async function erlcPlayerCount() {
  try {
    let key = process.env.ERLC_API_KEY || process.env.ERLC_SERVER_KEY || null;
    if (!key) {
      const GuildConfig = require('../models/GuildConfig');
      const cfg = await GuildConfig.findOne({}).lean().catch(() => null);
      key = cfg?.settings?.erlcApiKey || null;
    }
    if (!key) return null;
    const r = await fetch('https://api.erlc.gg/v2/server?Players=true', { headers: { 'server-key': key } });
    if (!r.ok) return null;
    const d = await r.json().catch(() => null);
    const arr = Array.isArray(d?.Players) ? d.Players : (Array.isArray(d) ? d : []);
    return { count: arr.length, maxPlayers: d?.MaxPlayers || d?.maxPlayers || '' };
  } catch { return null; }
}

const COLLECTORS = {
  'ticket.created': async (guildId, params) => {
    const where = { guildId, createdAt: { $gte: new Date(Date.now() - WINDOW_MS) } };
    if (params?.typeKey) where.typeKey = String(params.typeKey);
    const rows = await Ticket.find(where).sort({ createdAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((t) => ({
      dedupeKey: `ticket:${t._id}`,
      ctx: {
        actorId: t.openerId, ticketId: String(t._id), ticketNumber: t.ticketNumber, ticketType: t.typeKey,
        channelId: t.channelId, channelMention: t.channelId ? `<#${t.channelId}>` : '', channelName: t.channelName || '',
        openerId: t.openerId, openerUsername: t.openerUsername || t.openerId, createdAt: iso(t.createdAt),
      },
    }));
  },
  'ticket.unclaimed': async (guildId, params) => {
    const minutes = Math.max(1, Number(params?.minutes) || 10);
    const cutoff = new Date(Date.now() - minutes * 60000);
    const rows = await Ticket.find({ guildId, status: 'open', createdAt: { $lte: cutoff } }).sort({ createdAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((t) => ({
      dedupeKey: `unclaimed:${t._id}`,
      ctx: {
        actorId: t.openerId, ticketId: String(t._id), ticketNumber: t.ticketNumber, ticketType: t.typeKey,
        channelId: t.channelId, channelMention: t.channelId ? `<#${t.channelId}>` : '', channelName: t.channelName || '',
        openerId: t.openerId, openerUsername: t.openerUsername || t.openerId, createdAt: iso(t.createdAt),
        waitingMinutes: Math.max(0, Math.round((Date.now() - new Date(t.createdAt).getTime()) / 60000)),
      },
    }));
  },
  'report.created': async (guildId) => {
    const rows = await PlayerReport.find({ guildId, _id: { $gte: oidSince(new Date(Date.now() - WINDOW_MS)) } }).sort({ _id: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((r) => ({
      dedupeKey: `report:${r._id}`,
      ctx: {
        actorId: r.submitterId, reportId: String(r._id), reporterId: r.submitterId,
        player: r.reportedRobloxName || '', robloxId: r.reportedRobloxId || '', reason: r.reason || '', evidence: r.evidence || '',
      },
    }));
  },
  'loa.ending': async (guildId, params) => {
    const hours = Math.max(1, Number(params?.hours) || 24);
    const now = new Date();
    const rows = await LeaveOfAbsence.find({ guildId, status: 'approved', endsAt: { $gte: now, $lte: new Date(now.getTime() + hours * 3600000) } }).sort({ endsAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((l) => ({
      dedupeKey: `loa:${l._id}`,
      ctx: { actorId: l.discordId, loaId: String(l._id), endsAt: iso(l.endsAt), days: l.days, reason: l.reason || '' },
    }));
  },
  'watchdog.alert': async (guildId) => {
    const rows = await WatchdogAlert.find({ guildId, status: 'pending', createdAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ createdAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((a) => ({
      dedupeKey: `watchdog:${a._id}`,
      ctx: {
        actorId: '', alertId: String(a._id), targetUsername: a.targetUsername || '', targetRobloxId: a.targetRobloxId || '',
        alertType: a.alertType || '', reason: a.aiReason || '', createdAt: iso(a.createdAt),
      },
    }));
  },
  'member.verified': async () => {
    const rows = await Verification.find({ verifiedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ verifiedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((v) => ({
      dedupeKey: `verified:${v.discordId}:${new Date(v.verifiedAt).getTime()}`,
      ctx: { actorId: v.discordId, robloxId: v.robloxId || '', verifiedAt: iso(v.verifiedAt) },
    }));
  },
  'session.started': async (guildId) => {
    const rows = await Shift.find({ guildId, startedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ startedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((s) => ({
      dedupeKey: `shift:${s._id}`,
      ctx: { actorId: s.discordId, shiftId: String(s._id), startedAt: iso(s.startedAt) },
    }));
  },
  'erlc.playersAbove': async (guildId, params) => {
    const threshold = Math.max(1, Number(params?.count) || 30);
    const info = await erlcPlayerCount();
    if (!info || info.count < threshold) return [];
    const day = new Date().toISOString().slice(0, 10);
    return [{ dedupeKey: `playersAbove:${threshold}:${day}`, ctx: { actorId: '', players: info.count, maxPlayers: info.maxPlayers, threshold } }];
  },
  'court.caseFiled': async (guildId) => {
    const rows = await CourtCase.find({ guildId, createdAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ createdAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((c) => ({
      dedupeKey: `casefiled:${c._id}`,
      ctx: {
        actorId: c.createdById, caseId: String(c._id), caseNumber: c.caseNumber || '', defendantName: c.defendantName || '',
        division: c.division, charges: Array.isArray(c.charges) ? c.charges.join(', ') : String(c.charges || ''),
        hearingAt: iso(c.hearingAt), judgeName: c.judgeName || '', lawyerName: c.lawyerName || '',
      },
    }));
  },
  'court.hearingSoon': async (guildId, params) => {
    const hours = Math.max(1, Number(params?.hours) || 24);
    const now = new Date();
    const rows = await CourtCase.find({ guildId, status: 'scheduled', hearingAt: { $gte: now, $lte: new Date(now.getTime() + hours * 3600000) } }).sort({ hearingAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((c) => ({
      dedupeKey: `hearingsoon:${c._id}:${new Date(c.hearingAt).getTime()}`,
      ctx: {
        actorId: c.defendantDiscordId, caseId: String(c._id), caseNumber: c.caseNumber || '', defendantName: c.defendantName || '',
        division: c.division, charges: Array.isArray(c.charges) ? c.charges.join(', ') : String(c.charges || ''),
        hearingAt: iso(c.hearingAt), judgeName: c.judgeName || '', lawyerName: c.lawyerName || '',
      },
    }));
  },
  'court.verdict': async (guildId) => {
    const rows = await CourtCase.find({ guildId, decidedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ decidedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((c) => ({
      dedupeKey: `verdict:${c._id}`,
      ctx: {
        actorId: c.defendantDiscordId, caseId: String(c._id), caseNumber: c.caseNumber || '', defendantName: c.defendantName || '',
        division: c.division, outcome: c.verdict?.outcome || '', sentenceMinutes: c.verdict?.sentenceMinutes || 0,
        fineAmount: c.verdict?.fineAmount || 0, licensePoints: c.verdict?.licensePoints || 0,
      },
    }));
  },
};

function containerFor(content) {
  return new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(String(content || '').slice(0, 3900)));
}

async function executeActions(rule, ctx) {
  const guild = client.guilds.cache.get(rule.guildId) || await client.guilds.fetch(rule.guildId).catch(() => null);
  for (const action of rule.actions || []) {
    try {
      if (action.type === 'message.channel') {
        if (!action.channelId) continue;
        const ch = await client.channels.fetch(String(action.channelId)).catch(() => null);
        if (!ch?.send) { console.warn(`[Automation] rule ${rule._id}: channel ${action.channelId} not sendable`); continue; }
        await ch.send({ components: [containerFor(renderTemplate(action.content, ctx))], flags: MessageFlags.IsComponentsV2 });
      } else if (action.type === 'message.dm') {
        const uid = action.target === 'explicit' ? action.userId : ctx.actorId;
        if (!uid) continue;
        const user = await client.users.fetch(String(uid)).catch(() => null);
        if (!user) continue;
        await user.send({ components: [containerFor(renderTemplate(action.content, ctx))], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      } else if (action.type === 'role.add' || action.type === 'role.remove') {
        if (!guild || !ctx.actorId || !action.roleId) continue;
        const member = await guild.members.fetch(String(ctx.actorId)).catch(() => null);
        if (!member) continue;
        if (action.type === 'role.add') await member.roles.add(String(action.roleId));
        else await member.roles.remove(String(action.roleId));
      }
    } catch (e) {
      console.warn(`[Automation] rule ${rule._id} (${rule.name}) action ${action.type} failed:`, e.message);
    }
  }
}

let evaluating = false;
async function evaluateAutomations(guildId) {
  if (!guildId || evaluating || mongoose.connection.readyState !== 1) return;
  evaluating = true;
  try {
    const rules = await AutomationRule.find({ guildId, enabled: true }).lean().catch(() => []);
    for (const rule of rules || []) {
      const collect = COLLECTORS[rule.triggerType];
      if (!collect) continue;
      const cooldownMs = Math.max(0, Number(rule.cooldownMinutes) || 0) * 60000;
      if (cooldownMs > 0 && rule.lastFiredAt && Date.now() - new Date(rule.lastFiredAt).getTime() < cooldownMs) continue;
      let candidates = [];
      try { candidates = await collect(guildId, rule.triggerParams || {}); }
      catch (e) { console.warn(`[Automation] rule ${rule._id} (${rule.name}) trigger ${rule.triggerType} failed:`, e.message); continue; }
      let fired = 0;
      for (const cand of candidates || []) {
        if (fired >= MAX_FIRES_PER_RULE_PER_TICK) break;
        const exists = await AutomationRun.findOne({ ruleId: String(rule._id), dedupeKey: cand.dedupeKey }).select('_id').lean().catch(() => null);
        if (exists) continue;
        const ctx = { ...cand.ctx, ruleName: rule.name };
        await executeActions(rule, ctx);
        await AutomationRun.create({ guildId, ruleId: String(rule._id), dedupeKey: cand.dedupeKey }).catch(() => null);
        await AutomationRule.updateOne({ _id: rule._id }, { $set: { lastFiredAt: new Date(), updatedAt: new Date() }, $inc: { fireCount: 1 } }).catch(() => null);
        fired++;
        if (cooldownMs > 0) break;
      }
    }
  } catch (e) {
    console.warn('[Automation] evaluate failed:', e.message);
  } finally {
    evaluating = false;
  }
}

module.exports = { evaluateAutomations, renderTemplate, COLLECTORS };
