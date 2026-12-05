import { loadEnv } from "@clarion/shared";

export async function startWorker(): Promise<void> {
  let env;
  try {
    env = loadEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  const heartbeat = setInterval(() => {
    console.log(`Worker heartbeat at ${new Date().toISOString()}`);
  }, 60_000);

  function shutdown(): void {
    clearInterval(heartbeat);
    console.log("Worker is shutting down");
    process.exit(0);
  }

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  console.log(`Worker started at ${new Date().toISOString()} (NODE_ENV=${env.NODE_ENV})`);
}

if (require.main === module) {
  void startWorker();
}
