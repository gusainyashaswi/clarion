import { loadEnv } from "@clarion/shared";
import { createApp } from "./app.js";

let env;
try {
  env = loadEnv();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const server = createApp().listen(env.PORT, () => {
  const address = server.address();
  if (address && typeof address !== "string") {
    console.log(`API listening on port ${address.port}`);
  }
});
