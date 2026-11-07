module.exports = {
  ...require('./jest.config.cjs'),
  testRegex:
    'application-(postgres|users-lessons|progress|flashcards|chat|community|coordination).integration.ts$',
};
