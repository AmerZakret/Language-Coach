module.exports = {
  ...require("./jest.adapters.config.cjs"),
  testRegex:
    "application-(postgres|users-lessons|progress|flashcards|chat|community|coordination|intents|resumption|recovery|generation|domains-fenced|media-recovery|adapters|migration).integration.ts$",
};
