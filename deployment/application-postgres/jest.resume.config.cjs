module.exports = {
  ...require('./jest.intents.config.cjs'),
  testRegex: 'application-(postgres|users-lessons|progress|flashcards|chat|community|coordination|intents|resumption).integration.ts$',
};
