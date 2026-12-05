import type { Request, Response } from "express";
import { AppError } from "../../errors/app-error.js";
import { getCurrentUser } from "./auth.service.js";
import { readSessionCookie } from "./session-cookie.js";

export async function requireSession(request: Request, response: Response, next: () => void): Promise<void> {
  const token = readSessionCookie(request);
  const user = token ? await getCurrentUser(token, new Date()) : null;
  if (!user) {
    throw new AppError("Authentication required", 401, "UNAUTHENTICATED", true);
  }
  response.locals.user = user;
  next();
}
