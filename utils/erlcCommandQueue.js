// Dashboard ER:LC command relay.
//
// ER:LC rejects /v2/server/command calls from IPs that aren't allowlisted
// for the server key ("You are not authorized to perform this action on
// this server"). The bot's IP is the allowlisted one (that's why the bot's
// own :kick/:ban work), while the dashboard API runs on a different host -
// so the API writes commands to the shared ErlcCommandQueue collection and
// this poller executes them via utils/erlc.sendCommand, writing the result
// back for the API to pick up. Started from core/timers.js.
const mongoose = require('mongoose');
const ErlcCommandQueue = require('../models/ErlcCommandQueue');
const erlc = require('./erlc');

let running = false;

async function processErlcCommandQueue() {
  if (running) return;
  const guildId = process.env.GUILD_ID;
  if (!guildId) return;
  if (mongoose.connection.readyState !== 1) return;
  running = true;
  try {
    const docs = await ErlcCommandQueue.find({ guildId, status: 'pending', $or: [{ runAt: { $exists: false } }, { runAt: null }, { runAt: { $lte: new Date() } }] }).sort({ createdAt: 1 }).limit(5).lean();
    for (const doc of docs) {
      // Atomic claim: only whoever flips pending→processing executes it
      // (the API's direct-send fallback claims pending→direct instead).
      const claimed = await ErlcCommandQueue.findOneAndUpdate(
        { _id: doc._id, status: 'pending' },
        { $set: { status: 'processing' } },
        { new: true },
      );
      if (!claimed) continue;
      // Scheduled commands (e.g. the second :jail of a spaced sentence)
      // far past their slot were overtaken by release/expiry \u2014 skip
      // them instead of running them hours late.
      if (claimed.runAt && new Date(claimed.runAt).getTime() < Date.now() - 15 * 60000) {
        await ErlcCommandQueue.updateOne({ _id: claimed._id }, { $set: { status: 'failed', resultMessage: 'Skipped: scheduled time passed (sentence no longer running).', completedAt: new Date() } }).catch(() => null);
        continue;
      }
      try {
        const data = await erlc.sendCommand(guildId, claimed.command);
        await ErlcCommandQueue.updateOne({ _id: claimed._id }, {
          $set: { status: 'done', resultMessage: data?.message || 'Success', httpStatus: 200, completedAt: new Date() },
        });
      } catch (e) {
        console.error(`[ErlcQueue] command failed (${claimed.command}):`, e.message);
        await ErlcCommandQueue.updateOne({ _id: claimed._id }, {
          $set: { status: 'failed', resultMessage: e.message || 'Command failed.', httpStatus: e.status || null, completedAt: new Date() },
        });
      }
    }
    // Sweep leftovers (API normally deletes its own docs after reading).
    await ErlcCommandQueue.deleteMany({
      createdAt: { $lt: new Date(Date.now() - 3600e3) },
      status: { $in: ['done', 'failed', 'direct'] },
    }).catch(() => null);
  } catch (e) {
    console.error('[ErlcQueue] poll failed:', e.message);
  } finally {
    running = false;
  }
}

module.exports = { processErlcCommandQueue };
