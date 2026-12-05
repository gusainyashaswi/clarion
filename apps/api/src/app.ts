import { performance } from "node:perf_hooks";
import { createLogger } from "@clarion/shared";
import express from "express";
import { z } from "zod";
import { errorHandler, notFoundHandler } from "./errors/error-handler.js";

export function createApp(
  logger: ReturnType<typeof createLogger> = createLogger({ name: "api" }),
): express.Express {
  const app = express();
  app.locals.logger = logger;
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
  if (app.get("env") === "test") {
    const testBodySchema = z.object({ name: z.string() });
    app.post("/__test__/throw", () => {
      throw new Error("boom");
    });
    app.post("/__test__/validate", (request, response) => {
      testBodySchema.parse(request.body);
      response.sendStatus(204);
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
