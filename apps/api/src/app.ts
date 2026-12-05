import { performance } from "node:perf_hooks";
import { createLogger } from "@clarion/shared";
import express from "express";

export function createApp(
  logger: ReturnType<typeof createLogger> = createLogger({ name: "api" }),
): express.Express {
  const app = express();
  app.use((request, response, next) => {
    const started = performance.now();
    const { method, path } = request;
    response.once("finish", () => {
      logger.info({
        method,
        path,
        status: response.statusCode,
        responseTime: performance.now() - started,
      }, "Request completed");
    });
    next();
  });
  app.use(express.json());
  app.get("/health", (_request, response) => {
    response.status(200).json({ status: "ok" });
  });
  return app;
}
