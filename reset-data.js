/**
 * RESET SCRIPT
 * Clears all ModCases, ban requests, and warnings
 */

const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const ModCase = require('./models/ModCase');

async function resetData() {
  try {
    // Connect to MongoDB
    console.log('Connecting to MongoDB...');
    await mongoose.connect(
      process.env.MONGO_URI || 'mongodb://localhost:27017/discordbot',
      { useNewUrlParser: true, useUnifiedTopology: true }
    );
    console.log('Connected to MongoDB');

    // Clear ModCase collection
    console.log('Clearing ModCase collection...');
    const deleteResult = await ModCase.deleteMany({});
    console.log(`Deleted ${deleteResult.deletedCount} modcases`);

    // Clear warnings.json
    console.log('Clearing warnings.json...');
    const warningsFile = path.join(__dirname, 'warnings.json');
    fs.writeFileSync(warningsFile, JSON.stringify({}, null, 2), 'utf8');
    console.log('Cleared warnings.json');

    console.log('\n All data reset successfully!');
    process.exit(0);
  } catch (err) {
    console.error('Error during reset:', err.message);
    process.exit(1);
  }
}

resetData();
