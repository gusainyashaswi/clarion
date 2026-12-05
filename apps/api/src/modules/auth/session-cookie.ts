import { loadEnv } from "@clarion/shared";
import type { CookieOptions, Request, Response } from "express";

const sessionCookieName = "clarion_session";

function sessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: loadEnv().NODE_ENV === "production",
  };
}

export function setSessionCookie(response: Response, token: string, expiresAt: Date): void {
  response.cookie(sessionCookieName, token, { ...sessionCookieOptions(), expires: expiresAt });
}

export function clearSessionCookie(response: Response): void {
  response.clearCookie(sessionCookieName, sessionCookieOptions());
}

export function readSessionCookie(request: Request): string | undefined {
  for (const part of request.headers.cookie?.split(";") ?? []) {
    const cookie = part.trim();
    const separator = cookie.indexOf("=");
    if (separator >= 0 && cookie.slice(0, separator) === sessionCookieName) {
      return cookie.slice(separator + 1) || undefined;
    }
  }
  return undefined;
}
