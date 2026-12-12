// Tiny helper used by the button / select-menu / modal handler lists.
//
// Every handler is { match(interaction), handle(interaction) }. Handlers run in
// list order. A handler that finishes by falling off its end returns CONTINUE
// (added automatically), meaning "keep looking" — exactly what happened in the
// old giant if-chain when an `if` block ended without a `return`. Any other
// outcome (an explicit `return`) stops handling for that interaction.
const CONTINUE = Symbol('continue');

async function runHandlers(handlers, interaction) {
  for (const handler of handlers) {
    if (!handler.match(interaction)) continue;
    const result = await handler.handle(interaction);
    if (result !== CONTINUE) return true;
  }
  return false;
}

module.exports = { CONTINUE, runHandlers };
