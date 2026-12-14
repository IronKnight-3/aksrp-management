const mongoose = require('mongoose');

// Voice transcripts (vcDispatch speech-to-text while the bot is joined
// to a VC for CAD dispatch) and voice-channel text chat. Written by the
// bot (utils/vcTranscripts), read by the dashboard API
// (/api/vc-transcripts, Staff page search). 30-day TTL keeps a useful
// searchable window without unbounded growth.
const vcTranscriptSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  channelId: { type: String, default: null },
  channelName: { type: String, default: '' },
  userId: { type: String, default: null },
  kind: { type: String, enum: ['speech', 'voicechat'], default: 'speech' },
  text: { type: String, default: '' },
}, { timestamps: true });

vcTranscriptSchema.index({ guildId: 1, createdAt: -1 });
vcTranscriptSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

module.exports = mongoose.models.VcTranscript || mongoose.model('VcTranscript', vcTranscriptSchema);
