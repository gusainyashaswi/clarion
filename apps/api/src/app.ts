import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createLogger, loadEnv, type Env } from "@clarion/shared";
import express from "express";
import { z } from "zod";
import { registerDevPage } from "./dev/dev-page.js";
import { errorHandler, notFoundHandler } from "./errors/error-handler.js";
import { databaseReadinessCheck, runReadinessChecks, type HealthCheck } from "./health/readiness.js";
import { accountsRouter } from "./modules/accounts/accounts.routes.js";
import { createAssistantRouter } from "./modules/assistant/assistant.routes.js";
import { authRouter } from "./modules/auth/auth.routes.js";
import { chatRouter } from "./modules/chat/chat-connect.js";
import { messagesRouter } from "./modules/messages/messages.routes.js";
import { pipelineRouter } from "./modules/pipeline/pipeline.routes.js";
import { recordsRouter } from "./modules/records/records.routes.js";
import { searchRouter } from "./modules/search/search.routes.js";
import { syncRouter } from "./modules/sync/sync.routes.js";

const publicFiles = [
  ["/", "index.html", "html"],
  ["/dashboard", "dashboard.html", "html"],
  ["/assets/clarion.css", "assets/clarion.css", "css"],
  ["/assets/clarion.js", "assets/clarion.js", "js"],
].map(([route, filename, contentType]) => ({
  route, contentType, body: readFileSync(resolve(__dirname, "../public", filename), "utf8"),
}));

export function createApp({
  healthChecks = [databaseReadinessCheck],
  env = loadEnv(),
}: { healthChecks?: HealthCheck[]; env?: Pick<Env, "NODE_ENV"> } = {}): express.Express {
  const logger = createLogger({ name: "api" });
  const app = express();
  app.locals.logger = logger;
  app.use((request, response, next) => {
    const started = performance.now();
    const { method, path } = request;
    const logPath = /^\/api\/v1\/records(?:\/|$)/i.test(path) ? "/api/v1/records" : path;
    response.once("finish", () => {
      logger.info({
        method,
        path: logPath,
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
  app.get("/ready", async (_request, response) => {
    const { ready, checks } = await runReadinessChecks(healthChecks, undefined, logger);
    response.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "not_ready",
      checks,
    });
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

  app.use("/api/v1/auth", authRouter);
  app.use("/api/v1/accounts", accountsRouter);
  app.use("/api/v1/chat", chatRouter);
  app.use("/api/v1/sync", syncRouter);
  app.use("/api/v1/messages", messagesRouter);
  app.use("/api/v1/records", recordsRouter);
  app.use("/api/v1/search", searchRouter);
  app.use("/api/v1/assistant", createAssistantRouter());
  app.use("/api/v1/pipeline", pipelineRouter);
  for (const { route, contentType, body } of publicFiles) {
    app.get(route, (_request, response) => response.type(contentType).send(body));
  }
  registerDevPage(app, env);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
