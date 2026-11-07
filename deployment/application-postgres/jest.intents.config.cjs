module.exports = {
  ...require('./jest.coordination.config.cjs'),
  testRegex: 'application-(postgres|users-lessons|progress|flashcards|chat|community|coordination|intents).integration.ts$',
};
