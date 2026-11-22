// Explicit combined WP2 acceptance. Legacy PG profiles keep their own gate.
const base = require("./jest.cutover-validation.config.cjs");
module.exports = {
  ...base,
  testRegex: base.testRegex.replace(
    "inactive-runtime)",
    "inactive-runtime|effects|asr)",
  ),
};
