module.exports = {
  ...require("./jest.integration-readiness.config.cjs"),
  testRegex:
    "application-(postgres|users-lessons|progress|flashcards|chat|community|coordination|intents|resumption|recovery|generation|domains-fenced|media-recovery|adapters|migration|contract-providers|media-actuator|read-adapters|media-references|media-exclusion|runtime-completion|inactive-runtime).integration.ts$",
};
