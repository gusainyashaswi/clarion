import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { oauthTestEnv } from "./oauth-env.mjs";

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) {
  loadEnvFile(envFile);
}

// Integration tests use the local database and synthetic provider configuration.
Object.assign(process.env, oauthTestEnv, {
  AI_PROVIDER: "local",
  OLLAMA_BASE_URL: "http://localhost:11434",
  OLLAMA_MODEL: "fixture-local-model",
  GEMINI_API_KEY: "",
  GEMINI_MODEL: "",
});
