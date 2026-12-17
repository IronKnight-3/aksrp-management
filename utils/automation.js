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
const Appeal = require('../models/Appeal');
const ApplicationSubmission = require('../models/ApplicationSubmission');
const StaffInfraction = require('../models/StaffInfraction');
const ModCase = require('../models/ModCase');
const Promotion = require('../models/Promotion');
const StaffTraining = require('../models/StaffTraining');
const ChangelogEntry = require('../models/ChangelogEntry');
const MarketplaceAd = require('../models/MarketplaceAd');
const Giveaway = require('../models/Giveaway');

// Automation engine (Administration → Automations). Every minute the
// timers loop calls evaluateAutomations(): each enabled rule's trigger
// collector returns candidate events (already filtered by params), and
// each candidate fires once - guarded by an AutomationRun dedupe doc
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
  const info = await erlcServerPlayers();
  if (!info) return null;
  return { count: info.players.length, maxPlayers: info.maxPlayers };
}

// Raw player list from the ER:LC server API (each item has Player
// "username:robloxId", Team, Permission, ...). Shared by the player-count
// and team-roster triggers. Returns null when no key is set or the API fails.
async function erlcServerPlayers() {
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
    return { players: arr, maxPlayers: d?.MaxPlayers || d?.maxPlayers || '' };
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
  // Someone joined a specific ER:LC team (e.g. a standard department like
  // DOT, FD or Law Enforcement). The PRC API exposes each player's Team
  // but no vehicle/livery data, so team membership is the check that can
  // actually be automated - useful for spotting who is out of their usual
  // team or for welcoming people onto a standard team.
  'erlc.teamJoined': async (guildId, params) => {
    const wanted = String(params?.team || '').trim().toLowerCase();
    const info = await erlcServerPlayers();
    if (!info) return [];
    const roster = new Map();
    for (const item of info.players || []) {
      const [username, robloxId] = String(item.Player || '').split(':');
      if (!username) continue;
      roster.set(robloxId || username.toLowerCase(), { username, robloxId: robloxId || null, team: String(item.Team || '') });
    }
    // Compare against the previous roster so a join fires once, not every tick.
    const prev = Array.isArray(params?._lastRoster) ? params._lastRoster : null;
    const prevKeys = new Set(prev || []);
    const isFirstRun = prev === null;
    const joined = [];
    for (const [key, p] of roster) {
      if (prevKeys.has(key)) continue;
      if (wanted && p.team.toLowerCase() !== wanted) continue;
      joined.push({ dedupeKey: `teamJoined:${wanted || 'any'}:${key}:${Math.floor(Date.now() / 60000)}`, ctx: { actorId: '', robloxUsername: p.username, robloxId: p.robloxId || '', team: p.team, players: roster.size, maxPlayers: info.maxPlayers } });
    }
    // Persist the roster on the rule so the next tick can diff against it.
    const nowKeys = [...roster.entries()].filter(([, p]) => !wanted || p.team.toLowerCase() === wanted).map(([k]) => k);
    await AutomationRule.updateOne({ guildId, triggerType: 'erlc.teamJoined', 'triggerParams.team': params?.team ?? '' }, { $set: { 'triggerParams._lastRoster': nowKeys } }).catch(() => null);
    if (isFirstRun) return []; // first tick only establishes the baseline
    return joined;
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
  'ticket.claimed': async (guildId) => {
    const rows = await Ticket.find({ guildId, claimedBy: { $nin: [null, ''] }, claimedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ claimedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((t) => ({
      dedupeKey: `ticket-claimed:${t._id}:${new Date(t.claimedAt).getTime()}`,
      ctx: {
        actorId: t.claimedBy, ticketId: String(t._id), ticketNumber: t.ticketNumber, ticketType: t.typeKey,
        channelId: t.channelId, channelMention: t.channelId ? `<#${t.channelId}>` : '', channelName: t.channelName || '',
        openerId: t.openerId, openerUsername: t.openerUsername || t.openerId, claimedAt: iso(t.claimedAt),
      },
    }));
  },
  'ticket.closed': async (guildId) => {
    const rows = await Ticket.find({ guildId, closedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ closedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((t) => ({
      dedupeKey: `ticket-closed:${t._id}:${new Date(t.closedAt).getTime()}`,
      ctx: {
        actorId: /^\d+$/.test(String(t.closedBy || '')) ? t.closedBy : '', ticketId: String(t._id), ticketNumber: t.ticketNumber,
        ticketType: t.typeKey, channelId: t.channelId, channelMention: t.channelId ? `<#${t.channelId}>` : '',
        channelName: t.channelName || '', openerId: t.openerId, openerUsername: t.openerUsername || t.openerId,
        closedAt: iso(t.closedAt), closeReason: t.closeReason || '', closedBy: t.closedBy || '',
      },
    }));
  },
  'appeal.submitted': async (guildId) => {
    const rows = await Appeal.find({ guildId, createdAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ createdAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((a) => ({
      dedupeKey: `appeal:${a._id}`,
      ctx: {
        actorId: a.discordId || '', appealId: String(a._id), appealType: a.type || '', caseNumber: a.caseNumber || '',
        robloxUsername: a.robloxUsername || '', reportedUser: a.reportedUser || '', createdAt: iso(a.createdAt),
      },
    }));
  },
  'appeal.decided': async (guildId) => {
    const rows = await Appeal.find({ guildId, reviewedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ reviewedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((a) => ({
      dedupeKey: `appeal-decided:${a._id}:${new Date(a.reviewedAt).getTime()}`,
      ctx: {
        actorId: a.discordId || '', appealId: String(a._id), appealType: a.type || '', caseNumber: a.caseNumber || '',
        appealStatus: a.status || '', reviewNote: a.reviewNote || '', reviewedBy: a.reviewedBy || '', reviewerId: a.reviewedBy || '',
        reviewedAt: iso(a.reviewedAt),
      },
    }));
  },
  'application.submitted': async (guildId) => {
    const rows = await ApplicationSubmission.find({ guildId, status: { $in: ['submitted', 'processing', 'reviewed', 'ai_rejected'] }, submittedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ submittedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((s) => ({
      dedupeKey: `application:${s._id}`,
      ctx: { actorId: s.applicantId, applicationId: String(s._id), applicationType: s.type || '', decision: s.decision || '', submittedAt: iso(s.submittedAt) },
    }));
  },
  'application.decided': async (guildId) => {
    const rows = await ApplicationSubmission.find({ guildId, decision: { $nin: [null, ''] }, reviewedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ reviewedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((s) => ({
      dedupeKey: `application-decided:${s._id}:${new Date(s.reviewedAt).getTime()}`,
      ctx: {
        actorId: s.applicantId, applicationId: String(s._id), applicationType: s.type || '', decision: s.decision || '',
        reviewReason: s.reviewReason || '', reviewerId: s.reviewerId || '', reviewedAt: iso(s.reviewedAt),
      },
    }));
  },
  'report.decided': async (guildId) => {
    const rows = await PlayerReport.find({ guildId, status: { $nin: ['pending', null] } }).sort({ _id: -1 }).limit(50).lean().catch(() => []);
    const from = Date.now() - WINDOW_MS;
    return (rows || [])
      .filter((r) => new Date(r.reviewedAt || r.updatedAt || 0).getTime() >= from)
      .map((r) => ({
        dedupeKey: `report-decided:${r._id}:${new Date(r.reviewedAt || r.updatedAt).getTime()}`,
        ctx: {
          actorId: r.submitterId, reportId: String(r._id), reporterId: r.submitterId,
          player: r.reportedRobloxName || '', robloxId: r.reportedRobloxId || '', reason: r.reason || '', evidence: r.evidence || '',
          status: r.status || '', reviewedById: r.reviewedById || r.reviewedBy || '', reviewedAt: iso(r.reviewedAt || r.updatedAt),
        },
      }));
  },
  'infraction.issued': async (guildId) => {
    const rows = await StaffInfraction.find({ guildId, timestamp: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ timestamp: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((f) => ({
      dedupeKey: `infraction:${f.caseNumber}`,
      ctx: {
        actorId: f.userId, caseNumber: f.caseNumber, infractionType: f.type || '', reason: f.reason || '',
        issuedById: f.issuedById || '', status: f.status || '', timestamp: iso(f.timestamp),
      },
    }));
  },
  'modcase.created': async () => {
    const rows = await ModCase.find({ timestamp: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ timestamp: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((m) => ({
      dedupeKey: `modcase:${m.caseId}`,
      ctx: {
        actorId: m.userId, caseId: m.caseId || '', action: m.action || '', reason: m.reason || '',
        moderatorId: m.moderatorId || '', timestamp: iso(m.timestamp),
      },
    }));
  },
  'promotion.recorded': async (guildId) => {
    const rows = await Promotion.find({ guildId, timestamp: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ timestamp: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((p) => ({
      dedupeKey: `promotion:${p._id}`,
      ctx: {
        actorId: p.discordId, promotionId: String(p._id), oldRankName: p.oldRankName || '', newRankName: p.newRankName || '',
        promotedById: p.promotedById || '', reason: p.reason || '', timestamp: iso(p.timestamp),
      },
    }));
  },
  'loa.overdue': async (guildId) => {
    const now = new Date();
    const rows = await LeaveOfAbsence.find({ guildId, status: 'approved', endsAt: { $lt: now, $gte: new Date(now.getTime() - 7 * 86400000) } }).sort({ endsAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((l) => ({
      dedupeKey: `loa-overdue:${l._id}:${new Date(l.endsAt).getTime()}`,
      ctx: {
        actorId: l.discordId, loaId: String(l._id), endsAt: iso(l.endsAt), days: l.days, reason: l.reason || '',
        overdueDays: Number(((now.getTime() - new Date(l.endsAt).getTime()) / 86400000).toFixed(1)),
      },
    }));
  },
  'shift.ended': async (guildId) => {
    const rows = await Shift.find({ guildId, status: 'ended', endedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ endedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((s) => ({
      dedupeKey: `shift-ended:${s._id}`,
      ctx: {
        actorId: s.discordId, shiftId: String(s._id), startedAt: iso(s.startedAt), endedAt: iso(s.endedAt),
        hours: Number(((Number(s.durationMs) || 0) / 3600000).toFixed(2)), durationMs: Number(s.durationMs) || 0, source: s.source || '',
      },
    }));
  },
  'training.announced': async (guildId) => {
    const rows = await StaffTraining.find({ guildId, status: 'announced', createdAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ createdAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || [])
      .filter((t) => t.visibleToTrainees !== false)
      .map((t) => ({
        dedupeKey: `training-announced:${t._id}`,
        ctx: {
          actorId: t.trainerId, trainingId: t.trainingId || String(t._id), trainerId: t.trainerId,
          startAt: iso(t.startAt), capacity: t.capacity, traineeCount: Array.isArray(t.attendees) ? t.attendees.length : 0,
          channelId: t.channelId || '',
        },
      }));
  },
  'training.completed': async (guildId) => {
    const rows = await StaffTraining.find({ guildId, status: 'completed', completedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ completedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((t) => {
      const attendees = Array.isArray(t.attendees) ? t.attendees : [];
      return {
        dedupeKey: `training-completed:${t._id}:${new Date(t.completedAt).getTime()}`,
        ctx: {
          actorId: t.trainerId, trainingId: t.trainingId || String(t._id), trainerId: t.trainerId,
          completedAt: iso(t.completedAt), capacity: t.capacity, traineeCount: attendees.length,
          passedCount: attendees.filter((a) => a.result === 'pass').length,
          failedCount: attendees.filter((a) => a.result === 'fail').length,
        },
      };
    });
  },
  'training.result': async (guildId) => {
    const to = new Date();
    const from = new Date(Date.now() - WINDOW_MS);
    const rows = await StaffTraining.find({ guildId, 'attendees.resultSubmittedAt': { $gte: from, $lte: to } }).sort({ updatedAt: 1 }).limit(20).lean().catch(() => []);
    const out = [];
    for (const t of rows || []) {
      for (const a of t.attendees || []) {
        const at = a?.resultSubmittedAt ? new Date(a.resultSubmittedAt).getTime() : 0;
        if (!at || at < from.getTime() || at > to.getTime()) continue;
        out.push({
          dedupeKey: `training-result:${t._id}:${a.traineeId}:${at}`,
          ctx: {
            actorId: a.traineeId, trainingId: t.trainingId || String(t._id), trainerId: t.trainerId,
            result: a.result || '', trainerNotes: a.trainerNotes || '', resultSubmittedAt: iso(a.resultSubmittedAt),
          },
        });
      }
    }
    return out;
  },
  'giveaway.endingSoon': async (guildId, params) => {
    const hours = Math.max(1, Number(params?.hours) || 1);
    const now = new Date();
    const rows = await Giveaway.find({ guildId, ended: false, endTime: { $gte: now, $lte: new Date(now.getTime() + hours * 3600000) } }).sort({ endTime: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((g) => ({
      dedupeKey: `giveaway-ending:${g.messageId}`,
      ctx: {
        actorId: g.hostId || '', giveawayId: g.messageId, prize: g.prize || '',
        entries: Array.isArray(g.entries) ? g.entries.length : 0, endsAt: iso(g.endTime), channelId: g.channelId || '',
      },
    }));
  },
  'marketplace.pending': async (guildId) => {
    const rows = await MarketplaceAd.find({ guildId, status: 'pending_review', queuedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ queuedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((a) => ({
      dedupeKey: `marketplace-pending:${a._id}`,
      ctx: {
        actorId: a.userId, adId: String(a._id), robloxId: a.robloxId || '', gamepassId: a.gamepassId || '',
        prize: a.giveawayPrize || '', queuedAt: iso(a.queuedAt),
      },
    }));
  },
  'changelog.published': async () => {
    const rows = await ChangelogEntry.find({ published: true, publishedAt: { $gte: new Date(Date.now() - WINDOW_MS) } }).sort({ publishedAt: 1 }).limit(20).lean().catch(() => []);
    return (rows || []).map((c) => ({
      dedupeKey: `changelog-published:${c._id}:${new Date(c.publishedAt).getTime()}`,
      ctx: { actorId: c.createdBy || '', changelogId: String(c._id), title: c.title || '', tag: c.tag || '', publishedAt: iso(c.publishedAt) },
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
        const ctx = {
          ...cand.ctx,
          ruleName: rule.name,
          mentionable: cand.ctx.actorId ? `<@${cand.ctx.actorId}>` : '',
        };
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
