import type { createLogger } from "@clarion/shared";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ZodError } from "zod";
import { SyncRunError } from "../modules/sync/sync.service.js";
import { AppError, notFound } from "./app-error.js";

const internalMessage = "Internal server error";

export const notFoundHandler: RequestHandler = (_request, _response, next) => {
  next(notFound());
};

export function errorHandler(
  err: unknown,
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  if (response.headersSent) {
    next(err);
    return;
  }

  if (err instanceof ZodError) {
    const details = err.issues.map(({ path, message }) => ({
      path: path.join("."),
      message,
    }));
    response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Invalid request", details } });
    return;
  }

  const logger: ReturnType<typeof createLogger> = request.app.locals.logger;
  if (err instanceof AppError) {
    if (err instanceof SyncRunError) {
      logger.warn({ runId: err.runId, errorCode: err.code, path: err.path }, "Gmail sync failed");
    } else if (err.code === "INVALID_CREDENTIALS") {
      logger.warn("Login failed");
    } else if (err.code.startsWith("OAUTH_") ||
               err.code === "REVOCATION_FAILED" || err.code === "CREDENTIAL_UNREADABLE") {
      logger.warn(err.code);
    } else {
      logger.warn({ err }, "Application error");
    }
    response.status(err.statusCode).json({
      error: { code: err.code, message: err.expose ? err.message : internalMessage },
    });
    return;
  }

  if (err instanceof SyntaxError &&
      "status" in err && err.status === 400 &&
      "type" in err && err.type === "entity.parse.failed") {
    response.status(400).json({ error: { code: "INVALID_JSON", message: "Malformed JSON body" } });
    return;
  }

  logger.error({ err }, "Unhandled API error");
  const environment = request.app.get("env");
  const showDetails = environment === "development" || environment === "test";
  response.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message: showDetails && err instanceof Error ? err.message : internalMessage,
    },
  });
}
