// Best-effort: stamp the checked-out commit into .bot-commit so
// utils/botControl.resolveBotCommit() can identify the running deploy
// even when the runtime environment has no git binary / .git checkout.
// Runs from the package.json postinstall hook during the host's
// `npm ci` deploy step — at that point git + .git exist (the deploy
// itself just ran `git pull`). Never fails the install.
const fs = require('fs');
const cp = require('child_process');

for (const cmd of ["git -c safe.directory='*' rev-parse --short=7 HEAD", 'git rev-parse --short=7 HEAD']) {
  try {
    const out = cp.execSync(cmd, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (out) {
      fs.writeFileSync('.bot-commit', out + '\n');
      process.exit(0);
    }
  } catch {}
}
process.exit(0);
