module.exports = {
  ...require('./jest.rehearsal.config.cjs'),
  testRegex: 'application-(postgres|users-lessons|progress|flashcards|chat|community|coordination|intents|resumption|recovery|generation|domains-fenced|media-recovery|adapters|migration|contract-providers|media-actuator).integration.ts$',
};
