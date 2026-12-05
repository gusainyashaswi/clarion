import { createLogger, loadEnv } from "@clarion/shared";

export async function startWorker(): Promise<void> {
  let env;
  try {
    env = loadEnv();
  } catch (error) {
    createLogger({ name: "worker" }, process.stderr).error({ err: error });
    process.exit(1);
  }

  const logger = createLogger({ name: "worker" });
  const heartbeat = setInterval(() => {
    logger.info(`Worker heartbeat at ${new Date().toISOString()}`);
  }, 60_000);

  function shutdown(): void {
    clearInterval(heartbeat);
    logger.info("Worker is shutting down");
    process.exitCode = 0;
  }

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  logger.info(`Worker started at ${new Date().toISOString()} (NODE_ENV=${env.NODE_ENV})`);
}

if (require.main === module) {
  void startWorker();
}
