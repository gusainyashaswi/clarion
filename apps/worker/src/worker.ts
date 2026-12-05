export async function startWorker(): Promise<void> {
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
  console.log(`Worker started at ${new Date().toISOString()}`);
}

if (require.main === module) {
  void startWorker();
}
