// Button handlers: suggestions.
// Moved verbatim out of index.js — each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags } = require('../../shared');


module.exports = [
  // Suggestion upvote / downvote buttons
  {
    match: (interaction) => interaction.customId.startsWith('suggestion_vote_up_') || interaction.customId.startsWith('suggestion_vote_down_'),
    async handle(interaction) {
      try {
        const { handleSuggestionVote } = require('../../../commands/suggestion');
        const direction = interaction.customId.startsWith('suggestion_vote_up_') ? 'up' : 'down';
        return await handleSuggestionVote(interaction, direction);
      } catch (err) {
        console.error('suggestion vote fault:', err);
        return interaction.followUp({ content: `Could not register your vote: \`${err.message}\``, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
];