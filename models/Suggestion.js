const mongoose = require('mongoose');

const SuggestionSchema = new mongoose.Schema({
  suggestionId: { type: String, required: true, unique: true },
  sugId: { 
    type: String, 
    required: true, 
    unique: true, 
    default: function() { return this.suggestionId; } 
  },
  userId: { type: String, required: true },
  content: { type: String, required: true },
  status: { type: String, enum: ['pending', 'approved', 'denied'], default: 'pending' },
  upvotes: { type: [String], default: [] },
  downvotes: { type: [String], default: [] },
  messageId: { type: String, default: null },
  channelId: { type: String, default: null },
  actionedBy: { type: String, default: null },
  actionReason: { type: String, default: null },
  timestamp: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Suggestion', SuggestionSchema);