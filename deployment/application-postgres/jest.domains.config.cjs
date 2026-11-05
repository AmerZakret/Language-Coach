module.exports = {
  ...require('./jest.config.cjs'),
  testRegex: 'application-(postgres|users-lessons).integration.ts$',
};
