import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { oauthTestEnv } from "./oauth-env.mjs";

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) {
  loadEnvFile(envFile);
}

// Integration tests use the local database and synthetic OAuth credentials.
Object.assign(process.env, oauthTestEnv);
