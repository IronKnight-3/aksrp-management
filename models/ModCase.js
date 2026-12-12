const mongoose = require('mongoose');

const ModCaseSchema = new mongoose.Schema({
    caseId: { 
        type: String, 
        required: true, 
        unique: true 
    },
    userId: { 
        type: String, 
        required: true 
    },
    moderatorId: { 
        type: String, 
        required: false 
    },
    action: { 
        type: String, 
        required: true, 
        // Added 'ban-request' here so your voting pipeline doesn't trigger a validation crash!
        enum: ['warn', 'timeout', 'kick', 'ban', 'ban-request'] 
    },
    reason: { 
        type: String, 
        required: true 
    },
    timestamp: { 
        type: Date, 
        default: Date.now 
    }
});

module.exports = mongoose.model('ModCase', ModCaseSchema);