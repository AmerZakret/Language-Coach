// Host-only, explicitly invoked validation loader. No application bootstrap,
// dotenv writes, ambient authority URLs, credential logging or Docker env keys.
const path = require("node:path");
const backend = path.resolve(__dirname, "../../lingua_ai_backend");
require(path.join(backend, "node_modules/reflect-metadata"));
const { ConfigModule, ConfigService } = require(
  path.join(backend, "node_modules/@nestjs/config"),
);
const { NestFactory } = require(
  path.join(backend, "node_modules/@nestjs/core"),
);
async function configuration() {
  let selected;
  const module = await ConfigModule.forRoot({
    envFilePath: path.join(backend, ".env"),
    ignoreEnvVars: true,
    validatePredefined: false,
    skipProcessEnv: true,
    // Return no env values: ConfigModule must not copy local DB credentials or
    // even the selected API key into process.env.
    validate: (values) => {
      selected = values.GEMINI_API_KEY;
      return {};
    },
    load: [() => ({ GEMINI_API_KEY: selected })],
  });
  const app = await NestFactory.createApplicationContext(module, {
    logger: false,
    abortOnError: false,
  });
  try {
    const key = app.get(ConfigService).get("GEMINI_API_KEY");
    return typeof key === "string" ? key.trim() : "";
  } finally {
    selected = undefined;
    await app.close();
  }
}
module.exports = { configuration };
