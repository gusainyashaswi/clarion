import { createLogger, loadEnv } from "@clarion/shared";
import { createApp } from "./app.js";

let env;
try {
  env = loadEnv();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const logger = createLogger({ name: "api" });
const server = createApp(logger).listen(env.PORT, () => {
  const address = server.address();
  if (address && typeof address !== "string") {
    logger.info({ port: address.port }, `API listening on port ${address.port}`);
  }
});
