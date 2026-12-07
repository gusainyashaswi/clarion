import type { Request, Response } from "express";
import { AppError } from "../../errors/app-error.js";
import { getCurrentSession } from "./auth.service.js";
import { readSessionCookie } from "./session-cookie.js";

export async function requireSession(request: Request, response: Response, next: () => void): Promise<void> {
  const token = readSessionCookie(request);
  const session = token ? await getCurrentSession(token, new Date()) : null;
  if (!session) {
    throw new AppError("Authentication required", 401, "UNAUTHENTICATED", true);
  }
  response.locals.user = session.user;
  response.locals.sessionId = session.id;
  next();
}
