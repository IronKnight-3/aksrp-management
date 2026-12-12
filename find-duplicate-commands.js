const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
require('dotenv').config({ path: path.join(ROOT, '.env') });

const commandsPath = path.join(ROOT, 'commands');
const files = fs.readdirSync(commandsPath).filter(f => f.endsWith('.js'));

const names = new Map(); // name -> [files/sources that define it]
let total = 0;

console.log(`Scanning ${files.length} file(s) in commands/ ...\n`);

for (const file of files) {
  const filePath = path.join(commandsPath, file);
  try {
    delete require.cache[require.resolve(filePath)];
    const command = require(filePath);
    if (!command?.data?.name) continue; // not a registrable command (helper module) — skipped, same as index.js
    total++;
    const name = command.data.name;
    if (!names.has(name)) names.set(name, []);
    names.get(name).push(file);
  } catch (err) {
    console.log(`  [SKIPPED — threw on require] ${file}: ${err.message}`);
  }
}

// Session-management's command(s) get appended after everything in commands/,
// exactly like index.js's real registration does.
try {
  const sessionManagement = require(path.join(ROOT, 'modules-packages', 'sessionManagement.js'));
  const enabled = sessionManagement.enabled?.({ logger: { warn: console.warn, info: () => {}, error: () => {} } }) ?? true;
  if (enabled) {
    for (const sc of sessionManagement.slashCommands ?? []) {
      if (!sc?.definition?.name) continue;
      total++;
      const name = sc.definition.name;
      if (!names.has(name)) names.set(name, []);
      names.get(name).push('modules-packages/sessionManagement.js');
    }
  }
} catch (err) {
  console.log(`  [sessionManagement require error] ${err.message}`);
}

console.log(`\nTotal commands that would be sent to Discord: ${total}`);
console.log(`Unique names: ${names.size}\n`);

let foundDuplicate = false;
for (const [name, sources] of names) {
  if (sources.length > 1) {
    foundDuplicate = true;
    console.log(`DUPLICATE NAME: "${name}" is defined in ${sources.length} places:`);
    sources.forEach(s => console.log(`   - ${s}`));
  }
}

if (!foundDuplicate) {
  console.log('No duplicate names found — the registration failure must be coming from something else. Paste this full output back for a closer look.');
} else {
  console.log('\nFix: delete or rename the extra/legacy file above so only one source defines that command name, then restart the bot.');
}
