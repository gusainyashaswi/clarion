import { Router, type ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { AppError } from "../../errors/app-error.js";
import { requireSession } from "../auth/require-session.js";
import { searchForOwner } from "./search.service.js";

export const searchRouter: Router = Router();

searchRouter.get("/", requireSession, async (request, response) => {
  response.json(await searchForOwner(response.locals.user.id, request.query, { includeChat: true }));
});

const protectSearchErrors: ErrorRequestHandler = (error: unknown, _request, _response, next) => {
  // Keep database query arguments out of the global error logger.
  next(error instanceof AppError || error instanceof ZodError
    ? error
    : new AppError("Search request failed", 500, "INTERNAL_ERROR", false));
};
searchRouter.use(protectSearchErrors);
