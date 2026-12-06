import { Router, type ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { AppError } from "../../errors/app-error.js";
import { requireSession } from "../auth/require-session.js";
import {
  applyReviewAction, getRecordSource, listUpcomingEvents, listUpcomingOpportunities,
} from "./records.service.js";

export const recordsRouter: Router = Router();
recordsRouter.use(requireSession);

recordsRouter.get("/events", async (request, response) => {
  response.json({ events: await listUpcomingEvents(response.locals.user.id, request.query) });
});

recordsRouter.get("/opportunities", async (request, response) => {
  response.json({ opportunities: await listUpcomingOpportunities(response.locals.user.id, request.query) });
});

recordsRouter.get("/:kind/:id/source", async (request, response) => {
  response.json(await getRecordSource(response.locals.user.id, request.params));
});

recordsRouter.post("/:kind/:id/review", async (request, response) => {
  response.json({ record: await applyReviewAction(response.locals.user.id, request.params, request.body) });
});

const protectRecordErrors: ErrorRequestHandler = (error: unknown, _request, _response, next) => {
  // Database errors can contain query inputs. Keep those details out of logs and responses.
  next(error instanceof AppError || error instanceof ZodError
    ? error
    : new AppError("Record request failed", 500, "INTERNAL_ERROR", false));
};
recordsRouter.use(protectRecordErrors);
