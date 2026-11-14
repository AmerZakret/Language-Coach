module.exports = {
  ...require("../application-postgres/jest.config.cjs"),
  testRegex: "application-local-staging.integration.ts$",
};
